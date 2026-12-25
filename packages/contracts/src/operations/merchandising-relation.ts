// F11 §9.1.1 relations (slice F11.2): the typed edges between products the recommendation
// placements read. Handlers: apps/api/src/merchandising/relation.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const RELATION_TYPE_VALUES = [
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
export type RelationTypeValue = (typeof RELATION_TYPE_VALUES)[number];
/** §3.1: types a merchant may create by hand (`frequently_bought_together` is mined, BR-F11-06). */
export const MANUAL_RELATION_TYPES = RELATION_TYPE_VALUES.filter(
  (type) => type !== 'frequently_bought_together',
);
/** §3.1 complement-class types, the ones cross-sell placements use. */
export const COMPLEMENT_RELATION_TYPES = [
  'complementary',
  'accessory',
  'add_on',
  'spare_part',
  'cross_sell',
  'frequently_bought_together',
] as const satisfies readonly RelationTypeValue[];
/** §3.1: symmetric types get an inverse edge of the same type (BR-F11-03). */
export const SYMMETRIC_RELATION_TYPES = [
  'complementary',
  'alternative',
] as const satisfies readonly RelationTypeValue[];
export const RELATION_ORIGIN_VALUES = ['manual', 'rule', 'algorithm', 'ai'] as const;
export const RELATION_ORIGIN_DETAIL_VALUES = [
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
export const RELATION_STATUS_VALUES = ['active', 'suggested', 'rejected'] as const;
export const RELATION_REASON_CODE_VALUES = [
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
export const REJECTION_REASON_CODE_VALUES = [
  'not_complementary',
  'wrong_style',
  'wrong_size_or_fit',
  'out_of_range_price',
  'substitute_not_complement',
  'low_quality',
  'other',
] as const;
/**
 * §8.7.3 why an edge needs a look: the pair is both a complement and an alternative (BR-F11-10),
 * the order history says the complement is a substitute, or the opposite edge was rejected.
 */
export const RELATION_CONFLICT_VALUES = [
  'complement_and_alternative',
  'substitute',
  'inverse_rejected',
] as const;
/** `relation.approve` / `relation.reject`: edges handled in one call. */
export const MAX_RELATION_REVIEW = 500;
/** §5.1 limits: active manual edges per (source product, relation type). */
export const MAX_MANUAL_RELATIONS_PER_TYPE = 100;

const Ref = z.string().min(1).max(100);
const ActorRef = z.object({ type: z.string(), id: z.string() }).nullable();
export const RelationProductSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: z.string(),
});

export const ProductRelationSchema = z.object({
  id: z.string(),
  source_product: RelationProductSummarySchema,
  source_variant_id: z.string().nullable(),
  target_product: RelationProductSummarySchema,
  target_variant_id: z.string().nullable(),
  relation_type: z.enum(RELATION_TYPE_VALUES),
  origin: z.enum(RELATION_ORIGIN_VALUES),
  origin_detail: z.enum(RELATION_ORIGIN_DETAIL_VALUES),
  origin_scores: z.record(z.string(), z.number()),
  status: z.enum(RELATION_STATUS_VALUES),
  score: z.string(),
  confidence: z.string().nullable(),
  sort_order: z.number().int().nullable(),
  is_pinned: z.boolean(),
  reason_code: z.enum(RELATION_REASON_CODE_VALUES).nullable(),
  reason_params: z.record(z.string(), z.unknown()),
  rule_id: z.string().nullable(),
  inverse_relation_id: z.string().nullable(),
  channel_ids: z.array(z.string()),
  valid_from: z.iso.datetime().nullable(),
  valid_until: z.iso.datetime().nullable(),
  suggested_quantity: z.number().int().nullable(),
  reviewed_by: ActorRef,
  reviewed_at: z.iso.datetime().nullable(),
  review_note: z.string().nullable(),
  rejection_reason_code: z.enum(REJECTION_REASON_CODE_VALUES).nullable(),
  /** BR-F11-10: an active complement-class edge and an active `alternative` edge on one pair. */
  conflict: z.boolean(),
  /** Every §8.7.3 conflict of the edge; rejected edges have none. */
  conflicts: z.array(z.enum(RELATION_CONFLICT_VALUES)),
  performance_factor: z.string(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ProductRelation = z.infer<typeof ProductRelationSchema>;

const Validity = {
  channel_ids: z.array(Ref).max(50).optional(),
  valid_from: z.iso.datetime().nullable().optional(),
  valid_until: z.iso.datetime().nullable().optional(),
  suggested_quantity: z.number().int().min(1).max(20).nullable().optional(),
  reason_code: z.enum(RELATION_REASON_CODE_VALUES).nullable().optional(),
};

export const RelationCreateItemSchema = z.object({
  source_product_id: Ref,
  source_variant_id: Ref.nullable().optional(),
  target_product_id: Ref,
  target_variant_id: Ref.nullable().optional(),
  relation_type: z.enum(RELATION_TYPE_VALUES),
  sort_order: z.number().int().min(0).nullable().optional(),
  is_pinned: z.boolean().optional(),
  ...Validity,
  create_inverse: z.boolean().optional(),
});

export const relationList = registry.define({
  name: 'relation.list',
  surface: 'admin',
  kind: 'list',
  title: 'List product relations',
  summary:
    'Relations with their source and target products. Filter by source_product_id, target_product_id, relation_type, origin, origin_detail, status, rule_id, is_pinned, score, created_at, conflict (true: any §8.7.3 conflict), source_category_id and target_category_id (with subcategories); sort by sort_order, score, created_at or performance_factor.',
  input: listInput(),
  output: listOutput(ProductRelationSchema),
  permissions: ['merchandising:read'],
});

export const relationGet = registry.define({
  name: 'relation.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a product relation',
  summary: 'One relation with its source and target products.',
  input: z.object({ id: Ref }),
  output: ProductRelationSchema,
  permissions: ['merchandising:read'],
});

export const relationListForProduct = registry.define({
  name: 'relation.list_for_product',
  surface: 'admin',
  kind: 'read_action',
  title: "List a product's relations by type",
  summary:
    'The relations of one source product grouped by relation type in display order (pinned first, then sort_order, then score). Suggested and rejected edges only when asked.',
  input: z.object({
    product_id: Ref,
    channel_id: Ref.optional(),
    include_suggested: z.coerce.boolean().optional(),
    include_rejected: z.coerce.boolean().optional(),
  }),
  output: z.object({
    by_type: z.record(z.enum(RELATION_TYPE_VALUES), z.array(ProductRelationSchema)),
    counts: z.record(z.enum(RELATION_TYPE_VALUES), z.number().int()),
  }),
  permissions: ['merchandising:read'],
  http: { method: 'GET', path: '/product/{product_id}/relations' },
});

const CreatedSchema = z.object({
  relation: ProductRelationSchema,
  inverse: ProductRelationSchema.nullable(),
});

export const relationCreate = registry.define({
  name: 'relation.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a product relation',
  summary:
    'Links a target product (or variant) to a source product with a relation type. Symmetric types (complementary, alternative) also create the inverse edge unless `create_inverse` is false. `frequently_bought_together` is mined only. Creating a rejected pair by hand turns it into an active manual edge.',
  input: RelationCreateItemSchema,
  output: CreatedSchema,
  permissions: ['merchandising:write'],
});

export const relationBulkCreate = registry.define({
  name: 'relation.bulk_create',
  surface: 'admin',
  kind: 'action',
  title: 'Create product relations in bulk',
  summary: 'Up to 100 relations; each item succeeds or fails on its own.',
  input: z.object({ items: z.array(RelationCreateItemSchema).min(1).max(100) }),
  output: z.object({
    results: z.array(
      z.object({
        index: z.number().int(),
        relation: ProductRelationSchema.nullable(),
        error: z.object({ code: z.string(), message: z.string() }).nullable(),
      }),
    ),
  }),
  permissions: ['merchandising:write'],
});

export const relationUpdate = registry.define({
  name: 'relation.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a product relation',
  summary:
    'Changes order, pinning, target variant, channels, validity, suggested quantity, reason or type. Editing an automated edge makes it manual (BR-F11-12).',
  input: z.object({
    id: Ref,
    sort_order: z.number().int().min(0).nullable().optional(),
    is_pinned: z.boolean().optional(),
    target_variant_id: Ref.nullable().optional(),
    relation_type: z.enum(RELATION_TYPE_VALUES).optional(),
    ...Validity,
  }),
  output: ProductRelationSchema,
  permissions: ['merchandising:write'],
});

export const relationReorder = registry.define({
  name: 'relation.reorder',
  surface: 'admin',
  kind: 'action',
  title: "Reorder a product's relations",
  summary:
    'Sets the manual order of the relations of one source product and type; the ids must all be of that source and type.',
  input: z.object({
    source_product_id: Ref,
    relation_type: z.enum(RELATION_TYPE_VALUES),
    ordered_ids: z.array(Ref).min(1).max(MAX_MANUAL_RELATIONS_PER_TYPE),
  }),
  output: z.object({ items: z.array(ProductRelationSchema) }),
  permissions: ['merchandising:write'],
});

export const relationDelete = registry.define({
  name: 'relation.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a product relation',
  summary:
    'Deletes a manual edge; an automated edge becomes a rejected tombstone so jobs do not bring it back (BR-F11-08). The inverse edge goes too unless `cascade_inverse` is false.',
  input: z.object({ id: Ref, cascade_inverse: z.boolean().optional() }),
  output: z.object({ result: z.enum(['deleted', 'tombstoned']) }),
  permissions: ['merchandising:delete'],
  destructive: true,
});

const ReviewResults = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      relation: ProductRelationSchema.nullable(),
      error: z.object({ code: z.string(), message: z.string() }).nullable(),
    }),
  ),
});

export const relationApprove = registry.define({
  name: 'relation.approve',
  surface: 'admin',
  kind: 'action',
  title: 'Approve suggested relations',
  summary:
    'Makes suggested edges active; an edge that is not suggested fails with STATE_TRANSITION. Give `ids`, or a `filter` of `relation.list`: then the suggested edges it matches are approved, highest score first, at most 500 per call; `remaining` counts those left for the next call.',
  input: z.object({
    ids: z.array(Ref).min(1).max(MAX_RELATION_REVIEW).optional(),
    filter: z.record(z.string(), z.unknown()).optional(),
  }),
  output: ReviewResults.extend({ remaining: z.number().int() }),
  permissions: ['merchandising:write'],
});

export const relationReject = registry.define({
  name: 'relation.reject',
  surface: 'admin',
  kind: 'action',
  title: 'Reject relations',
  summary:
    'Turns edges into rejected tombstones with a reason, so the same source does not suggest them again (BR-F11-07). With `create_alternative`, the pair of a rejected complement-class edge becomes an active alternative (both ways).',
  input: z.object({
    ids: z.array(Ref).min(1).max(MAX_RELATION_REVIEW),
    rejection_reason_code: z.enum(REJECTION_REASON_CODE_VALUES),
    note: z.string().max(500).optional(),
    create_alternative: z.boolean().optional(),
  }),
  output: ReviewResults,
  permissions: ['merchandising:write'],
});

export const relationUnreject = registry.define({
  name: 'relation.unreject',
  surface: 'admin',
  kind: 'action',
  title: 'Restore rejected relations',
  summary: 'Turns rejected edges back into suggestions.',
  input: z.object({ ids: z.array(Ref).min(1).max(500) }),
  output: ReviewResults,
  permissions: ['merchandising:write'],
});

export const relationReviewStats = registry.define({
  name: 'relation.review_stats',
  surface: 'admin',
  kind: 'read_action',
  title: 'Review statistics of suggested relations',
  summary:
    'Per automated source: suggestions waiting, approved and rejected by people. `held_buckets` are the source, relation type and category pairs whose new edges wait for review because most of the last ones were rejected (§8.7.1).',
  input: z.object({}),
  output: z.object({
    sources: z.array(
      z.object({
        origin_detail: z.enum(RELATION_ORIGIN_DETAIL_VALUES),
        suggested: z.number().int(),
        approved: z.number().int(),
        rejected: z.number().int(),
      }),
    ),
    held_buckets: z.number().int(),
  }),
  permissions: ['merchandising:read'],
  http: { method: 'GET', path: '/relation-review-stats' },
});

const RelationEventData = z.object({
  relation_id: z.string(),
  source_product_id: z.string(),
  target_product_id: z.string(),
  relation_type: z.enum(RELATION_TYPE_VALUES),
  origin: z.enum(RELATION_ORIGIN_VALUES),
  status: z.enum(RELATION_STATUS_VALUES),
});

const SAMPLE_RELATION_EVENT = {
  relation_id: 'rel_0000000000000000000000',
  source_product_id: 'prd_0000000000000000000000',
  target_product_id: 'prd_0000000000000000000001',
  relation_type: 'complementary' as const,
  origin: 'manual' as const,
  status: 'active' as const,
};

export const merchandisingRelationCreated = eventRegistry.define({
  type: 'merchandising.relation.created',
  emitterModule: 'F11',
  subjectType: 'product_relation',
  description: 'A product relation was created (manually, by a rule or a job).',
  data: RelationEventData,
  sample: SAMPLE_RELATION_EVENT,
  requiredPermission: 'merchandising:read',
});
export const merchandisingRelationUpdated = eventRegistry.define({
  type: 'merchandising.relation.updated',
  emitterModule: 'F11',
  subjectType: 'product_relation',
  description: 'A product relation changed (order, pinning, status, validity).',
  data: RelationEventData.extend({ changed_fields: z.array(z.string()) }),
  sample: { ...SAMPLE_RELATION_EVENT, changed_fields: ['position'] },
  requiredPermission: 'merchandising:read',
});
export const merchandisingRelationDeleted = eventRegistry.define({
  type: 'merchandising.relation.deleted',
  emitterModule: 'F11',
  subjectType: 'product_relation',
  description: 'A product relation was deleted.',
  data: RelationEventData,
  sample: SAMPLE_RELATION_EVENT,
  requiredPermission: 'merchandising:read',
});
