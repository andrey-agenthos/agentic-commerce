import {
  ApiError,
  assertExpectedVersion,
  MAX_MERCH_RULES,
  resolveList,
  searchError,
  type ListSpec,
  type MerchActions,
  type MerchandisingRule,
  type MerchSelector,
  type searchMerchandisingRuleActivate,
  type searchMerchandisingRuleArchive,
  type searchMerchandisingRuleCreate,
  type searchMerchandisingRuleDelete,
  type searchMerchandisingRuleDuplicate,
  type searchMerchandisingRuleGet,
  type searchMerchandisingRuleList,
  type searchMerchandisingRulePause,
  type searchMerchandisingRuleReorder,
  type searchMerchandisingRuleRestore,
  type searchMerchandisingRuleUpdate,
  type SearchPreviewDraftRule,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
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
import { DRAFT_RULE_ID, type RuleRow as PreviewRuleRow } from './merchandising.js';
import type { SearchDependencies, SearchTargetType } from './ports.js';
import {
  actorColumns,
  channelIds,
  creatorColumns,
  escapeLike,
  iso,
  isoRequired,
  locales,
  normalizeTerms,
  publicId,
  rawId,
  window,
} from './support.js';

// F22 §5.1.4 merchandising rules (slice F22.1): CRUD, S-11 action validation and the §7.2 state
// machine (draft → active ⇄ paused, any but archived → archived, archived → draft). Applying them
// to results: storefront-search.ts (F22.5) and merchandising.ts (F22.7).

type RuleRow = schema.SearchMerchandisingRuleRow;
/** `writable` needs a name; a draft under preview may have none. */
const DRAFT_NAME_PLACEHOLDER = 'draft';
type Status = RuleRow['status'];
type Warning = { code: string; field: string; details: Record<string, unknown> };
type Writable = {
  name: string;
  description: string | null;
  priority: number;
  trigger_type: RuleRow['trigger_type'];
  query_match: RuleRow['query_match'];
  queries: string[];
  category_id: string | null;
  include_subcategories: boolean;
  collection_id: string | null;
  brand_id: string | null;
  channel_ids: string[];
  locales: string[];
  segment_ids: string[];
  starts_at: Date | null;
  ends_at: Date | null;
  actions: MerchActions;
  stop_processing: boolean;
};

const WRITABLE_FIELDS: readonly (keyof Writable)[] = [
  'name',
  'description',
  'priority',
  'trigger_type',
  'query_match',
  'queries',
  'category_id',
  'include_subcategories',
  'collection_id',
  'brand_id',
  'channel_ids',
  'locales',
  'segment_ids',
  'starts_at',
  'ends_at',
  'actions',
  'stop_processing',
];

/** §7.2: from which statuses each action may run, and where it leads. */
const TRANSITIONS: Record<
  'activate' | 'pause' | 'archive' | 'restore',
  { from: Status[]; to: Status }
> = {
  activate: { from: ['draft', 'paused'], to: 'active' },
  pause: { from: ['active'], to: 'paused' },
  archive: { from: ['draft', 'active', 'paused'], to: 'archived' },
  restore: { from: ['archived'], to: 'draft' },
};

const SELECTOR_TARGETS: Record<
  'product_ids' | 'brand_ids' | 'category_ids' | 'collection_ids' | 'tag_ids',
  { prefix: string; type: SearchTargetType }
> = {
  product_ids: { prefix: 'prd', type: 'product' },
  brand_ids: { prefix: 'brd', type: 'brand' },
  category_ids: { prefix: 'cat', type: 'category' },
  collection_ids: { prefix: 'col', type: 'collection' },
  tag_ids: { prefix: 'tag', type: 'tag' },
};

const LIST_SPEC: ListSpec = {
  filters: { status: ['eq', 'in', 'nin'], trigger_type: ['eq', 'in'], category_id: ['eq'] },
  sortable: ['priority', 'name', 'updated_at'],
  defaultSort: [{ field: 'priority', direction: 'asc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  priority: sql`priority`,
  name: sql`name`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'smr' },
  status: { expr: sql`status`, type: 'text' },
  trigger_type: { expr: sql`trigger_type`, type: 'text' },
  category_id: { expr: sql`category_id`, type: 'uuid', prefix: 'cat' },
};

/** BR-F22-016: live iff active and inside its schedule. */
export function liveState(
  row: Pick<RuleRow, 'status' | 'starts_at' | 'ends_at'>,
  now = new Date(),
) {
  if (row.status !== 'active') return 'off' as const;
  if (row.starts_at !== null && new Date(row.starts_at) > now) return 'scheduled' as const;
  if (row.ends_at !== null && new Date(row.ends_at) <= now) return 'expired' as const;
  return 'live' as const;
}

const hasSelector = (selector: MerchSelector) =>
  Object.values(selector).some((value) =>
    Array.isArray(value) ? value.length > 0 : value !== undefined,
  );

function hasAction(actions: MerchActions): boolean {
  return (
    (actions.pins?.length ?? 0) > 0 ||
    (actions.boosts?.length ?? 0) > 0 ||
    (actions.buries?.length ?? 0) > 0 ||
    (actions.hides?.length ?? 0) > 0 ||
    (actions.filters?.length ?? 0) > 0 ||
    (actions.sort ?? null) !== null ||
    (actions.banner ?? null) !== null
  );
}

export function merchRuleHandlers(deps: SearchDependencies) {
  async function find(environmentId: string, ref: string, lock = false): Promise<RuleRow> {
    const id = rawId('smr', ref, 'id');
    const query = db
      .select()
      .from(schema.searchMerchandisingRule)
      .where(
        and(
          eq(schema.searchMerchandisingRule.environment_id, environmentId),
          eq(schema.searchMerchandisingRule.id, id),
        ),
      )
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  /** Pins whose product is published in none of the rule's channels (all channels if none). */
  async function pinWarnings(
    environmentId: string,
    row: Pick<Writable, 'actions' | 'channel_ids'>,
  ) {
    const pins = row.actions.pins ?? [];
    const ids = pins.map((pin) => decodePin(pin.product_id));
    const unpublished = new Set(
      await deps.products.unpublished(environmentId, ids, row.channel_ids),
    );
    const warnings: Warning[] = [];
    pins.forEach((pin, index) => {
      if (unpublished.has(decodePin(pin.product_id))) {
        warnings.push({
          code: 'MERCH_RULE_INVALID_TARGET',
          field: `actions.pins[${String(index)}].product_id`,
          details: { reason: 'not_published' },
        });
      }
    });
    return warnings;
  }

  const decodePin = (ref: string) => rawId('prd', ref, 'actions.pins');

  async function present(environmentId: string, row: RuleRow): Promise<MerchandisingRule> {
    return {
      id: publicId('smr', row.id),
      name: row.name,
      description: row.description,
      status: row.status,
      live_state: liveState(row),
      priority: row.priority,
      trigger_type: row.trigger_type,
      query_match: row.query_match,
      queries: row.queries,
      category_id: row.category_id === null ? null : publicId('cat', row.category_id),
      include_subcategories: row.include_subcategories,
      collection_id: row.collection_id === null ? null : publicId('col', row.collection_id),
      brand_id: row.brand_id === null ? null : publicId('brd', row.brand_id),
      channel_ids: row.channel_ids.map((id) => publicId('chn', id)),
      locales: row.locales,
      segment_ids: row.segment_ids.map((id) => publicId('seg', id)),
      starts_at: iso(row.starts_at),
      ends_at: iso(row.ends_at),
      actions: row.actions,
      stop_processing: row.stop_processing,
      last_matched_at: iso(row.last_matched_at),
      match_count_30d: row.match_count_30d,
      warnings:
        row.status === 'archived'
          ? []
          : await pinWarnings(environmentId, {
              actions: row.actions,
              channel_ids: row.channel_ids,
            }),
      version: row.version,
      created_at: isoRequired(row.created_at),
      updated_at: isoRequired(row.updated_at),
    };
  }

  /** S-11 selectors and pins: ids normalized to public form, every target existing. */
  async function checkActions(environmentId: string, actions: MerchActions): Promise<MerchActions> {
    if (!hasAction(actions)) throw invalid('actions', 'empty');
    const wanted = new Map<SearchTargetType, Map<string, string>>();
    const want = (type: SearchTargetType, id: string, field: string) => {
      const ids = wanted.get(type) ?? new Map<string, string>();
      ids.set(id, field);
      wanted.set(type, ids);
    };
    const out: MerchActions = { ...actions };
    if (actions.pins) {
      const positions = new Set<number>();
      out.pins = actions.pins.map((pin, index) => {
        const field = `actions.pins[${String(index)}]`;
        if (positions.has(pin.position)) throw invalid(`${field}.position`, 'duplicate');
        positions.add(pin.position);
        const id = rawId('prd', pin.product_id, `${field}.product_id`);
        want('product', id, `${field}.product_id`);
        return { product_id: publicId('prd', id), position: pin.position };
      });
      const products = new Set(out.pins.map((pin) => pin.product_id));
      if (products.size !== out.pins.length) throw invalid('actions.pins', 'duplicate_product');
    }
    const selector = (value: MerchSelector, field: string): MerchSelector => {
      if (!hasSelector(value)) throw invalid(field, 'empty');
      const next: MerchSelector = { ...value };
      for (const [key, target] of Object.entries(SELECTOR_TARGETS) as [
        keyof typeof SELECTOR_TARGETS,
        (typeof SELECTOR_TARGETS)[keyof typeof SELECTOR_TARGETS],
      ][]) {
        const ids = value[key];
        if (!ids) continue;
        next[key] = ids.map((ref, index) => {
          const at = `${field}.${key}[${String(index)}]`;
          const id = rawId(target.prefix, ref, at);
          want(target.type, id, at);
          return publicId(target.prefix, id);
        });
      }
      if (value.attribute) {
        const attributeId = rawId(
          'atr',
          value.attribute.attribute_id,
          `${field}.attribute.attribute_id`,
        );
        want('attribute', attributeId, `${field}.attribute.attribute_id`);
        next.attribute = {
          attribute_id: publicId('atr', attributeId),
          value_ids: value.attribute.value_ids.map((ref, index) => {
            const at = `${field}.attribute.value_ids[${String(index)}]`;
            const id = rawId('atv', ref, at);
            want('attribute_value', id, at);
            return publicId('atv', id);
          }),
        };
      }
      if (value.price?.min !== undefined && value.price.max !== undefined) {
        if (Number(value.price.min) > Number(value.price.max))
          throw invalid(`${field}.price`, 'min_above_max');
      }
      return next;
    };
    if (actions.boosts) {
      out.boosts = actions.boosts.map((boost, index) => ({
        ...boost,
        selector: selector(boost.selector, `actions.boosts[${String(index)}].selector`),
      }));
    }
    if (actions.buries) {
      out.buries = actions.buries.map((bury, index) => ({
        ...bury,
        selector: selector(bury.selector, `actions.buries[${String(index)}].selector`),
      }));
    }
    if (actions.hides) {
      out.hides = actions.hides.map((hide, index) => ({
        selector: selector(hide.selector, `actions.hides[${String(index)}].selector`),
      }));
    }
    for (const [type, ids] of wanted) {
      const list = [...ids.keys()];
      const found =
        type === 'product'
          ? await deps.products.existing(environmentId, list)
          : await deps.targets[type](environmentId, list);
      for (const [id, field] of ids) {
        if (!found.has(id))
          throw searchError('MERCH_RULE_INVALID_TARGET', field, { reason: 'not_found' });
      }
    }
    return out;
  }

  async function trigger(
    environmentId: string,
    type: SearchTargetType & ('category' | 'collection' | 'brand'),
    ref: string | null | undefined,
    field: string,
  ): Promise<string | null> {
    if (!ref) return null;
    const prefix = { category: 'cat', collection: 'col', brand: 'brd' }[type];
    const id = rawId(prefix, ref, field);
    if (!(await deps.targets[type](environmentId, [id])).has(id)) {
      throw searchError('MERCH_RULE_INVALID_TARGET', field, { reason: 'not_found' });
    }
    return id;
  }

  async function writable(
    environmentId: string,
    input: {
      name: string;
      description?: string | null | undefined;
      priority?: number | undefined;
      trigger_type: RuleRow['trigger_type'];
      query_match?: RuleRow['query_match'] | undefined;
      queries?: readonly string[] | undefined;
      category_id?: string | null | undefined;
      include_subcategories?: boolean | undefined;
      collection_id?: string | null | undefined;
      brand_id?: string | null | undefined;
      channel_ids?: readonly string[] | undefined;
      locales?: readonly string[] | undefined;
      segment_ids?: readonly string[] | undefined;
      starts_at?: string | null | undefined;
      ends_at?: string | null | undefined;
      actions: MerchActions;
      stop_processing?: boolean | undefined;
    },
  ): Promise<Writable> {
    window(input.starts_at, input.ends_at);
    const name = input.name.trim();
    if (name.length === 0) throw invalid('name', 'empty');
    const isQuery = input.trigger_type === 'query';
    const queries = isQuery ? normalizeTerms(input.queries ?? [], 'queries') : [];
    if (isQuery && queries.length === 0) throw new ApiError({ code: 'REQUIRED', field: 'queries' });
    if (isQuery && !input.query_match)
      throw new ApiError({ code: 'REQUIRED', field: 'query_match' });
    const pick = (type: 'category' | 'collection' | 'brand') => {
      const ref = input[`${type}_id`];
      if (input.trigger_type !== type) return Promise.resolve(null);
      if (!ref) throw new ApiError({ code: 'REQUIRED', field: `${type}_id` });
      return trigger(environmentId, type, ref, `${type}_id`);
    };
    const segmentIds = (input.segment_ids ?? []).map((ref, index) =>
      rawId('seg', ref, `segment_ids[${String(index)}]`),
    );
    const knownSegments = await deps.segments.existing(environmentId, segmentIds);
    segmentIds.forEach((id, index) => {
      if (!knownSegments.has(id)) throw notFound(`segment_ids[${String(index)}]`);
    });
    return {
      name,
      description: input.description ?? null,
      priority: input.priority ?? 100,
      trigger_type: input.trigger_type,
      query_match: isQuery ? (input.query_match ?? null) : null,
      queries,
      category_id: await pick('category'),
      include_subcategories: input.include_subcategories ?? true,
      collection_id: await pick('collection'),
      brand_id: await pick('brand'),
      channel_ids: await channelIds(deps, environmentId, input.channel_ids ?? [], 'channel_ids'),
      locales: locales(input.locales ?? [], 'locales'),
      segment_ids: [...new Set(segmentIds)],
      starts_at: input.starts_at ? new Date(input.starts_at) : null,
      ends_at: input.ends_at ? new Date(input.ends_at) : null,
      actions: await checkActions(environmentId, input.actions),
      stop_processing: input.stop_processing ?? false,
    };
  }

  async function assertCapacity(environmentId: string) {
    const counted = await db.execute<{ n: string }>(sql`
      select count(*)::text as n from search_merchandising_rule
      where environment_id = ${environmentId} and status <> 'archived'`);
    if (Number(counted.rows[0]?.n ?? 0) >= MAX_MERCH_RULES) {
      throw searchError('SEARCH_SETTINGS_LIMIT', 'name', { max: MAX_MERCH_RULES });
    }
  }

  async function assertNameFree(environmentId: string, name: string, exceptId?: string) {
    const found = await db.execute<{ id: string }>(sql`
      select id from search_merchandising_rule
      where environment_id = ${environmentId} and status <> 'archived' and name = ${name}
        ${exceptId === undefined ? sql`` : sql`and id <> ${exceptId}`}
      limit 1`);
    if (found.rows[0]) throw new ApiError({ code: 'UNIQUE', field: 'name' });
  }

  /** On activation (and edits of an active rule) unpublished pins are an error, not a warning. */
  async function assertActivatable(
    environmentId: string,
    values: Pick<Writable, 'actions' | 'channel_ids'>,
  ) {
    const [first] = await pinWarnings(environmentId, values);
    if (first) throw searchError('MERCH_RULE_INVALID_TARGET', first.field, first.details);
  }

  const toIso = (values: Writable | RuleRow) => ({
    ...values,
    starts_at: iso(values.starts_at),
    ends_at: iso(values.ends_at),
  });

  async function insert(context: OperationContext, values: Writable, operation: string) {
    const environment = environmentOf(context);
    await assertCapacity(environment.id);
    await assertNameFree(environment.id, values.name);
    const [row] = (await db
      .insert(schema.searchMerchandisingRule)
      .values({
        environment_id: environment.id,
        ...values,
        status: 'draft',
        ...creatorColumns(context),
      })
      .returning()) as [RuleRow];
    await writeAudit(deps.audit, context, {
      operation,
      action: 'create',
      resource: { type: 'search_merchandising_rule', id: row.id, display: row.name },
      after: row,
    });
    const out = await present(environment.id, row);
    await emit(context, 'search.merchandising_rule.created', row.id, out);
    return out;
  }

  async function transition(
    context: OperationContext,
    ref: string,
    action: keyof typeof TRANSITIONS,
  ): Promise<MerchandisingRule> {
    const environment = environmentOf(context);
    const row = await find(environment.id, ref, true);
    const rule = TRANSITIONS[action];
    if (!rule.from.includes(row.status)) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'status',
        details: { from: row.status, to: rule.to },
      });
    }
    if (rule.to === 'active') {
      await assertActivatable(environment.id, {
        actions: row.actions,
        channel_ids: row.channel_ids,
      });
    }
    if (action === 'restore') {
      await assertCapacity(environment.id);
      await assertNameFree(environment.id, row.name, row.id);
    }
    const [saved] = (await db
      .update(schema.searchMerchandisingRule)
      .set({
        status: rule.to,
        version: sql`${schema.searchMerchandisingRule.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.searchMerchandisingRule.id, row.id))
      .returning()) as [RuleRow];
    await writeAudit(deps.audit, context, {
      operation: `search_merchandising_rule.${action}`,
      action: 'update',
      resource: { type: 'search_merchandising_rule', id: row.id, display: row.name },
      before: row,
      after: saved,
    });
    const out = await present(environment.id, saved);
    await emit(
      context,
      'search.merchandising_rule.status_changed',
      saved.id,
      { ...out, from: row.status, to: saved.status },
      { status: [row.status, saved.status] },
    );
    return out;
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'search_merchandising_rule.list',
        filter: input.filter ?? null,
        sort: list.sort,
        search: list.search,
        live_now: input.live_now ?? null,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const term = list.search ? `%${escapeLike(list.search)}%` : null;
      const search =
        term === null
          ? sql`true`
          : sql`(name ilike ${term} or exists (select 1 from unnest(queries) q where q ilike ${term}))`;
      const live =
        input.live_now === true
          ? sql`status = 'active' and (starts_at is null or starts_at <= now())
              and (ends_at is null or ends_at > now())`
          : sql`true`;
      const where = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search} and ${live}`;
      const found = await db.execute<RuleRow>(sql`
        select * from search_merchandising_rule where ${where}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from search_merchandising_rule where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const items: MerchandisingRule[] = [];
      for (const row of page.items) items.push(await present(environment.id, row));
      return {
        items,
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof searchMerchandisingRuleList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id);
      // The query log (F22.10) feeds these; until it exists there is nothing to count.
      return {
        ...(await present(environment.id, row)),
        stats_30d: { matches: row.match_count_30d, ctr_on_pins: 0 },
      };
    }) satisfies OperationHandler<typeof searchMerchandisingRuleGet>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const values = await writable(environment.id, input);
      return insert(context, values, 'search_merchandising_rule.create');
    }) satisfies OperationHandler<typeof searchMerchandisingRuleCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id, true);
      assertExpectedVersion(row.version, input.expected_version);
      if (row.status === 'archived') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'status',
          details: { from: row.status },
        });
      }
      const current = await present(environment.id, row);
      const has = (key: keyof typeof input) => input[key] !== undefined;
      const values = await writable(environment.id, {
        name: input.name ?? row.name,
        description: has('description') ? input.description : row.description,
        priority: input.priority ?? row.priority,
        trigger_type: input.trigger_type ?? row.trigger_type,
        query_match: has('query_match') ? input.query_match : row.query_match,
        queries: input.queries ?? row.queries,
        category_id: has('category_id') ? input.category_id : current.category_id,
        include_subcategories: input.include_subcategories ?? row.include_subcategories,
        collection_id: has('collection_id') ? input.collection_id : current.collection_id,
        brand_id: has('brand_id') ? input.brand_id : current.brand_id,
        channel_ids: input.channel_ids ?? current.channel_ids,
        locales: input.locales ?? row.locales,
        segment_ids: input.segment_ids ?? current.segment_ids,
        starts_at: has('starts_at') ? input.starts_at : current.starts_at,
        ends_at: has('ends_at') ? input.ends_at : current.ends_at,
        actions: input.actions ?? current.actions,
        stop_processing: input.stop_processing ?? row.stop_processing,
      });
      const changes = diffFields(toIso(row), toIso(values), WRITABLE_FIELDS);
      if (Object.keys(changes).length === 0) return current;
      if (values.name !== row.name) await assertNameFree(environment.id, values.name, row.id);
      if (row.status === 'active') await assertActivatable(environment.id, values);
      const [saved] = (await db
        .update(schema.searchMerchandisingRule)
        .set({
          ...values,
          version: sql`${schema.searchMerchandisingRule.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.searchMerchandisingRule.id, row.id))
        .returning()) as [RuleRow];
      await writeAudit(deps.audit, context, {
        operation: 'search_merchandising_rule.update',
        action: 'update',
        resource: { type: 'search_merchandising_rule', id: row.id, display: saved.name },
        before: row,
        after: saved,
      });
      const out = await present(environment.id, saved);
      await emit(context, 'search.merchandising_rule.updated', saved.id, out, changes);
      return out;
    }) satisfies OperationHandler<typeof searchMerchandisingRuleUpdate>,

    activate: (async (input, context) =>
      transition(context, input.id, 'activate')) satisfies OperationHandler<
      typeof searchMerchandisingRuleActivate
    >,
    pause: (async (input, context) =>
      transition(context, input.id, 'pause')) satisfies OperationHandler<
      typeof searchMerchandisingRulePause
    >,
    archive: (async (input, context) =>
      transition(context, input.id, 'archive')) satisfies OperationHandler<
      typeof searchMerchandisingRuleArchive
    >,
    restore: (async (input, context) =>
      transition(context, input.id, 'restore')) satisfies OperationHandler<
      typeof searchMerchandisingRuleRestore
    >,

    reorder: (async (input, context) => {
      const environment = environmentOf(context);
      const seen = new Set<string>();
      const items: MerchandisingRule[] = [];
      for (const [index, item] of input.items.entries()) {
        const row = await find(environment.id, item.id, true).catch((error: unknown) => {
          throw error instanceof ApiError && error.items[0]?.code === 'NOT_FOUND'
            ? notFound(`items[${String(index)}].id`)
            : error;
        });
        if (seen.has(row.id)) throw invalid(`items[${String(index)}].id`, 'duplicate');
        seen.add(row.id);
        if (row.priority === item.priority) {
          items.push(await present(environment.id, row));
          continue;
        }
        const [saved] = (await db
          .update(schema.searchMerchandisingRule)
          .set({
            priority: item.priority,
            version: sql`${schema.searchMerchandisingRule.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.searchMerchandisingRule.id, row.id))
          .returning()) as [RuleRow];
        await writeAudit(deps.audit, context, {
          operation: 'search_merchandising_rule.reorder',
          action: 'update',
          resource: { type: 'search_merchandising_rule', id: row.id, display: row.name },
          before: row,
          after: saved,
        });
        const out = await present(environment.id, saved);
        await emit(context, 'search.merchandising_rule.updated', saved.id, out, {
          priority: [row.priority, saved.priority],
        });
        items.push(out);
      }
      return { items };
    }) satisfies OperationHandler<typeof searchMerchandisingRuleReorder>,

    duplicate: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id);
      const name = input.name.trim();
      if (name.length === 0) throw invalid('name', 'empty');
      const values = Object.fromEntries(
        WRITABLE_FIELDS.map((field) => [field, row[field]]),
      ) as Writable;
      return insert(context, { ...values, name }, 'search_merchandising_rule.duplicate');
    }) satisfies OperationHandler<typeof searchMerchandisingRuleDuplicate>,

    /**
     * F22.7 `search.preview` `draft_rule`: validated as on create (an error names `draft_rule.…`),
     * as a live row; with `id` it stands in for that saved rule (its name and creation time).
     */
    draftRow: async (
      environmentId: string,
      input: SearchPreviewDraftRule,
      at: Date,
    ): Promise<PreviewRuleRow> => {
      try {
        const saved = input.id ? await find(environmentId, input.id) : null;
        const fields = await writable(environmentId, {
          ...input,
          name: input.name ?? saved?.name ?? DRAFT_NAME_PLACEHOLDER,
        });
        return {
          ...fields,
          id: saved?.id ?? DRAFT_RULE_ID,
          name: input.name ?? saved?.name ?? '',
          status: 'active',
          created_at: saved?.created_at ?? at,
        };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        throw new ApiError(
          error.items.map((item) => ({
            code: item.code,
            field: item.field ? `draft_rule.${item.field}` : 'draft_rule',
            message: item.message,
            messageKey: item.message_key,
            ...(item.params ? { params: item.params } : {}),
            ...(item.details ? { details: item.details } : {}),
          })),
          { status: error.status },
        );
      }
    },

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id, true);
      if (row.status !== 'draft' && row.status !== 'archived') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'status',
          details: { from: row.status },
        });
      }
      const out = await present(environment.id, row);
      await db
        .delete(schema.searchMerchandisingRule)
        .where(eq(schema.searchMerchandisingRule.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'search_merchandising_rule.delete',
        action: 'delete',
        resource: { type: 'search_merchandising_rule', id: row.id, display: row.name },
        before: row,
        after: null,
      });
      await emit(context, 'search.merchandising_rule.deleted', row.id, out);
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof searchMerchandisingRuleDelete>,
  };
}
