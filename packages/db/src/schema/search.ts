import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { category } from './categories.js';
import { channel } from './channels.js';
import { brand, collection } from './collections.js';
import { integrationConnection } from './integrations.js';
import { environment } from './tenancy.js';

// F22 §5.1.0–5.1.4 search configuration (slice F22.1): settings per environment with channel
// overrides, synonyms, query redirects and merchandising rules. The JSON sections are validated by
// the operation schemas (S-1..S-11); a NULL section inherits (channel row → default row → built-in
// default).

export const SEARCH_ENGINE_VALUES = ['built_in', 'integration'] as const;
export type SearchEngine = (typeof SEARCH_ENGINE_VALUES)[number];
export const SEARCH_SYNONYM_TYPE_VALUES = ['equivalent', 'one_way'] as const;
export type SearchSynonymType = (typeof SEARCH_SYNONYM_TYPE_VALUES)[number];
export const SEARCH_SYNONYM_SOURCE_VALUES = ['manual', 'import', 'suggestion', 'mcp'] as const;
export type SearchSynonymSource = (typeof SEARCH_SYNONYM_SOURCE_VALUES)[number];
export const SEARCH_REDIRECT_MATCH_VALUES = ['exact', 'phrase'] as const;
export type SearchRedirectMatch = (typeof SEARCH_REDIRECT_MATCH_VALUES)[number];
export const SEARCH_REDIRECT_TARGET_VALUES = [
  'url',
  'product',
  'category',
  'collection',
  'brand',
  'page',
] as const;
export type SearchRedirectTarget = (typeof SEARCH_REDIRECT_TARGET_VALUES)[number];
export const MERCH_RULE_STATUS_VALUES = ['draft', 'active', 'paused', 'archived'] as const;
export type MerchRuleStatus = (typeof MERCH_RULE_STATUS_VALUES)[number];
export const MERCH_RULE_TRIGGER_VALUES = [
  'query',
  'category',
  'collection',
  'brand',
  'all_searches',
  'all_browse',
] as const;
export type MerchRuleTrigger = (typeof MERCH_RULE_TRIGGER_VALUES)[number];
export const MERCH_RULE_QUERY_MATCH_VALUES = ['exact', 'phrase', 'contains_any'] as const;
export type MerchRuleQueryMatch = (typeof MERCH_RULE_QUERY_MATCH_VALUES)[number];

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(','));
type Json = Record<string, unknown>;

export const searchSettings = pgTable(
  'search_settings',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id'),
    engine: text('engine').$type<SearchEngine>(),
    integration_connection_id: uuid('integration_connection_id'),
    searchable_fields: jsonb('searchable_fields').$type<Json[]>(),
    facets: jsonb('facets').$type<Json[]>(),
    sort_options: jsonb('sort_options').$type<Json>(),
    ranking: jsonb('ranking').$type<Json>(),
    typo_tolerance: jsonb('typo_tolerance').$type<Json>(),
    stop_words: jsonb('stop_words').$type<Json>(),
    zero_results: jsonb('zero_results').$type<Json>(),
    suggestions: jsonb('suggestions').$type<Json>(),
    pagination: jsonb('pagination').$type<Json>(),
    query_log: jsonb('query_log').$type<Json>(),
    analyzer_overrides: jsonb('analyzer_overrides').$type<Json>(),
    settings_hash: text('settings_hash').notNull(),
    reindex_required: boolean('reindex_required').notNull().default(false),
  },
  (t) => [
    tenantIsolation('environment'),
    foreignKey({
      name: 'search_settings_channel_fk',
      columns: [t.channel_id],
      foreignColumns: [channel.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'search_settings_integration_fk',
      columns: [t.integration_connection_id],
      foreignColumns: [integrationConnection.id],
    }),
    uniqueIndex('search_settings_scope_unique').on(
      t.environment_id,
      sql`coalesce(${t.channel_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    check(
      'search_settings_engine_scope',
      sql`(${t.channel_id} is null) = (${t.engine} is not null)`,
    ),
    check(
      'search_settings_engine_value',
      sql`${t.engine} is null or ${t.engine} in (${list(SEARCH_ENGINE_VALUES)})`,
    ),
    check(
      'search_settings_integration_required',
      sql`${t.engine} is distinct from 'integration' or ${t.integration_connection_id} is not null`,
    ),
    check(
      'search_settings_query_log_default_row',
      sql`${t.channel_id} is null or ${t.query_log} is null`,
    ),
  ],
);

export const searchSynonym = pgTable(
  'search_synonym',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    locale: text('locale'),
    type: text('type').$type<SearchSynonymType>().notNull(),
    terms: text('terms').array(),
    input_terms: text('input_terms').array(),
    synonyms: text('synonyms').array(),
    is_enabled: boolean('is_enabled').notNull().default(true),
    source: text('source').$type<SearchSynonymSource>().notNull().default('manual'),
    note: text('note'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('search_synonym_locale_idx').on(t.environment_id, t.locale, t.is_enabled),
    index('search_synonym_terms_idx').using('gin', t.terms),
    index('search_synonym_input_terms_idx').using('gin', t.input_terms),
    check('search_synonym_type', sql`${t.type} in (${list(SEARCH_SYNONYM_TYPE_VALUES)})`),
    check('search_synonym_source', sql`${t.source} in (${list(SEARCH_SYNONYM_SOURCE_VALUES)})`),
    check(
      'search_synonym_shape',
      sql`(${t.type} = 'equivalent' and cardinality(${t.terms}) between 2 and 20
            and ${t.input_terms} is null and ${t.synonyms} is null)
       or (${t.type} = 'one_way' and ${t.terms} is null
            and cardinality(${t.input_terms}) between 1 and 10
            and cardinality(${t.synonyms}) between 1 and 20)`,
    ),
    check('search_synonym_note_length', sql`char_length(${t.note}) <= 500`),
  ],
);

export const searchRedirect = pgTable(
  'search_redirect',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    queries: text('queries').array().notNull(),
    match_type: text('match_type').$type<SearchRedirectMatch>().notNull().default('exact'),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    locales: text('locales')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    target_type: text('target_type').$type<SearchRedirectTarget>().notNull(),
    target_id: uuid('target_id'),
    target_url: text('target_url'),
    is_enabled: boolean('is_enabled').notNull().default(true),
    starts_at: timestamptz('starts_at'),
    ends_at: timestamptz('ends_at'),
    hit_count: bigint('hit_count', { mode: 'number' }).notNull().default(0),
    last_hit_at: timestamptz('last_hit_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('search_redirect_queries_idx').using('gin', t.queries),
    index('search_redirect_enabled_idx').on(t.environment_id, t.is_enabled),
    check('search_redirect_name_length', sql`char_length(${t.name}) between 1 and 120`),
    check('search_redirect_queries_count', sql`cardinality(${t.queries}) between 1 and 50`),
    check(
      'search_redirect_match_type',
      sql`${t.match_type} in (${list(SEARCH_REDIRECT_MATCH_VALUES)})`,
    ),
    check(
      'search_redirect_target_type',
      sql`${t.target_type} in (${list(SEARCH_REDIRECT_TARGET_VALUES)})`,
    ),
    check(
      'search_redirect_target',
      sql`(${t.target_type} = 'url' and ${t.target_url} is not null and ${t.target_id} is null)
       or (${t.target_type} <> 'url' and ${t.target_id} is not null and ${t.target_url} is null)`,
    ),
    check('search_redirect_url_length', sql`char_length(${t.target_url}) <= 2048`),
    check(
      'search_redirect_window',
      sql`${t.starts_at} is null or ${t.ends_at} is null or ${t.ends_at} > ${t.starts_at}`,
    ),
  ],
);

export const searchMerchandisingRule = pgTable(
  'search_merchandising_rule',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    status: text('status').$type<MerchRuleStatus>().notNull().default('draft'),
    priority: integer('priority').notNull().default(100),
    trigger_type: text('trigger_type').$type<MerchRuleTrigger>().notNull(),
    query_match: text('query_match').$type<MerchRuleQueryMatch>(),
    queries: text('queries')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    category_id: uuid('category_id'),
    include_subcategories: boolean('include_subcategories').notNull().default(true),
    collection_id: uuid('collection_id'),
    brand_id: uuid('brand_id'),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    locales: text('locales')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    segment_ids: uuid('segment_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    starts_at: timestamptz('starts_at'),
    ends_at: timestamptz('ends_at'),
    actions: jsonb('actions').$type<Json>().notNull(),
    stop_processing: boolean('stop_processing').notNull().default(false),
    last_matched_at: timestamptz('last_matched_at'),
    match_count_30d: integer('match_count_30d').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    foreignKey({
      name: 'search_merch_rule_category_fk',
      columns: [t.category_id],
      foreignColumns: [category.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'search_merch_rule_collection_fk',
      columns: [t.collection_id],
      foreignColumns: [collection.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'search_merch_rule_brand_fk',
      columns: [t.brand_id],
      foreignColumns: [brand.id],
    }).onDelete('cascade'),
    uniqueIndex('search_merch_rule_name_unique')
      .on(t.environment_id, t.name)
      .where(sql`${t.status} <> 'archived'`),
    index('search_merch_rule_priority_idx').on(t.environment_id, t.status, t.priority),
    index('search_merch_rule_queries_idx').using('gin', t.queries),
    index('search_merch_rule_category_idx').on(t.environment_id, t.category_id),
    index('search_merch_rule_window_idx').on(t.environment_id, t.starts_at, t.ends_at),
    check('search_merch_rule_name_length', sql`char_length(${t.name}) between 1 and 120`),
    check('search_merch_rule_description_length', sql`char_length(${t.description}) <= 1000`),
    check('search_merch_rule_status', sql`${t.status} in (${list(MERCH_RULE_STATUS_VALUES)})`),
    check('search_merch_rule_priority_range', sql`${t.priority} between 0 and 10000`),
    check(
      'search_merch_rule_trigger',
      sql`${t.trigger_type} in (${list(MERCH_RULE_TRIGGER_VALUES)})`,
    ),
    check(
      'search_merch_rule_query_match',
      sql`${t.query_match} is null or ${t.query_match} in (${list(MERCH_RULE_QUERY_MATCH_VALUES)})`,
    ),
    check('search_merch_rule_queries_count', sql`cardinality(${t.queries}) <= 100`),
    check(
      'search_merch_rule_trigger_target',
      sql`(${t.trigger_type} <> 'query' or (${t.query_match} is not null and cardinality(${t.queries}) >= 1))
       and (${t.trigger_type} <> 'category' or ${t.category_id} is not null)
       and (${t.trigger_type} <> 'collection' or ${t.collection_id} is not null)
       and (${t.trigger_type} <> 'brand' or ${t.brand_id} is not null)`,
    ),
    check(
      'search_merch_rule_window',
      sql`${t.starts_at} is null or ${t.ends_at} is null or ${t.ends_at} > ${t.starts_at}`,
    ),
  ],
);

export type SearchSettingsRow = typeof searchSettings.$inferSelect;
export type SearchSynonymRow = typeof searchSynonym.$inferSelect;
export type SearchRedirectRow = typeof searchRedirect.$inferSelect;
export type SearchMerchandisingRuleRow = typeof searchMerchandisingRule.$inferSelect;

// F22 §5.1.6 (slice F22.3): one row per physical index version; the alias stays stable while
// versions are built, promoted, retired and deleted (§7.1, §8.9). `index_version` is the spec's
// `version` (the standard `version` column is the row's optimistic lock).

export const SEARCH_INDEX_KIND_VALUES = ['storefront_products', 'admin'] as const;
export type SearchIndexKind = (typeof SEARCH_INDEX_KIND_VALUES)[number];
export const SEARCH_INDEX_STATUS_VALUES = [
  'building',
  'catching_up',
  'validating',
  'live',
  'retired',
  'failed',
  'deleted',
] as const;
export type SearchIndexStatus = (typeof SEARCH_INDEX_STATUS_VALUES)[number];
export const SEARCH_INDEX_REASON_VALUES = [
  'initial',
  'settings_change',
  'schema_change',
  'engine_change',
  'manual',
  'recovery',
  'channel_added',
] as const;
export type SearchIndexReason = (typeof SEARCH_INDEX_REASON_VALUES)[number];

export const searchIndex = pgTable(
  'search_index',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<SearchIndexKind>().notNull(),
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    alias: text('alias').notNull(),
    physical_name: text('physical_name').notNull(),
    index_version: integer('index_version').notNull(),
    engine: text('engine').notNull(),
    integration_connection_id: uuid('integration_connection_id').references(
      () => integrationConnection.id,
    ),
    status: text('status').$type<SearchIndexStatus>().notNull().default('building'),
    reason: text('reason').$type<SearchIndexReason>().notNull(),
    schema_hash: text('schema_hash').notNull(),
    settings_hash: text('settings_hash').notNull(),
    expected_document_count: integer('expected_document_count'),
    document_count: integer('document_count').notNull().default(0),
    progress_pct: numeric('progress_pct', { precision: 5, scale: 2 }).notNull().default('0'),
    /** Keyset position of the bulk load (last product id written). */
    build_cursor: uuid('build_cursor'),
    watermark_at: timestamptz('watermark_at'),
    build_started_at: timestamptz('build_started_at'),
    build_completed_at: timestamptz('build_completed_at'),
    promoted_at: timestamptz('promoted_at'),
    retired_at: timestamptz('retired_at'),
    failed_at: timestamptz('failed_at'),
    error: jsonb('error').$type<{ code: string; message: string; details?: Json }>(),
    triggered_by_type: text('triggered_by_type').$type<ActorType>(),
    triggered_by_id: uuid('triggered_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('search_index_physical_name_unique').on(t.environment_id, t.physical_name),
    uniqueIndex('search_index_version_unique').on(
      t.environment_id,
      t.kind,
      sql`coalesce(${t.channel_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.locale,
      t.index_version,
    ),
    // BR-F22-003: exactly one live version per (environment, kind, channel, locale).
    uniqueIndex('search_index_live_unique')
      .on(
        t.environment_id,
        t.kind,
        sql`coalesce(${t.channel_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        t.locale,
      )
      .where(sql`${t.status} = 'live'`),
    // §7.1: one build in progress per alias.
    uniqueIndex('search_index_building_unique')
      .on(t.environment_id, t.alias)
      .where(sql`${t.status} in ('building', 'catching_up', 'validating')`),
    index('search_index_status_idx').on(t.environment_id, t.status),
    check('search_index_kind', sql`${t.kind} in (${list(SEARCH_INDEX_KIND_VALUES)})`),
    check('search_index_status', sql`${t.status} in (${list(SEARCH_INDEX_STATUS_VALUES)})`),
    check('search_index_reason', sql`${t.reason} in (${list(SEARCH_INDEX_REASON_VALUES)})`),
    check('search_index_version_min', sql`${t.index_version} >= 1`),
    check('search_index_progress', sql`${t.progress_pct} between 0 and 100`),
    check('search_index_channel_scope', sql`(${t.kind} = 'admin') = (${t.channel_id} is null)`),
  ],
);
export type SearchIndexRow = typeof searchIndex.$inferSelect;

// F22 §5.1.7 (slice F22.4): the incremental indexing queue. Rows are deleted when processed; a
// re-enqueue of the same (entity, channel, operation) coalesces into the pending row.

export const SEARCH_TASK_ENTITY_VALUES = [
  'product',
  'variant',
  'category',
  'collection',
  'brand',
  'tag',
  'attribute',
  'channel',
] as const;
export type SearchTaskEntity = (typeof SEARCH_TASK_ENTITY_VALUES)[number];
export const SEARCH_TASK_OPERATION_VALUES = [
  'upsert',
  'delete',
  'partial_price',
  'partial_stock',
  'partial_rating',
  'partial_popularity',
  'fan_out',
] as const;
export type SearchTaskOperation = (typeof SEARCH_TASK_OPERATION_VALUES)[number];

export const searchIndexTask = pgTable(
  'search_index_task',
  {
    id: uuid('id').primaryKey(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    index_kind: text('index_kind')
      .$type<SearchIndexKind>()
      .notNull()
      .default('storefront_products'),
    entity_type: text('entity_type').$type<SearchTaskEntity>().notNull(),
    entity_id: uuid('entity_id').notNull(),
    /** NULL = every channel. */
    channel_id: uuid('channel_id'),
    operation: text('operation').$type<SearchTaskOperation>().notNull(),
    not_before: timestamptz('not_before').notNull().defaultNow(),
    priority: smallint('priority').notNull().default(5),
    enqueued_at: timestamptz('enqueued_at').notNull().defaultNow(),
    source_event_id: uuid('source_event_id'),
    attempts: smallint('attempts').notNull().default(0),
    locked_until: timestamptz('locked_until'),
    last_error: text('last_error'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('search_index_task_coalesce')
      .on(
        t.environment_id,
        t.index_kind,
        t.entity_type,
        t.entity_id,
        sql`coalesce(${t.channel_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        t.operation,
      )
      .where(sql`${t.locked_until} is null`),
    index('search_index_task_due_idx').on(t.not_before, t.priority),
    index('search_index_task_replay_idx').on(t.channel_id, t.enqueued_at),
    check('search_index_task_priority', sql`${t.priority} between 0 and 9`),
    check(
      'search_index_task_entity',
      sql`${t.entity_type} in (${list(SEARCH_TASK_ENTITY_VALUES)})`,
    ),
    check(
      'search_index_task_operation',
      sql`${t.operation} in (${list(SEARCH_TASK_OPERATION_VALUES)})`,
    ),
  ],
);
export type SearchIndexTaskRow = typeof searchIndexTask.$inferSelect;

export const SEARCH_LOG_SOURCE_VALUES = [
  'search',
  'browse',
  'suggest',
  'admin_preview',
  'api',
] as const;
export type SearchLogSource = (typeof SEARCH_LOG_SOURCE_VALUES)[number];
export const SEARCH_LOG_CONTEXT_VALUES = ['none', 'category', 'collection', 'brand'] as const;
export type SearchLogContext = (typeof SEARCH_LOG_CONTEXT_VALUES)[number];
export const SEARCH_LOG_FALLBACK_VALUES = [
  'none',
  'relaxed',
  'corrected',
  'popular',
  'category',
] as const;
export type SearchLogFallback = (typeof SEARCH_LOG_FALLBACK_VALUES)[number];

/**
 * F22 §5.1.5 (F22.10): one row per storefront search or sampled browse answer, written after the
 * response outside its transaction (BR-F22-026). Partitioned monthly by `created_at`: the
 * partitioning clause, the partitions and `create_search_query_log_partition(month)` are in
 * migration 0121, which Drizzle cannot express (the columns and indexes below match it). No
 * standard columns; no foreign keys besides the environment and channel, so the log outlives what
 * it names (erasure nulls the person columns, BR-F22-049).
 */
export const searchQueryLog = pgTable(
  'search_query_log',
  {
    id: uuid('id').notNull(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    local_date: date('local_date', { mode: 'string' }).notNull(),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    source: text('source').$type<SearchLogSource>().notNull(),
    query_raw: text('query_raw'),
    query_normalized: text('query_normalized'),
    context_type: text('context_type').$type<SearchLogContext>().notNull().default('none'),
    context_id: uuid('context_id'),
    filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
    sort: text('sort').notNull(),
    page: integer('page').notNull().default(1),
    per_page: integer('per_page').notNull(),
    result_count: integer('result_count').notNull(),
    is_zero_result: boolean('is_zero_result').notNull(),
    corrected_query: text('corrected_query'),
    fallback_used: text('fallback_used').$type<SearchLogFallback>().notNull().default('none'),
    redirect_id: uuid('redirect_id'),
    applied_rule_ids: uuid('applied_rule_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    engine: text('engine').notNull(),
    index_id: uuid('index_id'),
    latency_ms: integer('latency_ms').notNull(),
    visitor_id: text('visitor_id'),
    customer_id: uuid('customer_id'),
    session_id: text('session_id'),
    ip_truncated: inet('ip_truncated'),
    user_agent_family: text('user_agent_family'),
    is_bot: boolean('is_bot').notNull().default(false),
    click_count: smallint('click_count').notNull().default(0),
    first_click_position: smallint('first_click_position'),
    first_click_at: timestamptz('first_click_at'),
    clicked_product_ids: uuid('clicked_product_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    add_to_cart_count: smallint('add_to_cart_count').notNull().default(0),
    attributed_order_id: uuid('attributed_order_id'),
    attributed_revenue_rc: numeric('attributed_revenue_rc', { precision: 19, scale: 4 }),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.id, t.created_at] }),
    index('search_query_log_created_idx').on(t.environment_id, t.created_at),
    index('search_query_log_daily_idx').on(
      t.environment_id,
      t.local_date,
      t.channel_id,
      t.query_normalized,
    ),
    index('search_query_log_session_idx').on(t.environment_id, t.session_id, t.created_at),
    index('search_query_log_customer_idx')
      .on(t.environment_id, t.customer_id)
      .where(sql`${t.customer_id} is not null`),
    check('search_query_log_source', sql`${t.source} in (${list(SEARCH_LOG_SOURCE_VALUES)})`),
    check(
      'search_query_log_context',
      sql`${t.context_type} in (${list(SEARCH_LOG_CONTEXT_VALUES)})`,
    ),
    check(
      'search_query_log_fallback',
      sql`${t.fallback_used} in (${list(SEARCH_LOG_FALLBACK_VALUES)})`,
    ),
    check(
      'search_query_log_lengths',
      sql`coalesce(length(${t.query_raw}), 0) <= 512 and coalesce(length(${t.query_normalized}), 0) <= 512 and coalesce(length(${t.session_id}), 0) <= 100 and coalesce(length(${t.user_agent_family}), 0) <= 64`,
    ),
  ],
);
export type SearchQueryLogRow = typeof searchQueryLog.$inferSelect;
