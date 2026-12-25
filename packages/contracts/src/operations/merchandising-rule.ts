// F11 §9.1.2 relation rules and merchandising jobs (slice F11.4): rules that materialize relation
// edges from catalogue selectors and pairwise conditions, and the log of their runs.
// Handlers: apps/api/src/merchandising/rule.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { RELATION_REASON_CODE_VALUES, RELATION_TYPE_VALUES } from './merchandising-relation.js';
import { registry } from './registry.js';

export const RELATION_RULE_TEMPLATE_VALUES = [
  'category_map',
  'attribute_match',
  'compatibility_table',
  'same_collection_look',
  'product_upgrade',
  'variant_upgrade',
  'add_on_by_price_band',
  'custom',
] as const;
export const RELATION_RULE_STATUS_VALUES = ['draft', 'active', 'paused'] as const;
export const TARGET_VARIANT_STRATEGY_VALUES = [
  'product_only',
  'matching_attributes',
  'cheapest_available',
  'default_variant',
] as const;
export const MATCH_CONDITION_KINDS = [
  'attribute_equal',
  'attribute_compatible',
  'attribute_contains',
  'numeric_compare',
  'price_ratio',
  'same_brand',
  'different_brand',
  'same_collection',
  'size_compatible',
  'same_attribute_group_value',
  'not_same_leaf_category',
  'same_leaf_category',
  'same_product_type',
  'next_value',
] as const;
export type MatchConditionKind = (typeof MATCH_CONDITION_KINDS)[number];
/** §5.2.2 ranking keys. */
export const RANKING_KEYS = [
  'match_score',
  'bestseller_rank_30d',
  'revenue_30d',
  'rating',
  'price',
  'price_proximity',
  'newest',
  'margin_pct',
  'copurchase_lift',
  'random_seeded',
] as const;
export const MERCHANDISING_JOB_TYPE_VALUES = [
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
export const MERCHANDISING_JOB_TRIGGER_VALUES = [
  'manual',
  'schedule',
  'rule_change',
  'product_change',
  'settings_change',
  'api',
] as const;
export const MERCHANDISING_JOB_STATUS_VALUES = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;
/** BR-F11-15: active rules per environment and edges one rule may own. */
export const MAX_ACTIVE_RELATION_RULES = 200;
export const MAX_RULE_EDGES = 2_000_000;
/** §5.1: edges of an environment; an automated run that would pass it fails. */
export const MAX_ENVIRONMENT_EDGES = 5_000_000;
/** §5.2: pairwise conditions of one rule. */
export const MAX_MATCH_CONDITIONS = 10;

const Ref = z.string().min(1).max(100);
const AttributeKey = z.string().min(1).max(255);
const Selector = z.record(z.string(), z.unknown());
const Common = {
  required: z.boolean().optional(),
  weight: z.number().min(0).max(1).optional(),
};
const ValueMap = z
  .record(z.string().min(1).max(255), z.array(z.string().min(1).max(255)).max(100))
  .refine((map) => Object.keys(map).length <= 200, { error: 'too_many_keys' });

/** §5.2.1 pairwise conditions. */
export const MatchConditionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('attribute_equal'),
    source_attribute: AttributeKey,
    target_attribute: AttributeKey,
    ...Common,
  }),
  z.object({
    kind: z.literal('attribute_compatible'),
    source_attribute: AttributeKey,
    target_attribute: AttributeKey,
    map: ValueMap,
    ...Common,
  }),
  z.object({
    kind: z.literal('attribute_contains'),
    source_attribute: AttributeKey,
    target_attribute: AttributeKey,
    ...Common,
  }),
  z
    .object({
      kind: z.literal('numeric_compare'),
      /** `price`: the source's price in the rule's channel. Otherwise `source_attribute`. */
      source: z.literal('price').optional(),
      source_attribute: AttributeKey.optional(),
      target_attribute: AttributeKey,
      op: z.enum(['eq', 'gt', 'gte', 'lt', 'lte']),
      ...Common,
    })
    .refine((value) => (value.source === undefined) !== (value.source_attribute === undefined), {
      error: 'source_or_source_attribute',
      path: ['source'],
    }),
  z
    .object({
      kind: z.literal('price_ratio'),
      min: z.number().min(0).max(1000),
      max: z.number().min(0).max(1000),
      ...Common,
    })
    .refine((value) => value.max >= value.min, { error: 'range_inverted', path: ['max'] }),
  z.object({ kind: z.literal('same_brand'), ...Common }),
  z.object({ kind: z.literal('different_brand'), ...Common }),
  z.object({
    kind: z.literal('same_collection'),
    collection_ids: z.array(Ref).max(50).optional(),
    ...Common,
  }),
  z.object({
    kind: z.literal('size_compatible'),
    source_attribute: AttributeKey,
    target_attribute: AttributeKey,
    table: ValueMap,
    ...Common,
  }),
  z.object({
    kind: z.literal('same_attribute_group_value'),
    attribute: AttributeKey,
    ...Common,
  }),
  z.object({
    kind: z.literal('not_same_leaf_category'),
    /** BR-F11-14: complement-class rules get this condition unless it is kept with `disabled: true`. */
    disabled: z.boolean().optional(),
    ...Common,
  }),
  z.object({ kind: z.literal('same_leaf_category'), ...Common }),
  z.object({ kind: z.literal('same_product_type'), ...Common }),
  z.object({
    kind: z.literal('next_value'),
    attribute: AttributeKey,
    /** Attribute value slugs from the lowest to the highest. */
    values: z.array(z.string().min(1).max(255)).min(2).max(100),
    ...Common,
  }),
]);
export type MatchCondition = z.infer<typeof MatchConditionSchema>;

export const RelationRuleRankingSchema = z.object({
  order_by: z
    .array(
      z.object({
        key: z.enum(RANKING_KEYS),
        dir: z.enum(['asc', 'desc']).optional(),
        target_ratio: z.number().min(0).max(1000).optional(),
      }),
    )
    .min(1)
    .max(6),
});

/** The writable fields of a rule (§5.2). */
const RuleBody = {
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  template_key: z.enum(RELATION_RULE_TEMPLATE_VALUES).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  relation_type: z.enum(RELATION_TYPE_VALUES),
  source_selector: Selector,
  target_selector: Selector,
  match_conditions: z.array(MatchConditionSchema).max(MAX_MATCH_CONDITIONS).optional(),
  match_mode: z.enum(['all_required', 'weighted']).optional(),
  min_match_score: z.number().min(0).max(1).optional(),
  ranking: RelationRuleRankingSchema.optional(),
  max_targets_per_source: z.number().int().min(1).max(50).optional(),
  max_targets_per_category: z.number().int().min(1).max(50).nullable().optional(),
  target_variant_strategy: z.enum(TARGET_VARIANT_STRATEGY_VALUES).optional(),
  variant_match_attributes: z.array(AttributeKey).max(5).optional(),
  apply_per_source_variant: z.boolean().optional(),
  bidirectional: z.boolean().optional(),
  output_status: z.enum(['active', 'suggested']).optional(),
  channel_ids: z.array(Ref).max(50).optional(),
  reason_code: z.enum(RELATION_REASON_CODE_VALUES).nullable().optional(),
};
export const RelationRuleBodySchema = z.object(RuleBody);
export type RelationRuleBody = z.infer<typeof RelationRuleBodySchema>;

export const MerchandisingJobRunSchema = z.object({
  id: z.string(),
  job_type: z.enum(MERCHANDISING_JOB_TYPE_VALUES),
  rule_id: z.string().nullable(),
  trigger: z.enum(MERCHANDISING_JOB_TRIGGER_VALUES),
  scope: z.object({
    full: z.boolean().optional(),
    product_ids: z.array(z.string()).optional(),
  }),
  status: z.enum(MERCHANDISING_JOB_STATUS_VALUES),
  progress: z.number(),
  /** §5.3: sources, edges_created, edges_updated, edges_removed, suggestions, skipped_rejected, … */
  stats: z.record(z.string(), z.number()),
  cost: z.record(z.string(), z.unknown()),
  error: z.string().nullable(),
  started_at: z.iso.datetime().nullable(),
  completed_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});
export type MerchandisingJobRun = z.infer<typeof MerchandisingJobRunSchema>;

export const RelationRuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  template_key: z.enum(RELATION_RULE_TEMPLATE_VALUES),
  status: z.enum(RELATION_RULE_STATUS_VALUES),
  priority: z.number().int(),
  relation_type: z.enum(RELATION_TYPE_VALUES),
  source_selector: Selector,
  target_selector: Selector,
  match_conditions: z.array(MatchConditionSchema),
  match_mode: z.enum(['all_required', 'weighted']),
  min_match_score: z.number(),
  ranking: RelationRuleRankingSchema,
  max_targets_per_source: z.number().int(),
  max_targets_per_category: z.number().int().nullable(),
  target_variant_strategy: z.enum(TARGET_VARIANT_STRATEGY_VALUES),
  variant_match_attributes: z.array(z.string()),
  apply_per_source_variant: z.boolean(),
  bidirectional: z.boolean(),
  output_status: z.enum(['active', 'suggested']),
  channel_ids: z.array(z.string()),
  reason_code: z.enum(RELATION_REASON_CODE_VALUES).nullable(),
  edge_count: z.number().int(),
  last_materialized_at: z.iso.datetime().nullable(),
  last_run: MerchandisingJobRunSchema.nullable(),
  /** `same_leaf_category_allowed` when a complement-class rule disabled `not_same_leaf_category` (BR-F11-14). */
  warnings: z.array(z.string()),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type RelationRule = z.infer<typeof RelationRuleSchema>;

export const relationRuleList = registry.define({
  name: 'relation_rule.list',
  surface: 'admin',
  kind: 'list',
  title: 'List relation rules',
  summary:
    'Rules that create product relations, with their edge count and last run. Filter by status, relation_type and template_key; sort by priority, name or created_at.',
  input: listInput(),
  output: listOutput(RelationRuleSchema),
  permissions: ['merchandising:read'],
});

export const relationRuleGet = registry.define({
  name: 'relation_rule.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a relation rule',
  summary: 'One relation rule with its edge count and last run.',
  input: z.object({ id: Ref }),
  output: RelationRuleSchema,
  permissions: ['merchandising:read'],
});

export const relationRuleCreate = registry.define({
  name: 'relation_rule.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a relation rule',
  summary:
    'Creates a draft rule: source and target selectors are F13 catalogue predicates, match_conditions compare each source with each target (§5.2.1). `alternative` rules are always bidirectional; complement-class rules get `not_same_leaf_category` unless it is listed with `disabled: true`. Activate it to create edges.',
  input: RelationRuleBodySchema,
  output: RelationRuleSchema,
  permissions: ['merchandising:write'],
});

export const relationRuleUpdate = registry.define({
  name: 'relation_rule.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a relation rule',
  summary:
    'Changes the fields of a rule. An active rule queues a full run so its edges follow the change.',
  input: RelationRuleBodySchema.partial().extend({ id: Ref }),
  output: RelationRuleSchema,
  permissions: ['merchandising:write'],
});

export const relationRuleDelete = registry.define({
  name: 'relation_rule.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a relation rule',
  summary:
    'Deletes a rule and the edges it owns; edges edited by hand stay. With `keep_edges_as_manual` its edges become manual edges instead.',
  input: z.object({ id: Ref, keep_edges_as_manual: z.boolean().optional() }),
  output: z.object({ deleted: z.literal(true), removed_edges: z.number().int() }),
  permissions: ['merchandising:delete'],
  destructive: true,
});

const RuleWithRun = z.object({
  rule: RelationRuleSchema,
  run: MerchandisingJobRunSchema.nullable(),
});

export const relationRuleActivate = registry.define({
  name: 'relation_rule.activate',
  surface: 'admin',
  kind: 'action',
  title: 'Activate a relation rule',
  summary:
    'Makes a draft or paused rule active and queues a full materialization of its edges. At most 200 rules are active per environment.',
  input: z.object({ id: Ref }),
  output: RuleWithRun,
  permissions: ['merchandising:write'],
});

export const relationRulePause = registry.define({
  name: 'relation_rule.pause',
  surface: 'admin',
  kind: 'action',
  title: 'Pause a relation rule',
  summary:
    'Stops an active rule from running. Its edges stay unless `remove_edges` is true; edges edited by hand always stay.',
  input: z.object({ id: Ref, remove_edges: z.boolean().optional() }),
  output: z.object({ rule: RelationRuleSchema, removed_edges: z.number().int() }),
  permissions: ['merchandising:write'],
});

const ConditionResult = z.object({
  kind: z.enum(MATCH_CONDITION_KINDS),
  result: z.boolean(),
  required: z.boolean(),
});

export const relationRulePreview = registry.define({
  name: 'relation_rule.preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview a relation rule',
  summary:
    'Evaluates a rule body (saved or not) without writing edges: how many products are sources, an estimate of the edges, and for up to 10 sample sources their targets with match score and per-condition results.',
  input: RelationRuleBodySchema.extend({
    name: RuleBody.name.optional(),
    sample_source_product_ids: z.array(Ref).min(1).max(10).optional(),
    sample_size: z.number().int().min(1).max(10).optional(),
    channel_id: Ref.optional(),
  }),
  output: z.object({
    sources_matched: z.number().int(),
    targets_matched: z.number().int(),
    estimated_edges: z.number().int(),
    /** The catalogue was larger than the preview scans; the counts cover the scanned part. */
    truncated: z.boolean(),
    samples: z.array(
      z.object({
        source: z.object({ id: z.string(), name: z.string() }),
        source_variant_id: z.string().nullable(),
        targets: z.array(
          z.object({
            product: z.object({ id: z.string(), name: z.string() }),
            variant_id: z.string().nullable(),
            match_score: z.number(),
            reason_params: z.record(z.string(), z.unknown()),
            conditions: z.array(ConditionResult),
          }),
        ),
      }),
    ),
    warnings: z.array(z.string()),
  }),
  permissions: ['merchandising:read'],
});

export const relationRuleRun = registry.define({
  name: 'relation_rule.run',
  surface: 'admin',
  kind: 'action',
  title: 'Run a relation rule',
  summary:
    'Queues a materialization of an active rule, for the whole catalogue or the given products. CONFLICT while a run of the rule is queued or running.',
  input: z.object({
    id: Ref,
    scope: z
      .object({
        full: z.boolean().optional(),
        product_ids: z.array(Ref).min(1).max(500).optional(),
      })
      .optional(),
  }),
  output: MerchandisingJobRunSchema,
  permissions: ['merchandising:write'],
});

export const merchandisingJobList = registry.define({
  name: 'merchandising_job.list',
  surface: 'admin',
  kind: 'list',
  title: 'List merchandising jobs',
  summary:
    'Runs of merchandising jobs (rule materialization and later the mining and AI jobs), newest first. Filter by job_type, status and rule_id.',
  input: listInput(),
  output: listOutput(MerchandisingJobRunSchema),
  permissions: ['merchandising:read'],
});

export const merchandisingJobGet = registry.define({
  name: 'merchandising_job.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a merchandising job',
  summary: 'One job run with its status, progress and stats.',
  input: z.object({ id: Ref }),
  output: MerchandisingJobRunSchema,
  permissions: ['merchandising:read'],
});

export const merchandisingJobCancel = registry.define({
  name: 'merchandising_job.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a merchandising job',
  summary:
    'Cancels a queued or running job. A running job stops at its next step and leaves the relations as they were before it. A finished job answers STATE_TRANSITION.',
  input: z.object({ id: Ref }),
  output: MerchandisingJobRunSchema,
  permissions: ['merchandising:write'],
});

const RuleEventData = z.object({
  rule_id: z.string(),
  name: z.string(),
  relation_type: z.enum(RELATION_TYPE_VALUES),
  status: z.enum(RELATION_RULE_STATUS_VALUES),
});
const SAMPLE_RULE_EVENT = {
  rule_id: 'rlr_0000000000000000000000',
  name: 'Suits complete-the-look',
  relation_type: 'complementary' as const,
  status: 'active' as const,
};

export const merchandisingRelationRuleCreated = eventRegistry.define({
  type: 'merchandising.relation_rule.created',
  emitterModule: 'F11',
  subjectType: 'relation_rule',
  description: 'A relation rule was created.',
  data: RuleEventData,
  sample: SAMPLE_RULE_EVENT,
  requiredPermission: 'merchandising:read',
});
export const merchandisingRelationRuleUpdated = eventRegistry.define({
  type: 'merchandising.relation_rule.updated',
  emitterModule: 'F11',
  subjectType: 'relation_rule',
  description: 'A relation rule changed (fields, activation, pause).',
  data: RuleEventData.extend({ changed_fields: z.array(z.string()) }),
  sample: { ...SAMPLE_RULE_EVENT, changed_fields: ['status'] },
  requiredPermission: 'merchandising:read',
});
export const merchandisingRelationRuleDeleted = eventRegistry.define({
  type: 'merchandising.relation_rule.deleted',
  emitterModule: 'F11',
  subjectType: 'relation_rule',
  description: 'A relation rule was deleted.',
  data: RuleEventData,
  sample: SAMPLE_RULE_EVENT,
  requiredPermission: 'merchandising:read',
});

const JobEventData = z.object({
  job_run_id: z.string(),
  job_type: z.enum(MERCHANDISING_JOB_TYPE_VALUES),
  rule_id: z.string().nullable(),
  trigger: z.enum(MERCHANDISING_JOB_TRIGGER_VALUES),
  stats: z.record(z.string(), z.number()),
  cost: z.record(z.string(), z.unknown()),
});
const SAMPLE_JOB_EVENT = {
  job_run_id: 'mjr_0000000000000000000000',
  job_type: 'rule_materialization' as const,
  rule_id: 'rlr_0000000000000000000000',
  trigger: 'manual' as const,
  stats: { sources: 12, edges_created: 40 },
  cost: {},
};

export const merchandisingJobStarted = eventRegistry.define({
  type: 'merchandising.job.started',
  emitterModule: 'F11',
  subjectType: 'relation_rule_run',
  description: 'A merchandising job was queued to run (rule materialization, mining, AI).',
  data: JobEventData,
  sample: SAMPLE_JOB_EVENT,
  requiredPermission: 'merchandising:read',
});
export const merchandisingJobCompleted = eventRegistry.define({
  type: 'merchandising.job.completed',
  emitterModule: 'F11',
  subjectType: 'relation_rule_run',
  description: 'A merchandising job finished; `stats` counts what it changed.',
  data: JobEventData,
  sample: SAMPLE_JOB_EVENT,
  requiredPermission: 'merchandising:read',
});
export const merchandisingJobFailed = eventRegistry.define({
  type: 'merchandising.job.failed',
  emitterModule: 'F11',
  subjectType: 'relation_rule_run',
  description: 'A merchandising job failed.',
  data: JobEventData.extend({ error: z.string() }),
  sample: { ...SAMPLE_JOB_EVENT, error: 'PLAN_LIMIT_EXCEEDED' },
  requiredPermission: 'merchandising:read',
});
export const merchandisingRelationsBulkChanged = eventRegistry.define({
  type: 'merchandising.relations.bulk_changed',
  emitterModule: 'F11',
  subjectType: 'relation_rule_run',
  description:
    'A job changed more than 100 relation edges; it sends this summary instead of one event per edge.',
  data: z.object({
    job_run_id: z.string(),
    created: z.number().int(),
    updated: z.number().int(),
    removed: z.number().int(),
    product_ids: z.array(z.string()).max(1000),
  }),
  sample: {
    job_run_id: 'mjr_0000000000000000000000',
    created: 120,
    updated: 4,
    removed: 2,
    product_ids: ['prd_0000000000000000000000'],
  },
  requiredPermission: 'merchandising:read',
});
