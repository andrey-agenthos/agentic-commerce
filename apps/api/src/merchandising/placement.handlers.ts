import {
  ApiError,
  assertExpectedVersion,
  COMPLEMENT_RELATION_TYPES,
  decodePublicId,
  DEFAULT_PLACEMENTS,
  encodePublicId,
  MAX_PLACEMENTS,
  PlacementDiversitySchema,
  PlacementExperimentInputSchema,
  PlacementExperimentSchema,
  PlacementFiltersSchema,
  PlacementStrategySchema,
  resolveList,
  SURFACE_CONTEXT_TYPES,
  type ListSpec,
  type Placement,
  type PlacementDefaults,
  type PlacementExperiment,
  type PlacementFilters,
  type PlacementStrategy,
  type RelationTypeValue,
  type placementCreate,
  type placementDelete,
  type placementExperimentPromoteWinner,
  type placementExperimentStart,
  type placementExperimentStop,
  type placementGet,
  type placementList,
  type placementUpdate,
} from '@commerce/contracts';
import { db, inArray, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { MerchandisingDependencies } from './ports.js';
import { normalizeSelectors } from './recommend.js';

// F11 §9.1.4 placements (slice F11.8): CRUD with translated titles (§5.11), the experiment
// lifecycle (§7.4) and its validation (§5.10.3). The read path (recommend.ts) reads the rows and
// assigns the A/B variant (placement-assign.ts).

type Row = schema.RecommendationPlacementRow;
type Insert = typeof schema.recommendationPlacement.$inferInsert;
type TranslationRow = typeof schema.recommendationPlacementTranslation.$inferSelect;
type CreateInput = z.output<typeof placementCreate.input>;
type UpdateInput = z.output<typeof placementUpdate.input>;
type ExperimentInput = NonNullable<CreateInput['experiment']>;
type Variant = PlacementExperiment['variants'][number];

const rcp = (id: string) => encodePublicId('rcp', id);
const iso = (value: Date) => new Date(value).toISOString();

const CHANGE_FIELDS = [
  'name',
  'title',
  'subtitle',
  'surface',
  'context_type',
  'status',
  'relation_types',
  'strategy',
  'filters',
  'diversity',
  'min_items',
  'max_items',
  'include_bundle_offers',
  'include_reason_labels',
  'channel_ids',
  'experiment',
  'cache_ttl_seconds',
  'attribution_click_days',
  'attribution_view_hours',
] as const;

const LIST: ListSpec = {
  filters: { surface: ['eq', 'in'], status: ['eq', 'in'], key: ['eq', 'in'] },
  sortable: ['key', 'name', 'created_at'],
  defaultSort: [{ field: 'key', direction: 'asc' }],
};
const SORT: SortColumns = {
  id: sql`id`,
  key: sql`key`,
  name: sql`name`,
  created_at: sql`created_at`,
};
const FILTER: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'rcp' },
  surface: { expr: sql`surface`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  key: { expr: sql`key`, type: 'text' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
};

/** §8.11.1 relation types of a surface when neither the caller nor a built-in key gives them. */
const SURFACE_RELATION_TYPES: Partial<Record<Placement['surface'], readonly RelationTypeValue[]>> =
  {
    pdp: ['complementary', 'accessory'],
    cart: ['frequently_bought_together', 'complementary', 'accessory', 'spare_part'],
    checkout: ['add_on'],
    post_purchase: ['complementary', 'accessory', 'upsell'],
    email: ['complementary', 'spare_part'],
    account: ['spare_part'],
  };
const DEFAULT_STEPS = [{ source: 'manual' }, { source: 'rules' }, { source: 'copurchase' }];

const builtIn = (key: string) =>
  (DEFAULT_PLACEMENTS as Record<string, PlacementDefaults | undefined>)[key];

/** §5.11 the default-language text a translation was made from. */
const sourceHash = (row: Pick<Row, 'title' | 'subtitle'>) =>
  JSON.stringify([row.title ?? null, row.subtitle ?? null]);

/** The parts of an experiment that decide who sees what (E21: fixed while it runs). */
const assignmentShape = (experiment: Pick<PlacementExperiment, 'assignment' | 'variants'>) =>
  JSON.stringify([
    experiment.assignment,
    experiment.variants.map((variant) => [
      variant.key,
      variant.weight,
      variant.strategy,
      variant.max_items,
    ]),
  ]);

const actor = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

const storedExperiment = (row: Row): PlacementExperiment | null => {
  if (row.experiment === null) return null;
  const parsed = PlacementExperimentSchema.safeParse(row.experiment);
  return parsed.success ? parsed.data : null;
};

export function placementHandlers(deps: MerchandisingDependencies) {
  async function find(environmentId: string, ref: string, lock = false): Promise<Row> {
    const id = decodePublicId('rcp', ref);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.recommendationPlacement)
      .where(sql`environment_id = ${environmentId} and id = ${id}`)
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function channels(environmentId: string, refs: readonly string[]) {
    const ids = refs.map((ref, index) => {
      const id = decodePublicId('chn', ref);
      if (id === undefined) throw notFound(`channel_ids[${String(index)}]`);
      return id;
    });
    const known =
      ids.length === 0 ? new Set<string>() : await deps.channels.existing(environmentId, ids);
    ids.forEach((id, index) => {
      if (!known.has(id)) throw notFound(`channel_ids[${String(index)}]`);
    });
    return [...new Set(ids)];
  }

  /** BR-F11-27: a step may only narrow the placement's relation types. */
  function checkSteps(strategy: PlacementStrategy, types: readonly string[], field: string) {
    strategy.steps.forEach((step, index) => {
      const outside = (step.relation_types ?? []).find((type) => !types.includes(type));
      if (outside !== undefined) {
        throw invalid(`${field}.steps[${String(index)}].relation_types`, 'not_in_placement', {
          relation_type: outside,
        });
      }
    });
  }

  function checkVariants(variants: readonly Variant[], types: readonly string[]) {
    variants.forEach((variant, index) => {
      if (variant.strategy !== null) {
        checkSteps(variant.strategy, types, `experiment.variants[${String(index)}].strategy`);
      }
    });
  }

  /**
   * The experiment to store for an edit (§7.4, E21): unchanged assignment keeps its state (labels
   * and metric may change); a changed one is a new draft, refused while it runs.
   */
  function nextExperiment(
    current: PlacementExperiment | null,
    input: ExperimentInput | null | undefined,
  ): PlacementExperiment | null {
    if (input === undefined) return current;
    if (input === null) {
      if (current?.status === 'running') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'experiment',
          details: { from: 'running', reason: 'stop_first' },
        });
      }
      return null;
    }
    const parsed = parseInput(PlacementExperimentInputSchema, input);
    if (current !== null && assignmentShape(current) === assignmentShape(parsed)) {
      return { ...current, ...parsed };
    }
    if (current?.status === 'running') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'experiment',
        details: { from: 'running', reason: 'stop_first' },
      });
    }
    return { ...parsed, status: 'draft', started_at: null, stopped_at: null, winner: null };
  }

  /** Validates a whole placement body and returns its stored form (§5.10). */
  async function normalize(
    environmentId: string,
    body: Omit<CreateInput, 'translations'>,
    current: Row | null,
  ): Promise<Omit<Insert, 'id' | 'environment_id'>> {
    const defaults = builtIn(body.key);
    const allowed = SURFACE_CONTEXT_TYPES[body.surface];
    const contextType = body.context_type ?? defaults?.context_type ?? allowed[0] ?? 'none';
    if (!allowed.includes(contextType)) {
      throw invalid('context_type', 'surface_mismatch', { surface: body.surface, allowed });
    }
    const types = [
      ...new Set(
        body.relation_types ??
          defaults?.relation_types ??
          SURFACE_RELATION_TYPES[body.surface] ??
          COMPLEMENT_RELATION_TYPES,
      ),
    ];
    const strategy =
      body.strategy ??
      PlacementStrategySchema.parse({
        steps: defaults?.steps.map((step) => ({ ...step })) ?? DEFAULT_STEPS,
      });
    checkSteps(strategy, types, 'strategy');
    const minItems = body.min_items ?? defaults?.min_items ?? 1;
    const maxItems = body.max_items ?? defaults?.max_items ?? 8;
    if (minItems > maxItems) throw invalid('min_items', 'greater_than_max_items');
    const filters: PlacementFilters = await normalizeSelectors(
      deps,
      body.filters ?? PlacementFiltersSchema.parse({}),
      'filters',
    );
    const experiment = nextExperiment(
      current === null ? null : storedExperiment(current),
      body.experiment,
    );
    if (experiment !== null) checkVariants(experiment.variants, types);
    return {
      key: body.key,
      name: body.name,
      title: body.title ?? null,
      subtitle: body.subtitle ?? null,
      surface: body.surface,
      context_type: contextType,
      status: body.status ?? 'active',
      relation_types: types,
      strategy: strategy,
      filters: filters,
      diversity: body.diversity ?? PlacementDiversitySchema.parse({}),
      min_items: minItems,
      max_items: maxItems,
      include_bundle_offers: body.include_bundle_offers ?? true,
      include_reason_labels: body.include_reason_labels ?? true,
      channel_ids: await channels(environmentId, body.channel_ids ?? []),
      experiment: experiment as Record<string, unknown> | null,
      cache_ttl_seconds: body.cache_ttl_seconds ?? 300,
      attribution_click_days: body.attribution_click_days ?? null,
      attribution_view_hours: body.attribution_view_hours ?? null,
    };
  }

  /** The filters as the API shows them: selectors with public ids again. */
  function publicFilters(value: unknown): PlacementFilters {
    const parsed = PlacementFiltersSchema.safeParse(value ?? {});
    const filters = parsed.success ? parsed.data : PlacementFiltersSchema.parse({});
    return {
      ...filters,
      exclude_selector:
        filters.exclude_selector === null
          ? null
          : deps.catalogue.publicSelector(filters.exclude_selector),
      include_selector:
        filters.include_selector === null
          ? null
          : deps.catalogue.publicSelector(filters.include_selector),
    };
  }

  /** A stored row in input form, for updates that change some fields. */
  function bodyOf(row: Row): Omit<CreateInput, 'translations'> {
    const experiment = storedExperiment(row);
    return {
      key: row.key,
      name: row.name,
      title: row.title,
      subtitle: row.subtitle,
      surface: row.surface,
      context_type: row.context_type,
      status: row.status,
      relation_types: row.relation_types,
      strategy: PlacementStrategySchema.parse(row.strategy),
      filters: publicFilters(row.filters),
      diversity: PlacementDiversitySchema.parse(row.diversity),
      min_items: row.min_items,
      max_items: row.max_items,
      include_bundle_offers: row.include_bundle_offers,
      include_reason_labels: row.include_reason_labels,
      channel_ids: row.channel_ids.map((id) => encodePublicId('chn', id)),
      ...(experiment === null
        ? { experiment: null }
        : {
            experiment: {
              assignment: experiment.assignment,
              variants: experiment.variants,
              primary_metric: experiment.primary_metric,
            },
          }),
      cache_ttl_seconds: row.cache_ttl_seconds,
      attribution_click_days: row.attribution_click_days,
      attribution_view_hours: row.attribution_view_hours,
    };
  }

  async function present(rows: readonly Row[]): Promise<Placement[]> {
    const translations =
      rows.length === 0
        ? []
        : await db
            .select()
            .from(schema.recommendationPlacementTranslation)
            .where(
              inArray(
                schema.recommendationPlacementTranslation.recommendation_placement_id,
                rows.map((row) => row.id),
              ),
            );
    const byPlacement = new Map<string, TranslationRow[]>();
    for (const translation of translations) {
      const list = byPlacement.get(translation.recommendation_placement_id) ?? [];
      list.push(translation);
      byPlacement.set(translation.recommendation_placement_id, list);
    }
    return rows.map((row) => {
      const hash = sourceHash(row);
      return {
        id: rcp(row.id),
        key: row.key,
        name: row.name,
        title: row.title,
        subtitle: row.subtitle,
        surface: row.surface,
        context_type: row.context_type,
        status: row.status,
        relation_types: row.relation_types,
        strategy: PlacementStrategySchema.catch(PlacementStrategySchema.parse({})).parse(
          row.strategy,
        ),
        filters: publicFilters(row.filters),
        diversity: PlacementDiversitySchema.catch(PlacementDiversitySchema.parse({})).parse(
          row.diversity,
        ),
        min_items: row.min_items,
        max_items: row.max_items,
        include_bundle_offers: row.include_bundle_offers,
        include_reason_labels: row.include_reason_labels,
        channel_ids: row.channel_ids.map((id) => encodePublicId('chn', id)),
        experiment: storedExperiment(row),
        cache_ttl_seconds: row.cache_ttl_seconds,
        attribution_click_days: row.attribution_click_days,
        attribution_view_hours: row.attribution_view_hours,
        translations: (byPlacement.get(row.id) ?? [])
          .sort((a, b) => (a.locale < b.locale ? -1 : 1))
          .map((translation) => ({
            locale: translation.locale,
            title: translation.title,
            subtitle: translation.subtitle,
            status: translation.status,
            translated_by: translation.translated_by,
            is_outdated: translation.source_hash !== hash,
          })),
        built_in: builtIn(row.key) !== undefined,
        version: row.version,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
      };
    });
  }
  const presentOne = async (row: Row) => (await present([row]))[0] as Placement;

  const eventData = (row: Row) => ({
    placement_id: rcp(row.id),
    key: row.key,
    surface: row.surface,
    status: row.status,
    experiment_status: storedExperiment(row)?.status ?? null,
  });

  /** §5.11 the translations replace the stored ones; returns whether any changed. */
  async function writeTranslations(
    environmentId: string,
    row: Pick<Row, 'id' | 'title' | 'subtitle'>,
    translations: NonNullable<CreateInput['translations']>,
  ): Promise<boolean> {
    const seen = new Set<string>();
    translations.forEach((translation, index) => {
      if (seen.has(translation.locale)) {
        throw invalid(`translations[${String(index)}].locale`, 'duplicate');
      }
      seen.add(translation.locale);
    });
    const before = await db
      .select()
      .from(schema.recommendationPlacementTranslation)
      .where(sql`recommendation_placement_id = ${row.id}`);
    await db
      .delete(schema.recommendationPlacementTranslation)
      .where(sql`recommendation_placement_id = ${row.id}`);
    const hash = sourceHash(row);
    const values = translations.map((translation) => ({
      environment_id: environmentId,
      recommendation_placement_id: row.id,
      locale: translation.locale,
      title: translation.title ?? null,
      subtitle: translation.subtitle ?? null,
      status: translation.status ?? ('published' as const),
      translated_by: translation.translated_by ?? ('human' as const),
      source_hash: hash,
    }));
    if (values.length > 0)
      await db.insert(schema.recommendationPlacementTranslation).values(values);
    const shape = (
      list: readonly {
        locale: string;
        title: string | null;
        subtitle: string | null;
        status: string;
      }[],
    ) =>
      JSON.stringify(
        [...list]
          .sort((a, b) => (a.locale < b.locale ? -1 : 1))
          .map((entry) => [entry.locale, entry.title, entry.subtitle, entry.status]),
      );
    return shape(before) !== shape(values);
  }

  /** Writes changed columns with a new version, the audit entry and `placement.updated`. */
  async function save(
    context: OperationContext,
    current: Row,
    changes: Partial<Insert>,
    operation: string,
    extraChanged: readonly string[] = [],
  ): Promise<Row> {
    const [row] = await db
      .update(schema.recommendationPlacement)
      .set({
        ...changes,
        version: sql`${schema.recommendationPlacement.version} + 1`,
        ...actor(context),
      })
      .where(sql`id = ${current.id}`)
      .returning();
    if (!row) throw notFound('id');
    const diff = diffFields(current, row, CHANGE_FIELDS);
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'recommendation_placement', id: row.id, display: row.key },
      before: current,
      after: row,
      ...(extraChanged.length > 0 ? { context: { changed: extraChanged } } : {}),
    });
    const changed = [...Object.keys(diff), ...extraChanged];
    if (changed.length > 0) {
      await emit(
        context,
        'merchandising.placement.updated',
        row.id,
        { ...eventData(row), changed_fields: changed },
        diff,
      );
    }
    return row;
  }

  function experimentOf(row: Row): PlacementExperiment {
    const experiment = storedExperiment(row);
    if (experiment === null) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'id',
        details: { reason: 'no_experiment' },
      });
    }
    return experiment;
  }

  function variantOf(experiment: PlacementExperiment, key: string | undefined | null): Variant {
    if (key === undefined || key === null) throw invalid('winner', 'required');
    const variant = experiment.variants.find((entry) => entry.key === key);
    if (variant === undefined) throw invalid('winner', 'unknown_variant');
    return variant;
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST);
      const cursorQuery = { op: 'placement.list', filter: input.filter ?? null, sort: list.sort };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<Row>(sql`
        select * from recommendation_placement
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, FILTER)}
          and ${after ? keysetWhere(list.sort, after, SORT) : sql`true`}
        order by ${orderBy(list.sort, SORT)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(sql`
          select count(*)::text as n from recommendation_placement
          where environment_id = ${environment.id} and ${predicateToSql(list.filter, FILTER)}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      // Raw rows from `execute` carry text timestamps and snake-case jsonb as stored.
      const rows = page.items.map((row) => ({
        ...row,
        created_at: new Date(row.created_at),
        updated_at: new Date(row.updated_at),
      }));
      return {
        items: await present(rows),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof placementList>,

    get: (async (input, context) =>
      presentOne(await find(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof placementGet
    >,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const [taken] = await db
        .select({ id: schema.recommendationPlacement.id })
        .from(schema.recommendationPlacement)
        .where(sql`environment_id = ${environment.id} and key = ${input.key}`)
        .limit(1);
      if (taken) throw new ApiError({ code: 'UNIQUE', field: 'key' });
      const counted = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from recommendation_placement
         where environment_id = ${environment.id}`);
      if (Number(counted.rows[0]?.n ?? 0) >= MAX_PLACEMENTS) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { limit: MAX_PLACEMENTS, reason: 'placements' },
        });
      }
      const { translations, ...body } = input;
      const values = await normalize(environment.id, body, null);
      const [row] = await db
        .insert(schema.recommendationPlacement)
        .values({
          ...values,
          id: newId(),
          environment_id: environment.id,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actor(context),
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      if (translations !== undefined) await writeTranslations(environment.id, row, translations);
      await writeAudit(deps.audit, context, {
        operation: 'placement.create',
        action: 'create',
        resource: { type: 'recommendation_placement', id: row.id, display: row.key },
        after: row,
        ...(translations === undefined
          ? {}
          : { context: { translations: translations.map((entry) => entry.locale) } }),
      });
      await emit(context, 'merchandising.placement.created', row.id, eventData(row));
      return presentOne(row);
    }) satisfies OperationHandler<typeof placementCreate>,

    update: (async (input: UpdateInput, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const { translations, ...patch } = input;
      const defined = Object.fromEntries(
        Object.entries(patch).filter(
          ([name, value]) => value !== undefined && name !== 'id' && name !== 'expected_version',
        ),
      ) as Partial<typeof patch>;
      // Without `experiment` in the patch the stored one stays as it is (state included).
      const merged: Omit<CreateInput, 'translations'> = Object.assign(bodyOf(current), defined);
      merged.experiment = patch.experiment;
      const values = await normalize(environment.id, merged, current);
      const translated =
        translations === undefined
          ? false
          : await writeTranslations(
              environment.id,
              { id: current.id, title: values.title ?? null, subtitle: values.subtitle ?? null },
              translations,
            );
      const row = await save(
        context,
        current,
        values,
        'placement.update',
        translated ? ['translations'] : [],
      );
      return presentOne(row);
    }) satisfies OperationHandler<typeof placementUpdate>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      await db.delete(schema.recommendationPlacement).where(sql`id = ${current.id}`);
      await writeAudit(deps.audit, context, {
        operation: 'placement.delete',
        action: 'delete',
        resource: { type: 'recommendation_placement', id: current.id, display: current.key },
        before: current,
      });
      await emit(context, 'merchandising.placement.deleted', current.id, eventData(current));
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof placementDelete>,

    experimentStart: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      const experiment = experimentOf(current);
      if (experiment.status !== 'draft') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { from: experiment.status, to: 'running' },
        });
      }
      // §7.4 start: weights validated.
      const checked = PlacementExperimentInputSchema.safeParse(experiment);
      if (!checked.success) throw invalid('experiment.variants', 'weights_sum_100');
      const next: PlacementExperiment = {
        ...experiment,
        status: 'running',
        started_at: new Date().toISOString(),
        stopped_at: null,
        winner: null,
      };
      return presentOne(
        await save(context, current, { experiment: next }, 'placement.experiment_start'),
      );
    }) satisfies OperationHandler<typeof placementExperimentStart>,

    experimentStop: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      const experiment = experimentOf(current);
      if (experiment.status !== 'running') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { from: experiment.status, to: 'stopped' },
        });
      }
      const winner = input.winner === undefined ? null : variantOf(experiment, input.winner).key;
      const next: PlacementExperiment = {
        ...experiment,
        status: 'stopped',
        stopped_at: new Date().toISOString(),
        winner,
      };
      return presentOne(
        await save(context, current, { experiment: next }, 'placement.experiment_stop'),
      );
    }) satisfies OperationHandler<typeof placementExperimentStop>,

    experimentPromoteWinner: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      const experiment = experimentOf(current);
      if (experiment.status === 'draft') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { from: 'draft', reason: 'not_started' },
        });
      }
      const winner = variantOf(experiment, input.winner ?? experiment.winner);
      const maxItems = winner.max_items ?? current.max_items;
      const changes: Partial<Insert> = {
        experiment: null,
        max_items: maxItems,
        min_items: Math.min(current.min_items, maxItems),
        ...(winner.strategy === null ? {} : { strategy: winner.strategy }),
      };
      const row = await save(context, current, changes, 'placement.experiment_promote_winner');
      return presentOne(row);
    }) satisfies OperationHandler<typeof placementExperimentPromoteWinner>,
  };
}
