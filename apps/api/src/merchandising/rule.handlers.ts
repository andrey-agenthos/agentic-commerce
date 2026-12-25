import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  MAX_ACTIVE_RELATION_RULES,
  resolveList,
  type ListSpec,
  type MatchCondition,
  type MerchandisingJobRun,
  type RelationRule,
  type RelationRuleBody,
  type merchandisingJobCancel,
  type merchandisingJobGet,
  type merchandisingJobList,
  type relationRuleActivate,
  type relationRuleCreate,
  type relationRuleDelete,
  type relationRuleGet,
  type relationRuleList,
  type relationRulePause,
  type relationRulePreview,
  type relationRuleRun,
  type relationRuleUpdate,
} from '@commerce/contracts';
import { db, inArray, newId, schema, sql } from '@commerce/db';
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
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { MerchandisingDependencies } from './ports.js';
import {
  chooseTargetVariants,
  isComplementRule,
  loadCatalogue,
  nextValueOf,
  sameLeafAllowed,
  targetsFor,
  type Availability,
  type RuleSpec,
} from './rule-engine.js';
import { presentRun, queueRun, removeRuleEdges, specOf } from './rule-runs.js';

// F11 §9.1.2 relation rules and merchandising jobs (slice F11.4). Selectors are F13 catalogue
// predicates read through the `catalogue` port; materialization runs in the `merchandising.rules`
// job (rule-runs.ts).

type RuleRow = schema.RelationRuleRow;
type RunRow = schema.RelationRuleRunRow;
type Insert = typeof schema.relationRule.$inferInsert;

const rlr = (id: string) => encodePublicId('rlr', id);
const prd = (id: string) => encodePublicId('prd', id);
const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

/** Preview scans at most this many products (F13 preview uses the same order of magnitude). */
const PREVIEW_SCAN_LIMIT = 20_000;
const DEFAULT_RANKING = { order_by: [{ key: 'match_score' as const, dir: 'desc' as const }] };

const RULE_CHANGE_FIELDS = [
  'name',
  'description',
  'template_key',
  'status',
  'priority',
  'relation_type',
  'source_selector',
  'target_selector',
  'match_conditions',
  'match_mode',
  'min_match_score',
  'ranking',
  'max_targets_per_source',
  'max_targets_per_category',
  'target_variant_strategy',
  'variant_match_attributes',
  'apply_per_source_variant',
  'bidirectional',
  'output_status',
  'channel_ids',
  'reason_code',
] as const;
/** Fields that do not change which edges a rule produces. */
const COSMETIC_FIELDS = new Set(['name', 'description', 'template_key', 'status']);

const RULE_LIST: ListSpec = {
  filters: {
    status: ['eq', 'in', 'nin'],
    relation_type: ['eq', 'in'],
    template_key: ['eq', 'in'],
  },
  sortable: ['priority', 'name', 'created_at'],
  defaultSort: [{ field: 'priority', direction: 'desc' }],
};
const RULE_SORT: SortColumns = {
  id: sql`id`,
  priority: sql`priority`,
  name: sql`name`,
  created_at: sql`created_at`,
};
const RULE_FILTER: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'rlr' },
  status: { expr: sql`status`, type: 'text' },
  relation_type: { expr: sql`relation_type`, type: 'text' },
  template_key: { expr: sql`template_key`, type: 'text' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
};
const JOB_LIST: ListSpec = {
  filters: { job_type: ['eq', 'in'], status: ['eq', 'in', 'nin'], rule_id: ['eq', 'in'] },
  sortable: ['created_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const JOB_SORT: SortColumns = { id: sql`id`, created_at: sql`created_at` };
const JOB_FILTER: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'mjr' },
  job_type: { expr: sql`job_type`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  rule_id: { expr: sql`rule_id`, type: 'uuid', prefix: 'rlr' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
};

const actor = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

/** BR-F11-14 warning of a complement-class rule that allows targets in the source's leaf category. */
const warningsOf = (rule: Pick<RuleSpec, 'relation_type' | 'match_conditions'>) =>
  sameLeafAllowed(rule) ? ['same_leaf_category_allowed'] : [];

export function ruleHandlers(deps: MerchandisingDependencies) {
  /** The stored form of conditions: collection ids decoded; attribute keys kept as given. */
  function conditionsOf(conditions: readonly MatchCondition[]): MatchCondition[] {
    return conditions.map((condition, index) => {
      if (condition.kind !== 'same_collection' || condition.collection_ids === undefined) {
        return condition;
      }
      return {
        ...condition,
        collection_ids: condition.collection_ids.map((ref, at) => {
          const id = decodePublicId('col', ref);
          if (id === undefined) {
            throw invalid(
              `match_conditions.${String(index)}.collection_ids.${String(at)}`,
              'invalid_id',
            );
          }
          return id;
        }),
      };
    });
  }

  function publicConditions(conditions: readonly MatchCondition[]): MatchCondition[] {
    return conditions.map((condition) =>
      condition.kind === 'same_collection' && condition.collection_ids !== undefined
        ? {
            ...condition,
            collection_ids: condition.collection_ids.map((id) => encodePublicId('col', id)),
          }
        : condition,
    );
  }

  async function selector(value: unknown, field: string) {
    const checked = await deps.catalogue.validateSelector(value, field);
    if (checked.normalized === null) {
      const first = checked.errors[0];
      throw invalid(first?.path ?? field, first?.reason ?? 'invalid_predicate', {
        issues: checked.errors,
      });
    }
    return checked.normalized;
  }

  async function channels(environmentId: string, refs: readonly string[]) {
    const ids = refs.map((ref, index) => {
      const id = decodePublicId('chn', ref);
      if (id === undefined) throw notFound(`channel_ids.${String(index)}`);
      return id;
    });
    const known = await deps.channels.existing(environmentId, ids);
    ids.forEach((id, index) => {
      if (!known.has(id)) throw notFound(`channel_ids.${String(index)}`);
    });
    return [...new Set(ids)];
  }

  /** Validates a whole rule body and returns its stored form (§5.2, BR-F11-14). */
  async function normalize(
    environmentId: string,
    body: RelationRuleBody,
  ): Promise<Omit<Insert, 'id' | 'environment_id' | 'status'>> {
    if (body.relation_type === 'frequently_bought_together') {
      throw invalid('relation_type', 'mined_only', { hint: 'complementary' });
    }
    const source = await selector(body.source_selector, 'source_selector');
    const target = await selector(body.target_selector, 'target_selector');
    let conditions = conditionsOf(body.match_conditions ?? []);
    // BR-F11-14: complement-class rules guard against substitutes unless the condition is kept disabled.
    if (
      isComplementRule(body.relation_type) &&
      !conditions.some((condition) => condition.kind === 'not_same_leaf_category')
    ) {
      conditions = [...conditions, { kind: 'not_same_leaf_category', required: true }];
    }
    // §5.2.1 `next_value`: an upgrade between the variants of one product (BR-F11-02).
    const step = nextValueOf({ match_conditions: conditions });
    if (step !== undefined) {
      const at = `match_conditions.${String(conditions.indexOf(step))}`;
      if (body.relation_type !== 'upsell')
        throw invalid('relation_type', 'next_value_needs_upsell');
      if (body.bidirectional === true) throw invalid('bidirectional', 'next_value_is_one_way');
      if (conditions.filter((condition) => condition.kind === 'next_value').length > 1) {
        throw invalid(at, 'next_value_once');
      }
      if (new Set(step.values).size !== step.values.length) {
        throw invalid(`${at}.values`, 'duplicate_value');
      }
      conditions = conditions.map((condition) =>
        condition === step ? { ...step, required: true } : condition,
      );
    }
    const strategy = body.target_variant_strategy ?? 'product_only';
    if (strategy === 'matching_attributes' && (body.variant_match_attributes ?? []).length === 0) {
      throw invalid('variant_match_attributes', 'required_for_matching_attributes');
    }
    return {
      name: body.name,
      description: body.description ?? null,
      template_key: body.template_key ?? 'custom',
      priority: body.priority ?? 0,
      relation_type: body.relation_type,
      source_selector: source,
      target_selector: target,
      match_conditions: conditions,
      match_mode: body.match_mode ?? 'all_required',
      min_match_score: String(body.min_match_score ?? 0),
      ranking: body.ranking ?? DEFAULT_RANKING,
      max_targets_per_source: body.max_targets_per_source ?? 12,
      max_targets_per_category: body.max_targets_per_category ?? null,
      target_variant_strategy: strategy,
      variant_match_attributes: body.variant_match_attributes ?? [],
      apply_per_source_variant: step !== undefined || (body.apply_per_source_variant ?? false),
      // BR-F11-14: alternatives are symmetric.
      bidirectional: body.relation_type === 'alternative' ? true : (body.bidirectional ?? false),
      output_status: body.output_status ?? 'active',
      channel_ids: await channels(environmentId, body.channel_ids ?? []),
      reason_code: body.reason_code ?? null,
    };
  }

  /** The body of a stored rule, in input form (for updates that change some fields). */
  function bodyOf(row: RuleRow): RelationRuleBody {
    return {
      name: row.name,
      description: row.description,
      template_key: row.template_key,
      priority: row.priority,
      relation_type: row.relation_type,
      source_selector: deps.catalogue.publicSelector(row.source_selector),
      target_selector: deps.catalogue.publicSelector(row.target_selector),
      match_conditions: publicConditions(row.match_conditions as MatchCondition[]),
      match_mode: row.match_mode,
      min_match_score: Number(row.min_match_score),
      ranking: row.ranking as RelationRuleBody['ranking'],
      max_targets_per_source: row.max_targets_per_source,
      max_targets_per_category: row.max_targets_per_category,
      target_variant_strategy: row.target_variant_strategy,
      variant_match_attributes: row.variant_match_attributes,
      apply_per_source_variant: row.apply_per_source_variant,
      bidirectional: row.bidirectional,
      output_status: row.output_status,
      channel_ids: row.channel_ids.map((id) => encodePublicId('chn', id)),
      reason_code: row.reason_code,
    };
  }

  async function present(rows: readonly RuleRow[]): Promise<RelationRule[]> {
    const runIds = rows.map((row) => row.last_run_id).filter((id): id is string => id !== null);
    const runs =
      runIds.length === 0
        ? []
        : await db
            .select()
            .from(schema.relationRuleRun)
            .where(inArray(schema.relationRuleRun.id, runIds));
    const runOf = new Map(runs.map((run) => [run.id, run]));
    return rows.map((row) => {
      const body = bodyOf(row);
      const lastRun = row.last_run_id === null ? undefined : runOf.get(row.last_run_id);
      return {
        id: rlr(row.id),
        name: row.name,
        description: row.description,
        template_key: row.template_key,
        status: row.status,
        priority: row.priority,
        relation_type: row.relation_type,
        source_selector: body.source_selector,
        target_selector: body.target_selector,
        match_conditions: body.match_conditions ?? [],
        match_mode: row.match_mode,
        min_match_score: Number(row.min_match_score),
        ranking: body.ranking ?? DEFAULT_RANKING,
        max_targets_per_source: row.max_targets_per_source,
        max_targets_per_category: row.max_targets_per_category,
        target_variant_strategy: row.target_variant_strategy,
        variant_match_attributes: row.variant_match_attributes,
        apply_per_source_variant: row.apply_per_source_variant,
        bidirectional: row.bidirectional,
        output_status: row.output_status,
        channel_ids: body.channel_ids ?? [],
        reason_code: row.reason_code,
        edge_count: row.edge_count,
        last_materialized_at: iso(row.last_materialized_at),
        last_run: lastRun ? presentRun(lastRun) : null,
        warnings: warningsOf({
          relation_type: row.relation_type,
          match_conditions: row.match_conditions as MatchCondition[],
        }),
        version: row.version,
        created_at: new Date(row.created_at).toISOString(),
        updated_at: new Date(row.updated_at).toISOString(),
      };
    });
  }
  const presentOne = async (row: RuleRow) => (await present([row]))[0] as RelationRule;

  const eventData = (row: RuleRow) => ({
    rule_id: rlr(row.id),
    name: row.name,
    relation_type: row.relation_type,
    status: row.status,
  });

  async function find(environmentId: string, ref: string, lock = false): Promise<RuleRow> {
    const id = decodePublicId('rlr', ref);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.relationRule)
      .where(sql`environment_id = ${environmentId} and id = ${id}`)
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function findRun(environmentId: string, ref: string, lock = false): Promise<RunRow> {
    const id = decodePublicId('mjr', ref);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.relationRuleRun)
      .where(sql`environment_id = ${environmentId} and id = ${id}`)
      .limit(1);
    // Not `for update`: the edges a running job writes hold a key share lock on its row.
    const [row] = await (lock ? query.for('no key update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  /** A queued or running run of the rule, if any. */
  async function pendingRun(ruleId: string): Promise<RunRow | undefined> {
    const [row] = await db
      .select()
      .from(schema.relationRuleRun)
      .where(sql`rule_id = ${ruleId} and status in ('queued', 'running')`)
      .limit(1);
    return row;
  }

  async function cancelQueued(ruleId: string) {
    await db
      .update(schema.relationRuleRun)
      .set({ status: 'cancelled', completed_at: new Date(), error: 'rule_changed' })
      .where(sql`rule_id = ${ruleId} and status = 'queued'`);
  }

  async function updateRule(
    context: OperationContext,
    current: RuleRow,
    changes: Partial<Insert>,
    operation: string,
  ): Promise<RuleRow> {
    const [row] = await db
      .update(schema.relationRule)
      .set({ ...changes, version: sql`${schema.relationRule.version} + 1`, ...actor(context) })
      .where(sql`id = ${current.id}`)
      .returning();
    if (!row) throw notFound('id');
    const diff = diffFields(current, row, RULE_CHANGE_FIELDS);
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'relation_rule', id: row.id },
      before: current,
      after: row,
    });
    if (Object.keys(diff).length > 0) {
      await emit(
        context,
        'merchandising.relation_rule.updated',
        row.id,
        { ...eventData(row), changed_fields: Object.keys(diff) },
        diff,
      );
    }
    return row;
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, RULE_LIST);
      const cursorQuery = {
        op: 'relation_rule.list',
        filter: input.filter ?? null,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<RuleRow>(sql`
        select * from relation_rule
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, RULE_FILTER)}
          and ${after ? keysetWhere(list.sort, after, RULE_SORT) : sql`true`}
        order by ${orderBy(list.sort, RULE_SORT)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(sql`
          select count(*)::text as n from relation_rule
          where environment_id = ${environment.id} and ${predicateToSql(list.filter, RULE_FILTER)}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: await present(page.items),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof relationRuleList>,

    get: (async (input, context) =>
      presentOne(await find(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof relationRuleGet
    >,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const values = await normalize(environment.id, input);
      const [row] = await db
        .insert(schema.relationRule)
        .values({
          ...values,
          id: newId(),
          environment_id: environment.id,
          status: 'draft',
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actor(context),
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'relation_rule.create',
        action: 'create',
        resource: { type: 'relation_rule', id: row.id },
        after: row,
      });
      await emit(context, 'merchandising.relation_rule.created', row.id, eventData(row));
      return presentOne(row);
    }) satisfies OperationHandler<typeof relationRuleCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      const patch: Partial<RelationRuleBody> = Object.fromEntries(
        Object.entries(input).filter(([key]) => key !== 'id' && key !== 'expected_version'),
      );
      const merged = { ...bodyOf(current), ...patch };
      // A new relation type re-applies BR-F11-14 to the conditions the caller sent or kept.
      const values = await normalize(environment.id, merged);
      let row = await updateRule(context, current, values, 'relation_rule.update');
      const changed = Object.keys(diffFields(current, row, RULE_CHANGE_FIELDS));
      // An active rule re-materializes when what it produces may have changed (§8.13 rule change).
      if (row.status === 'active' && changed.some((field) => !COSMETIC_FIELDS.has(field))) {
        await cancelQueued(row.id);
        const run = await queueRun(context, row, 'rule_change', { full: true });
        [row = current] = await db
          .update(schema.relationRule)
          .set({ last_run_id: run.id })
          .where(sql`id = ${row.id}`)
          .returning();
      }
      return presentOne(row);
    }) satisfies OperationHandler<typeof relationRuleUpdate>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      let removed = 0;
      if (input.keep_edges_as_manual === true) {
        await db.execute(sql`
          update product_relation set origin = 'manual', origin_detail = 'manual',
                 version = version + 1, updated_at = now()
           where rule_id = ${current.id}::uuid and origin = 'rule' and status <> 'rejected'`);
      } else {
        const rows = await removeRuleEdges(current.id);
        removed = rows.length;
        for (const row of rows.slice(0, 100)) {
          await emit(context, 'merchandising.relation.deleted', row.id, {
            relation_id: encodePublicId('rel', row.id),
            source_product_id: prd(row.source_product_id),
            target_product_id: prd(row.target_product_id),
            relation_type: row.relation_type,
            origin: row.origin,
            status: row.status,
          });
        }
      }
      await db
        .update(schema.relationRule)
        .set({ last_run_id: null })
        .where(sql`id = ${current.id}`);
      await db.delete(schema.relationRule).where(sql`id = ${current.id}`);
      await writeAudit(deps.audit, context, {
        operation: 'relation_rule.delete',
        action: 'delete',
        resource: { type: 'relation_rule', id: current.id },
        before: current,
        context: {
          removed_edges: removed,
          keep_edges_as_manual: input.keep_edges_as_manual === true,
        },
      });
      await emit(context, 'merchandising.relation_rule.deleted', current.id, eventData(current));
      return { deleted: true as const, removed_edges: removed };
    }) satisfies OperationHandler<typeof relationRuleDelete>,

    activate: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      if (current.status === 'active') {
        throw new ApiError({ code: 'STATE_TRANSITION', field: 'id', details: { from: 'active' } });
      }
      // BR-F11-15.
      const counted = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from relation_rule
         where environment_id = ${environment.id} and status = 'active'`);
      if (Number(counted.rows[0]?.n ?? 0) >= MAX_ACTIVE_RELATION_RULES) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { limit: MAX_ACTIVE_RELATION_RULES, reason: 'active_relation_rules' },
        });
      }
      const active = await updateRule(
        context,
        current,
        { status: 'active' },
        'relation_rule.activate',
      );
      const run = await queueRun(context, active, 'rule_change', { full: true });
      const [row = active] = await db
        .update(schema.relationRule)
        .set({ last_run_id: run.id })
        .where(sql`id = ${active.id}`)
        .returning();
      return { rule: await presentOne(row), run: presentRun(run) };
    }) satisfies OperationHandler<typeof relationRuleActivate>,

    pause: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await find(environment.id, input.id, true);
      if (current.status !== 'active') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { from: current.status },
        });
      }
      await cancelQueued(current.id);
      let removed = 0;
      const changes: Partial<Insert> = { status: 'paused' };
      if (input.remove_edges === true) {
        removed = (await removeRuleEdges(current.id)).length;
        changes.edge_count = 0;
      }
      const row = await updateRule(context, current, changes, 'relation_rule.pause');
      return { rule: await presentOne(row), removed_edges: removed };
    }) satisfies OperationHandler<typeof relationRulePause>,

    preview: (async (input, context) => {
      const environment = environmentOf(context);
      const {
        sample_source_product_ids: sampleIds,
        sample_size: size,
        channel_id,
        ...body
      } = input;
      const values = await normalize(environment.id, { ...body, name: body.name ?? 'preview' });
      const channel =
        channel_id === undefined ? undefined : (await channels(environment.id, [channel_id]))[0];
      const spec: RuleSpec = specOf({
        ...values,
        id: newId(),
        environment_id: environment.id,
        status: 'draft',
      } as RuleRow);
      const samples = sampleIds?.map((ref, index) => {
        const id = decodePublicId('prd', ref);
        if (id === undefined) throw notFound(`sample_source_product_ids.${String(index)}`);
        return id;
      });
      const catalogue = await loadCatalogue(deps, environment.id, spec, {
        scanLimit: PREVIEW_SCAN_LIMIT,
        ...(channel === undefined ? {} : { channelId: channel }),
      });
      const sampleSources =
        samples === undefined
          ? catalogue.sources.slice(0, size ?? 5)
          : (
              await loadCatalogue(deps, environment.id, spec, {
                sourceIds: samples,
                sourcesOnly: true,
                ...(channel === undefined ? {} : { channelId: channel }),
              })
            ).sources.slice(0, 10);
      const available: Availability = async (ids, channelId) => {
        const described = await deps.stock.describe(ids, channelId, undefined);
        return new Set([...described].filter(([, entry]) => entry.is_available).map(([id]) => id));
      };
      const names = await deps.products.find(environment.id, [
        ...new Set([
          ...sampleSources.map((source) => source.productId),
          ...catalogue.targets.map((target) => target.productId),
        ]),
      ]);
      const summary = (id: string) => ({ id: prd(id), name: names.get(id)?.name ?? '' });
      let targetsSeen = 0;
      const out = [];
      for (const source of sampleSources) {
        const { chosen } = targetsFor(spec, source, catalogue);
        targetsSeen += chosen.length;
        const variants = await chooseTargetVariants(
          spec,
          chosen.map((candidate) => ({ source, candidate })),
          catalogue,
          available,
        );
        out.push({
          source: summary(source.productId),
          source_variant_id:
            source.variantId === null ? null : encodePublicId('var', source.variantId),
          targets: chosen.map((candidate, index) => {
            const variant = variants[index] ?? null;
            return {
              product: summary(candidate.target.productId),
              variant_id: variant === null ? null : encodePublicId('var', variant),
              match_score: candidate.score,
              reason_params: candidate.params,
              conditions: candidate.conditions,
            };
          }),
        });
      }
      const perSource = sampleSources.length === 0 ? 0 : targetsSeen / sampleSources.length;
      const estimated = Math.round(
        perSource * catalogue.sources.length * (spec.bidirectional ? 2 : 1),
      );
      return {
        sources_matched: catalogue.sources.length,
        targets_matched: catalogue.targets.length,
        estimated_edges: estimated,
        truncated: catalogue.truncated,
        samples: out,
        warnings: warningsOf(spec),
      };
    }) satisfies OperationHandler<typeof relationRulePreview>,

    run: (async (input, context) => {
      const environment = environmentOf(context);
      const rule = await find(environment.id, input.id, true);
      if (rule.status !== 'active') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { from: rule.status },
        });
      }
      const pending = await pendingRun(rule.id);
      if (pending) {
        throw new ApiError({
          code: 'CONFLICT',
          field: 'id',
          details: { job_run_id: encodePublicId('mjr', pending.id), status: pending.status },
        });
      }
      const productIds = input.scope?.product_ids?.map((ref, index) => {
        const id = decodePublicId('prd', ref);
        if (id === undefined) throw notFound(`scope.product_ids.${String(index)}`);
        return id;
      });
      const run = await queueRun(
        context,
        rule,
        context.principal.dashboardSession === true ? 'manual' : 'api',
        productIds === undefined || input.scope?.full === true
          ? { full: true }
          : { product_ids: [...new Set(productIds)] },
      );
      await db
        .update(schema.relationRule)
        .set({ last_run_id: run.id })
        .where(sql`id = ${rule.id}`);
      await writeAudit(deps.audit, context, {
        operation: 'relation_rule.run',
        action: 'update',
        resource: { type: 'relation_rule', id: rule.id },
        context: { job_run_id: run.id },
      });
      return presentRun(run);
    }) satisfies OperationHandler<typeof relationRuleRun>,

    jobList: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, JOB_LIST);
      const cursorQuery = {
        op: 'merchandising_job.list',
        filter: input.filter ?? null,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<RunRow>(sql`
        select * from relation_rule_run
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, JOB_FILTER)}
          and ${after ? keysetWhere(list.sort, after, JOB_SORT) : sql`true`}
        order by ${orderBy(list.sort, JOB_SORT)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(sql`
          select count(*)::text as n from relation_rule_run
          where environment_id = ${environment.id} and ${predicateToSql(list.filter, JOB_FILTER)}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: page.items.map(presentRun),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof merchandisingJobList>,

    jobGet: (async (input, context) =>
      presentRun(await findRun(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof merchandisingJobGet
    >,

    jobCancel: (async (input, context): Promise<MerchandisingJobRun> => {
      const environment = environmentOf(context);
      const run = await findRun(environment.id, input.id, true);
      // A running job notices at its next step and rolls back (run-control.ts).
      if (run.status !== 'queued' && run.status !== 'running') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'id',
          details: { from: run.status },
        });
      }
      const [row] = await db
        .update(schema.relationRuleRun)
        .set({ status: 'cancelled', completed_at: new Date(), error: 'cancelled' })
        .where(sql`id = ${run.id}`)
        .returning();
      if (!row) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: 'merchandising_job.cancel',
        action: 'update',
        resource: { type: 'relation_rule_run', id: row.id },
        before: run,
        after: row,
      });
      return presentRun(row);
    }) satisfies OperationHandler<typeof merchandisingJobCancel>,
  };
}
