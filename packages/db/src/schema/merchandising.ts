import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { product, productVariant } from './products.js';
import { newId } from '../id.js';
import { environment } from './tenancy.js';

// F11 §5, the part F11.1–F11.2 and the F11.7 read path need (MVP part): relations, placements
// and their translations, and the merchandising settings; relation rules and their job runs
// (F11.4); co-purchase stats and the order basket store of mining (F11.6, at the end). Embeddings
// (F11.10), recommendation events and daily stats (F11.9) and post-purchase offers (F11.17) arrive
// with their slices.

export const RELATION_TYPES = [
  'complementary',
  'accessory',
  'add_on',
  'spare_part',
  'cross_sell',
  'upsell',
  'alternative',
  'replacement',
  'frequently_bought_together',
] as const;
export type RelationType = (typeof RELATION_TYPES)[number];
export const RELATION_ORIGINS = ['manual', 'rule', 'algorithm', 'ai'] as const;
export type RelationOrigin = (typeof RELATION_ORIGINS)[number];
export const RELATION_ORIGIN_DETAILS = [
  'manual',
  'import',
  'api',
  'rule',
  'copurchase',
  'coview',
  'embedding_similarity',
  'llm',
  'inverse',
] as const;
export type RelationOriginDetail = (typeof RELATION_ORIGIN_DETAILS)[number];
export const RELATION_STATUSES = ['active', 'suggested', 'rejected'] as const;
export type RelationStatus = (typeof RELATION_STATUSES)[number];
export const RELATION_REASON_CODES = [
  'completes_the_look',
  'color_match',
  'same_collection',
  'same_brand',
  'size_compatible',
  'compatible_with',
  'frequently_bought_together',
  'customers_also_viewed',
  'upgrade',
  'premium_version',
  'newer_model',
  'refill',
  'protection',
  'service',
  'similar_style',
  'merchant_pick',
  'ai_suggested',
] as const;
export type RelationReasonCode = (typeof RELATION_REASON_CODES)[number];
export const REJECTION_REASON_CODES = [
  'not_complementary',
  'wrong_style',
  'wrong_size_or_fit',
  'out_of_range_price',
  'substitute_not_complement',
  'low_quality',
  'other',
] as const;
export const PLACEMENT_SURFACES = [
  'pdp',
  'cart',
  'checkout',
  'post_purchase',
  'email',
  'category',
  'search',
  'home',
  'account',
  'custom',
] as const;
export type PlacementSurface = (typeof PLACEMENT_SURFACES)[number];
export const PLACEMENT_CONTEXT_TYPES = ['product', 'cart', 'order', 'customer', 'none'] as const;
export type PlacementContextType = (typeof PLACEMENT_CONTEXT_TYPES)[number];

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));
const NIL = sql.raw(`'00000000-0000-0000-0000-000000000000'::uuid`);

/** F11 §5.1 `product_relation` (rel). */
export const productRelation = pgTable(
  'product_relation',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    source_product_id: uuid('source_product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    source_variant_id: uuid('source_variant_id').references(() => productVariant.id, {
      onDelete: 'cascade',
    }),
    target_product_id: uuid('target_product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    target_variant_id: uuid('target_variant_id').references(() => productVariant.id, {
      onDelete: 'cascade',
    }),
    relation_type: text('relation_type').$type<RelationType>().notNull(),
    origin: text('origin').$type<RelationOrigin>().notNull(),
    origin_detail: text('origin_detail').$type<RelationOriginDetail>().notNull(),
    origin_scores: jsonb('origin_scores').$type<Record<string, number>>().notNull().default({}),
    status: text('status').$type<RelationStatus>().notNull(),
    score: numeric('score', { precision: 7, scale: 6 }).notNull().default('0'),
    confidence: numeric('confidence', { precision: 5, scale: 4 }),
    sort_order: integer('sort_order'),
    is_pinned: boolean('is_pinned').notNull().default(false),
    reason_code: text('reason_code').$type<RelationReasonCode>(),
    reason_params: jsonb('reason_params').$type<Record<string, unknown>>().notNull().default({}),
    reason_text: text('reason_text'),
    rule_id: uuid('rule_id').references((): AnyPgColumn => relationRule.id, {
      onDelete: 'set null',
    }),
    job_run_id: uuid('job_run_id').references((): AnyPgColumn => relationRuleRun.id, {
      onDelete: 'set null',
    }),
    inverse_relation_id: uuid('inverse_relation_id').references(
      (): AnyPgColumn => productRelation.id,
      { onDelete: 'set null' },
    ),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    valid_from: timestamptz('valid_from'),
    valid_until: timestamptz('valid_until'),
    suggested_quantity: integer('suggested_quantity'),
    reviewed_by_type: text('reviewed_by_type').$type<ActorType>(),
    reviewed_by_id: uuid('reviewed_by_id'),
    reviewed_at: timestamptz('reviewed_at'),
    review_note: text('review_note'),
    rejection_reason_code: text('rejection_reason_code'),
    source_fingerprint: text('source_fingerprint'),
    impressions_30d: integer('impressions_30d').notNull().default(0),
    clicks_30d: integer('clicks_30d').notNull().default(0),
    add_to_carts_30d: integer('add_to_carts_30d').notNull().default(0),
    purchases_30d: integer('purchases_30d').notNull().default(0),
    performance_factor: numeric('performance_factor', { precision: 6, scale: 4 })
      .notNull()
      .default('1'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('product_relation_edge_unique').on(
      t.environment_id,
      t.source_product_id,
      sql`coalesce(${t.source_variant_id}, ${NIL})`,
      t.target_product_id,
      sql`coalesce(${t.target_variant_id}, ${NIL})`,
      t.relation_type,
    ),
    index('product_relation_read_idx').on(
      t.environment_id,
      t.source_product_id,
      t.relation_type,
      t.status,
      sql`${t.is_pinned} DESC`,
      t.sort_order,
      sql`${t.score} DESC`,
    ),
    index('product_relation_target_idx').on(t.environment_id, t.target_product_id),
    index('product_relation_inbox_idx')
      .on(t.environment_id, t.status, sql`${t.created_at} DESC`)
      .where(sql`status = 'suggested'`),
    index('product_relation_rule_idx').on(t.environment_id, t.rule_id),
    index('product_relation_origin_idx').on(t.environment_id, t.origin_detail, t.status),
    check('product_relation_type', sql`${t.relation_type} in (${inList(RELATION_TYPES)})`),
    check('product_relation_origin', sql`${t.origin} in (${inList(RELATION_ORIGINS)})`),
    check(
      'product_relation_origin_detail',
      sql`${t.origin_detail} in (${inList(RELATION_ORIGIN_DETAILS)})`,
    ),
    check('product_relation_status', sql`${t.status} in (${inList(RELATION_STATUSES)})`),
    check(
      'product_relation_reason_code',
      sql`${t.reason_code} is null or ${t.reason_code} in (${inList(RELATION_REASON_CODES)})`,
    ),
    check(
      'product_relation_rejection_reason',
      sql`${t.rejection_reason_code} is null or ${t.rejection_reason_code} in (${inList(REJECTION_REASON_CODES)})`,
    ),
    check('product_relation_score', sql`${t.score} between 0 and 1`),
    check(
      'product_relation_confidence',
      sql`${t.confidence} is null or ${t.confidence} between 0 and 1`,
    ),
    check('product_relation_sort', sql`${t.sort_order} is null or ${t.sort_order} >= 0`),
    check(
      'product_relation_quantity',
      sql`${t.suggested_quantity} is null or ${t.suggested_quantity} between 1 and 20`,
    ),
    check(
      'product_relation_validity',
      sql`${t.valid_from} is null or ${t.valid_until} is null or ${t.valid_until} > ${t.valid_from}`,
    ),
    check(
      'product_relation_self',
      sql`${t.source_product_id} <> ${t.target_product_id} or ${t.relation_type} = 'upsell'`,
    ),
    check('product_relation_reason_text', sql`char_length(${t.reason_text}) <= 500`),
    check('product_relation_review_note', sql`char_length(${t.review_note}) <= 500`),
    check('product_relation_performance', sql`${t.performance_factor} between 0.5 and 1.5`),
  ],
);

export const RELATION_RULE_TEMPLATES = [
  'category_map',
  'attribute_match',
  'compatibility_table',
  'same_collection_look',
  'product_upgrade',
  'variant_upgrade',
  'add_on_by_price_band',
  'custom',
] as const;
export type RelationRuleTemplate = (typeof RELATION_RULE_TEMPLATES)[number];
export const RELATION_RULE_STATUSES = ['draft', 'active', 'paused'] as const;
export type RelationRuleStatus = (typeof RELATION_RULE_STATUSES)[number];
export const TARGET_VARIANT_STRATEGIES = [
  'product_only',
  'matching_attributes',
  'cheapest_available',
  'default_variant',
] as const;
export type TargetVariantStrategy = (typeof TARGET_VARIANT_STRATEGIES)[number];
export const MERCHANDISING_JOB_TYPES = [
  'rule_materialization',
  'copurchase_mining',
  'coview_mining',
  'embedding_refresh',
  'ai_complement_suggestion',
  'ai_category_map',
  'score_refresh',
  'relation_pruning',
  'bundle_price_sync',
] as const;
export type MerchandisingJobType = (typeof MERCHANDISING_JOB_TYPES)[number];
export const MERCHANDISING_JOB_TRIGGERS = [
  'manual',
  'schedule',
  'rule_change',
  'product_change',
  'settings_change',
  'api',
] as const;
export type MerchandisingJobTrigger = (typeof MERCHANDISING_JOB_TRIGGERS)[number];
export const MERCHANDISING_JOB_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;
export type MerchandisingJobStatus = (typeof MERCHANDISING_JOB_STATUSES)[number];

/** F11 §5.2 `relation_rule` (rlr): a rule that materializes relation edges. */
export const relationRule = pgTable(
  'relation_rule',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    template_key: text('template_key').$type<RelationRuleTemplate>().notNull().default('custom'),
    status: text('status').$type<RelationRuleStatus>().notNull().default('draft'),
    priority: integer('priority').notNull().default(0),
    relation_type: text('relation_type').$type<RelationType>().notNull(),
    source_selector: jsonb('source_selector').$type<Record<string, unknown>>().notNull(),
    target_selector: jsonb('target_selector').$type<Record<string, unknown>>().notNull(),
    match_conditions: jsonb('match_conditions')
      .$type<Record<string, unknown>[]>()
      .notNull()
      .default([]),
    match_mode: text('match_mode')
      .$type<'all_required' | 'weighted'>()
      .notNull()
      .default('all_required'),
    min_match_score: numeric('min_match_score', { precision: 5, scale: 4 }).notNull().default('0'),
    ranking: jsonb('ranking')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({ order_by: [{ key: 'match_score', dir: 'desc' }] }),
    max_targets_per_source: smallint('max_targets_per_source').notNull().default(12),
    max_targets_per_category: smallint('max_targets_per_category'),
    target_variant_strategy: text('target_variant_strategy')
      .$type<TargetVariantStrategy>()
      .notNull()
      .default('product_only'),
    variant_match_attributes: text('variant_match_attributes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    apply_per_source_variant: boolean('apply_per_source_variant').notNull().default(false),
    bidirectional: boolean('bidirectional').notNull().default(false),
    output_status: text('output_status')
      .$type<'active' | 'suggested'>()
      .notNull()
      .default('active'),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    reason_code: text('reason_code').$type<RelationReasonCode>(),
    last_run_id: uuid('last_run_id').references((): AnyPgColumn => relationRuleRun.id, {
      onDelete: 'set null',
    }),
    last_materialized_at: timestamptz('last_materialized_at'),
    edge_count: integer('edge_count').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    index('relation_rule_status_idx').on(t.environment_id, t.status, sql`${t.priority} DESC`),
    index('relation_rule_type_idx').on(t.environment_id, t.relation_type),
    check('relation_rule_name', sql`char_length(${t.name}) between 1 and 200`),
    check('relation_rule_description', sql`char_length(${t.description}) <= 2000`),
    check('relation_rule_template', sql`${t.template_key} in (${inList(RELATION_RULE_TEMPLATES)})`),
    check('relation_rule_status', sql`${t.status} in (${inList(RELATION_RULE_STATUSES)})`),
    check('relation_rule_priority', sql`${t.priority} between 0 and 1000`),
    check(
      'relation_rule_type',
      sql`${t.relation_type} in (${inList(RELATION_TYPES)}) and ${t.relation_type} <> 'frequently_bought_together'`,
    ),
    check('relation_rule_match_mode', sql`${t.match_mode} in ('all_required', 'weighted')`),
    check('relation_rule_min_score', sql`${t.min_match_score} between 0 and 1`),
    check('relation_rule_max_targets', sql`${t.max_targets_per_source} between 1 and 50`),
    check(
      'relation_rule_max_per_category',
      sql`${t.max_targets_per_category} is null or ${t.max_targets_per_category} between 1 and 50`,
    ),
    check(
      'relation_rule_variant_strategy',
      sql`${t.target_variant_strategy} in (${inList(TARGET_VARIANT_STRATEGIES)})`,
    ),
    check(
      'relation_rule_variant_attributes',
      sql`coalesce(array_length(${t.variant_match_attributes}, 1), 0) <= 5`,
    ),
    check('relation_rule_output_status', sql`${t.output_status} in ('active', 'suggested')`),
    check(
      'relation_rule_reason_code',
      sql`${t.reason_code} is null or ${t.reason_code} in (${inList(RELATION_REASON_CODES)})`,
    ),
    check('relation_rule_edge_count', sql`${t.edge_count} >= 0`),
  ],
);

/**
 * F11 §5.3 `relation_rule_run`: the log of rule materialization, generalized to every F11 job
 * (`rule_id` null for jobs that are not a rule's). Queued rows are the job queue.
 */
export const relationRuleRun = pgTable(
  'relation_rule_run',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    job_type: text('job_type').$type<MerchandisingJobType>().notNull(),
    rule_id: uuid('rule_id').references((): AnyPgColumn => relationRule.id, {
      onDelete: 'cascade',
    }),
    trigger: text('trigger').$type<MerchandisingJobTrigger>().notNull(),
    scope: jsonb('scope').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').$type<MerchandisingJobStatus>().notNull().default('queued'),
    progress: numeric('progress', { precision: 5, scale: 2 }).notNull().default('0'),
    stats: jsonb('stats').$type<Record<string, number>>().notNull().default({}),
    cost: jsonb('cost').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    started_at: timestamptz('started_at'),
    completed_at: timestamptz('completed_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('relation_rule_run_type_idx').on(t.environment_id, t.job_type, sql`${t.created_at} DESC`),
    index('relation_rule_run_rule_idx').on(t.environment_id, t.rule_id, sql`${t.created_at} DESC`),
    index('relation_rule_run_queue_idx')
      .on(t.environment_id, t.created_at)
      .where(sql`status in ('queued', 'running')`),
    // F11.6: one queued or running mining run per job type (`copurchase.run` answers CONFLICT).
    uniqueIndex('relation_rule_run_active_mining')
      .on(t.environment_id, t.job_type)
      .where(
        sql`status in ('queued', 'running') and job_type in ('copurchase_mining', 'coview_mining')`,
      ),
    check('relation_rule_run_job_type', sql`${t.job_type} in (${inList(MERCHANDISING_JOB_TYPES)})`),
    check(
      'relation_rule_run_trigger',
      sql`${t.trigger} in (${inList(MERCHANDISING_JOB_TRIGGERS)})`,
    ),
    check('relation_rule_run_status', sql`${t.status} in (${inList(MERCHANDISING_JOB_STATUSES)})`),
    check('relation_rule_run_progress', sql`${t.progress} between 0 and 100`),
  ],
);

/** F11 §5.10 `recommendation_placement` (rpl). */
export const recommendationPlacement = pgTable(
  'recommendation_placement',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    title: text('title'),
    subtitle: text('subtitle'),
    surface: text('surface').$type<PlacementSurface>().notNull(),
    context_type: text('context_type').$type<PlacementContextType>().notNull(),
    status: text('status').$type<'active' | 'paused'>().notNull().default('active'),
    relation_types: text('relation_types').array().$type<RelationType[]>().notNull(),
    strategy: jsonb('strategy').$type<Record<string, unknown>>().notNull(),
    filters: jsonb('filters').$type<Record<string, unknown>>().notNull(),
    diversity: jsonb('diversity')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({ max_per_category: 2, max_per_brand: 3 }),
    min_items: smallint('min_items').notNull().default(1),
    max_items: smallint('max_items').notNull().default(8),
    include_bundle_offers: boolean('include_bundle_offers').notNull().default(true),
    include_reason_labels: boolean('include_reason_labels').notNull().default(true),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    experiment: jsonb('experiment').$type<Record<string, unknown>>(),
    cache_ttl_seconds: integer('cache_ttl_seconds').notNull().default(300),
    attribution_click_days: smallint('attribution_click_days'),
    attribution_view_hours: smallint('attribution_view_hours'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('recommendation_placement_key_unique').on(t.environment_id, t.key),
    index('recommendation_placement_surface_idx').on(t.environment_id, t.surface, t.status),
    check('recommendation_placement_key', sql`${t.key} ~ '^[a-z0-9_]{2,64}$'`),
    check('recommendation_placement_name', sql`char_length(${t.name}) between 1 and 120`),
    check('recommendation_placement_title', sql`char_length(${t.title}) <= 80`),
    check('recommendation_placement_subtitle', sql`char_length(${t.subtitle}) <= 160`),
    check('recommendation_placement_surface', sql`${t.surface} in (${inList(PLACEMENT_SURFACES)})`),
    check(
      'recommendation_placement_context',
      sql`${t.context_type} in (${inList(PLACEMENT_CONTEXT_TYPES)})`,
    ),
    check('recommendation_placement_status', sql`${t.status} in ('active', 'paused')`),
    check('recommendation_placement_min', sql`${t.min_items} between 0 and 50`),
    check('recommendation_placement_max', sql`${t.max_items} between 1 and 50`),
    check('recommendation_placement_ttl', sql`${t.cache_ttl_seconds} between 0 and 86400`),
    check(
      'recommendation_placement_click_days',
      sql`${t.attribution_click_days} is null or ${t.attribution_click_days} between 1 and 30`,
    ),
    check(
      'recommendation_placement_view_hours',
      sql`${t.attribution_view_hours} is null or ${t.attribution_view_hours} between 0 and 168`,
    ),
  ],
);

/** F11 §5.11 `recommendation_placement_translation` (01 §12). */
export const recommendationPlacementTranslation = pgTable(
  'recommendation_placement_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    recommendation_placement_id: uuid('recommendation_placement_id').notNull(),
    locale: text('locale').notNull(),
    title: text('title'),
    subtitle: text('subtitle'),
    translated_by: text('translated_by').$type<'human' | 'machine'>().notNull().default('human'),
    status: text('status').$type<'draft' | 'published'>().notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    // Named: the generated names pass 63 characters and collide once Postgres truncates them.
    primaryKey({
      name: 'recommendation_placement_translation_pk',
      columns: [t.recommendation_placement_id, t.locale],
    }),
    foreignKey({
      name: 'recommendation_placement_translation_placement_fk',
      columns: [t.recommendation_placement_id],
      foreignColumns: [recommendationPlacement.id],
    }).onDelete('cascade'),
    check('recommendation_placement_translation_title', sql`char_length(${t.title}) <= 80`),
    check('recommendation_placement_translation_subtitle', sql`char_length(${t.subtitle}) <= 160`),
  ],
);

/** F11 §5.14 `merchandising_settings` (1:1 environment). Missing row = the defaults. */
export const merchandisingSettings = pgTable(
  'merchandising_settings',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    relation_types: jsonb('relation_types').$type<Record<string, unknown>>().notNull().default({}),
    reason_labels: jsonb('reason_labels')
      .$type<Record<string, Record<string, string>>>()
      .notNull()
      .default({}),
    origin_weights: jsonb('origin_weights').$type<Record<string, number>>().notNull().default({}),
    copurchase: jsonb('copurchase').$type<Record<string, unknown>>().notNull().default({}),
    coview: jsonb('coview').$type<Record<string, unknown>>().notNull().default({}),
    ai: jsonb('ai').$type<Record<string, unknown>>().notNull().default({}),
    feedback: jsonb('feedback').$type<Record<string, unknown>>().notNull().default({}),
    attribution: jsonb('attribution').$type<Record<string, unknown>>().notNull().default({}),
    post_purchase: jsonb('post_purchase').$type<Record<string, unknown>>().notNull().default({}),
    cart_nudges: jsonb('cart_nudges').$type<Record<string, unknown>>().notNull().default({}),
    request_log_sample_rate: numeric('request_log_sample_rate', { precision: 4, scale: 3 })
      .notNull()
      .default('0.1'),
    default_cache_ttl_seconds: integer('default_cache_ttl_seconds').notNull().default(300),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id] }),
    check('merchandising_settings_sample_rate', sql`${t.request_log_sample_rate} between 0 and 1`),
  ],
);

export type ProductRelationRow = typeof productRelation.$inferSelect;
export type RelationRuleRow = typeof relationRule.$inferSelect;
export type RelationRuleRunRow = typeof relationRuleRun.$inferSelect;
export type RecommendationPlacementRow = typeof recommendationPlacement.$inferSelect;
export type MerchandisingSettingsRow = typeof merchandisingSettings.$inferSelect;

// F11 §5.6–5.8 bundles (F11.13). Choice group translations (§5.9) come with F11.14.

export const BUNDLE_KINDS = ['fixed', 'mix_and_match'] as const;
export type BundleKind = (typeof BUNDLE_KINDS)[number];
export const BUNDLE_PRICE_STRATEGIES = [
  'fixed_price',
  'sum_of_components',
  'sum_minus_percent',
  'sum_minus_amount',
] as const;
export type BundlePriceStrategy = (typeof BUNDLE_PRICE_STRATEGIES)[number];
export const BUNDLE_PRICE_ROUNDINGS = ['none', 'to_99', 'to_95', 'to_whole'] as const;
export type BundlePriceRounding = (typeof BUNDLE_PRICE_ROUNDINGS)[number];
export const BUNDLE_ALLOCATION_METHODS = ['list_price', 'cost', 'manual_weight'] as const;
export type BundleAllocationMethod = (typeof BUNDLE_ALLOCATION_METHODS)[number];
export const BUNDLE_RETURN_POLICIES = ['per_component', 'whole_bundle_only'] as const;
export type BundleReturnPolicy = (typeof BUNDLE_RETURN_POLICIES)[number];
export const BUNDLE_OPTION_SOURCES = ['variants', 'product_variants', 'selector'] as const;
export type BundleOptionSource = (typeof BUNDLE_OPTION_SOURCES)[number];

export const bundleDefinition = pgTable(
  'bundle_definition',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    bundle_kind: text('bundle_kind').$type<BundleKind>().notNull().default('fixed'),
    price_strategy: text('price_strategy')
      .$type<BundlePriceStrategy>()
      .notNull()
      .default('fixed_price'),
    discount_percent: numeric('discount_percent', { precision: 7, scale: 4 }),
    discount_amounts: jsonb('discount_amounts')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    price_rounding: text('price_rounding').$type<BundlePriceRounding>().notNull().default('none'),
    allocation_method: text('allocation_method')
      .$type<BundleAllocationMethod>()
      .notNull()
      .default('list_price'),
    return_policy: text('return_policy')
      .$type<BundleReturnPolicy>()
      .notNull()
      .default('per_component'),
    ship_together: boolean('ship_together').notNull().default(true),
    show_components_on_documents: boolean('show_components_on_documents').notNull().default(true),
    discountable: boolean('discountable').notNull().default(true),
    components_count_cache: smallint('components_count_cache').notNull().default(0),
    min_margin_percent: numeric('min_margin_percent', { precision: 7, scale: 4 }),
    price_managed: boolean('price_managed').notNull().default(false),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('bundle_definition_product_unique').on(t.environment_id, t.product_id),
    check(
      'bundle_definition_discount_percent',
      sql`${t.discount_percent} is null or (${t.discount_percent} > 0 and ${t.discount_percent} < 100)`,
    ),
  ],
);

export const bundleChoiceGroup = pgTable(
  'bundle_choice_group',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    bundle_product_id: uuid('bundle_product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    option_source: text('option_source').$type<BundleOptionSource>().notNull().default('variants'),
    option_variant_ids: uuid('option_variant_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    option_product_id: uuid('option_product_id').references(() => product.id),
    option_selector: jsonb('option_selector').$type<Record<string, unknown>>(),
    min_choices: smallint('min_choices').notNull().default(1),
    max_choices: smallint('max_choices').notNull().default(1),
    allow_duplicates: boolean('allow_duplicates').notNull().default(true),
    option_surcharges: jsonb('option_surcharges')
      .$type<Record<string, Record<string, string>>>()
      .notNull()
      .default({}),
    sort_order: integer('sort_order').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    index('bundle_choice_group_product').on(t.environment_id, t.bundle_product_id, t.sort_order),
    check(
      'bundle_choice_group_choices',
      sql`${t.min_choices} between 1 and 20 and ${t.max_choices} between ${t.min_choices} and 20`,
    ),
    check('bundle_choice_group_name', sql`char_length(${t.name}) between 1 and 120`),
  ],
);

/** F11 §5.9 `bundle_choice_group_translation`. */
export const bundleChoiceGroupTranslation = pgTable(
  'bundle_choice_group_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    bundle_choice_group_id: uuid('bundle_choice_group_id').notNull(),
    locale: text('locale').notNull(),
    name: text('name'),
    description: text('description'),
    translated_by: text('translated_by').$type<'human' | 'machine'>().notNull().default('human'),
    status: text('status').$type<'draft' | 'published'>().notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    // Named: the generated names pass 63 characters.
    primaryKey({
      name: 'bundle_choice_group_translation_pk',
      columns: [t.bundle_choice_group_id, t.locale],
    }),
    foreignKey({
      name: 'bundle_choice_group_translation_group_fk',
      columns: [t.bundle_choice_group_id],
      foreignColumns: [bundleChoiceGroup.id],
    }).onDelete('cascade'),
    check('bundle_choice_group_translation_name', sql`char_length(${t.name}) <= 120`),
    check('bundle_choice_group_translation_description', sql`char_length(${t.description}) <= 500`),
  ],
);

export const bundleComponent = pgTable(
  'bundle_component',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    bundle_variant_id: uuid('bundle_variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    component_variant_id: uuid('component_variant_id').references(() => productVariant.id, {
      onDelete: 'restrict',
    }),
    choice_group_id: uuid('choice_group_id').references(() => bundleChoiceGroup.id, {
      onDelete: 'cascade',
    }),
    quantity: integer('quantity').notNull().default(1),
    is_optional: boolean('is_optional').notNull().default(false),
    default_selected: boolean('default_selected').notNull().default(true),
    optional_price_deltas: jsonb('optional_price_deltas')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    allocation_weight: numeric('allocation_weight', { precision: 12, scale: 4 }),
    sort_order: integer('sort_order').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'bundle_component_one_target',
      sql`(${t.component_variant_id} is null) <> (${t.choice_group_id} is null)`,
    ),
    check('bundle_component_quantity', sql`${t.quantity} between 1 and 100`),
    check(
      'bundle_component_weight',
      sql`${t.allocation_weight} is null or ${t.allocation_weight} > 0`,
    ),
    uniqueIndex('bundle_component_variant_unique')
      .on(t.environment_id, t.bundle_variant_id, t.component_variant_id)
      .where(sql`${t.component_variant_id} is not null`),
    uniqueIndex('bundle_component_group_unique')
      .on(t.environment_id, t.bundle_variant_id, t.choice_group_id)
      .where(sql`${t.choice_group_id} is not null`),
    index('bundle_component_reverse').on(t.environment_id, t.component_variant_id),
  ],
);

export type BundleDefinitionRow = typeof bundleDefinition.$inferSelect;
export type BundleChoiceGroupRow = typeof bundleChoiceGroup.$inferSelect;
export type BundleChoiceGroupTranslationRow = typeof bundleChoiceGroupTranslation.$inferSelect;
export type BundleComponentRow = typeof bundleComponent.$inferSelect;

// F11 §5.4 pair statistics and the order basket working store of co-purchase mining (F11.6,
// §8.4.1). Mining runs are `relation_rule_run` rows of job type `copurchase_mining`.

export const COPURCHASE_SIGNALS = ['co_purchase', 'co_view', 'co_cart', 'view_then_buy'] as const;
export type CopurchaseSignal = (typeof COPURCHASE_SIGNALS)[number];
export const COPURCHASE_LEVELS = ['product', 'category'] as const;
export type CopurchaseLevel = (typeof COPURCHASE_LEVELS)[number];
export const COPURCHASE_CLASSIFICATIONS = [
  'complement',
  'substitute',
  'ambiguous',
  'noise',
] as const;
export type CopurchaseClassification = (typeof COPURCHASE_CLASSIFICATIONS)[number];

/** F11 §5.4 `copurchase_stat`: pair statistics per signal, level and window; replaced on each run. */
export const copurchaseStat = pgTable(
  'copurchase_stat',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    signal: text('signal').$type<CopurchaseSignal>().notNull(),
    level: text('level').$type<CopurchaseLevel>().notNull().default('product'),
    antecedent_id: uuid('antecedent_id').notNull(),
    consequent_id: uuid('consequent_id').notNull(),
    window_days: smallint('window_days').notNull(),
    channel_id: uuid('channel_id'),
    pair_count: numeric('pair_count', { precision: 14, scale: 4 }).notNull(),
    pair_count_raw: integer('pair_count_raw').notNull(),
    antecedent_count: numeric('antecedent_count', { precision: 14, scale: 4 }).notNull(),
    consequent_count: numeric('consequent_count', { precision: 14, scale: 4 }).notNull(),
    total_count: numeric('total_count', { precision: 16, scale: 4 }).notNull(),
    support: numeric('support', { precision: 10, scale: 8 }).notNull(),
    confidence: numeric('confidence', { precision: 7, scale: 6 }).notNull(),
    lift: numeric('lift', { precision: 12, scale: 4 }).notNull(),
    score: numeric('score', { precision: 7, scale: 6 }).notNull(),
    seasonal_factor: numeric('seasonal_factor', { precision: 6, scale: 4 }),
    substitution_index: numeric('substitution_index', { precision: 10, scale: 4 }),
    classification: text('classification').$type<CopurchaseClassification>(),
    computed_at: timestamptz('computed_at').notNull(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('copurchase_stat_pair_unique').on(
      t.environment_id,
      t.signal,
      t.level,
      t.antecedent_id,
      t.consequent_id,
      t.window_days,
      sql`coalesce(${t.channel_id}, ${NIL})`,
    ),
    index('copurchase_stat_top_idx').on(
      t.environment_id,
      t.signal,
      t.level,
      t.antecedent_id,
      sql`${t.score} DESC`,
    ),
    check('copurchase_stat_signal', sql`${t.signal} in (${inList(COPURCHASE_SIGNALS)})`),
    check('copurchase_stat_level', sql`${t.level} in (${inList(COPURCHASE_LEVELS)})`),
    check(
      'copurchase_stat_classification',
      sql`${t.classification} is null or ${t.classification} in (${inList(COPURCHASE_CLASSIFICATIONS)})`,
    ),
    check('copurchase_stat_score', sql`${t.score} between 0 and 1`),
    check(
      'copurchase_stat_seasonal',
      sql`${t.seasonal_factor} is null or ${t.seasonal_factor} between 0.5 and 2`,
    ),
  ],
);

/** One order line as F18 order events show it, what §8.4.1 basket building needs. */
export type CopurchaseOrderLine = {
  line_id: string;
  product_id: string | null;
  quantity: number;
  cancelled: number;
  returned: number;
  refunded: number;
  excluded: boolean;
};
/** Quantities removed by one F18 delta event (`order.lines_cancelled`, `order.refunded`, `order.return.completed`). */
export type CopurchaseOrderCorrection = {
  kind: 'cancelled' | 'refunded' | 'returned';
  lines: Record<string, number>;
};

/**
 * F11 §8.4 working store (not a registry entity): the order facts of co-purchase mining, written
 * by the worker's merchandising consumer from F18 order events, never read from F18 tables.
 * `lines` is the latest order snapshot (by `order_version`); `corrections` the delta events by
 * event id, so a redelivered event changes nothing. `customer_key` is a hash, never the email.
 */
export const copurchaseOrder = pgTable(
  'copurchase_order',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id').notNull(),
    channel_id: uuid('channel_id'),
    customer_key: text('customer_key'),
    placed_at: timestamptz('placed_at').notNull(),
    is_void: boolean('is_void').notNull().default(false),
    lines: jsonb('lines').$type<CopurchaseOrderLine[]>().notNull().default([]),
    corrections: jsonb('corrections')
      .$type<Record<string, CopurchaseOrderCorrection>>()
      .notNull()
      .default({}),
    order_version: integer('order_version').notNull().default(0),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ name: 'copurchase_order_pk', columns: [t.environment_id, t.order_id] }),
    index('copurchase_order_placed_idx').on(t.environment_id, t.placed_at),
  ],
);

/**
 * F11 §8.8.2 the median days between two purchases of a product by one customer, for `buy_again`:
 * recomputed by every co-purchase mining run from `copurchase_order`.
 */
export const productRepurchase = pgTable(
  'product_repurchase',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id').notNull(),
    median_days: integer('median_days').notNull(),
    /** Intervals the median is taken from. */
    intervals: integer('intervals').notNull(),
    computed_at: timestamptz('computed_at').notNull(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ name: 'product_repurchase_pk', columns: [t.environment_id, t.product_id] }),
    check('product_repurchase_values', sql`${t.median_days} >= 1 and ${t.intervals} >= 1`),
  ],
);

export type CopurchaseStatRow = typeof copurchaseStat.$inferSelect;
export type CopurchaseOrderRow = typeof copurchaseOrder.$inferSelect;
