// F11 §9.2.1 `recommendations.get` (slice F11.7, MVP part): the products a placement shows for a
// product or cart context, from the relation graph. Handler: apps/api/src/merchandising/recommend.ts.
import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import {
  RELATION_ORIGIN_VALUES,
  RELATION_REASON_CODE_VALUES,
  RELATION_TYPE_VALUES,
  type RelationTypeValue,
} from './merchandising-relation.js';
import { registry } from './registry.js';
import { StorefrontProductSummarySchema } from './storefront-product.js';

const Json = z.record(z.string(), z.unknown());

export const PLACEMENT_SURFACE_VALUES = [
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
export const PLACEMENT_CONTEXT_TYPE_VALUES = [
  'product',
  'cart',
  'order',
  'customer',
  'none',
] as const;
/** §5.10.1 sources; the read path of F11.7 (MVP) uses the relation-backed ones, the rest yield nothing yet. */
export const RECOMMENDATION_SOURCE_VALUES = [
  'manual',
  'rules',
  'copurchase',
  'coview',
  'ai_complements',
  'ai_similarity',
  'relations_any',
  'bestsellers_in_category',
  'bestsellers_in_complementary_categories',
  'trending',
  'recently_viewed',
  'buy_again',
  'promotion_offers',
  'threshold_fillers',
  'external_app',
  'manual_list',
] as const;
export type RecommendationSource = (typeof RECOMMENDATION_SOURCE_VALUES)[number];
export const MAX_RECOMMENDATIONS = 50;

export type PlacementDefaults = {
  surface: (typeof PLACEMENT_SURFACE_VALUES)[number];
  context_type: (typeof PLACEMENT_CONTEXT_TYPE_VALUES)[number];
  relation_types: readonly RelationTypeValue[];
  steps: readonly { source: RecommendationSource; weight: number }[];
  min_items: number;
  max_items: number;
};

/** §8.11.1 surface defaults: a placement without its own row reads these (F11.8 edits them). */
export const DEFAULT_PLACEMENTS = {
  pdp_complete_the_look: {
    surface: 'pdp',
    context_type: 'product',
    relation_types: ['complementary', 'accessory'],
    steps: [
      { source: 'manual', weight: 1 },
      { source: 'rules', weight: 0.85 },
      { source: 'copurchase', weight: 0.75 },
      { source: 'ai_complements', weight: 0.6 },
    ],
    min_items: 1,
    max_items: 8,
  },
  pdp_fbt: {
    surface: 'pdp',
    context_type: 'product',
    relation_types: ['frequently_bought_together', 'complementary'],
    steps: [
      { source: 'copurchase', weight: 0.75 },
      { source: 'manual', weight: 1 },
      { source: 'rules', weight: 0.85 },
    ],
    min_items: 1,
    max_items: 3,
  },
  pdp_similar: {
    surface: 'pdp',
    context_type: 'product',
    relation_types: ['alternative'],
    steps: [
      { source: 'manual', weight: 1 },
      { source: 'coview', weight: 0.5 },
      { source: 'ai_similarity', weight: 0.4 },
    ],
    min_items: 1,
    max_items: 8,
  },
  pdp_upgrade: {
    surface: 'pdp',
    context_type: 'product',
    relation_types: ['upsell'],
    steps: [
      { source: 'manual', weight: 1 },
      { source: 'rules', weight: 0.85 },
    ],
    min_items: 1,
    max_items: 2,
  },
  add_to_cart_addons: {
    surface: 'pdp',
    context_type: 'product',
    relation_types: ['add_on', 'accessory'],
    steps: [
      { source: 'manual', weight: 1 },
      { source: 'rules', weight: 0.85 },
    ],
    min_items: 1,
    max_items: 6,
  },
  cart_fbt: {
    surface: 'cart',
    context_type: 'cart',
    relation_types: ['frequently_bought_together', 'complementary', 'accessory', 'spare_part'],
    steps: [
      { source: 'copurchase', weight: 0.75 },
      { source: 'manual', weight: 1 },
      { source: 'rules', weight: 0.85 },
      { source: 'ai_complements', weight: 0.6 },
    ],
    min_items: 1,
    max_items: 8,
  },
  checkout_addons: {
    surface: 'checkout',
    context_type: 'cart',
    relation_types: ['add_on'],
    steps: [
      { source: 'manual', weight: 1 },
      { source: 'rules', weight: 0.85 },
    ],
    min_items: 1,
    max_items: 3,
  },
  oos_alternatives: {
    surface: 'pdp',
    context_type: 'product',
    relation_types: ['alternative', 'replacement'],
    steps: [
      { source: 'manual', weight: 1 },
      { source: 'coview', weight: 0.5 },
      { source: 'ai_similarity', weight: 0.4 },
    ],
    min_items: 1,
    max_items: 8,
  },
} as const satisfies Record<string, PlacementDefaults>;

/** §8.9.3 default reason labels (English sources; the storefront translates by `message_key`). */
export const REASON_LABELS = {
  completes_the_look: defineMessage({
    key: 'merch.reason.completes_the_look',
    source: 'Completes the look',
    description: 'Reason label of a recommended product that completes the viewed product.',
    ui_element: 'label',
    max_length: 40,
  }),
  same_collection: defineMessage({
    key: 'merch.reason.same_collection',
    source: 'From the same collection',
    description: 'Reason label of a recommended product from the same collection.',
    ui_element: 'label',
    max_length: 40,
  }),
  frequently_bought_together: defineMessage({
    key: 'merch.reason.frequently_bought_together',
    source: 'Frequently bought together',
    description: 'Reason label of a product often bought with the viewed one.',
    ui_element: 'label',
    max_length: 40,
  }),
  customers_also_viewed: defineMessage({
    key: 'merch.reason.customers_also_viewed',
    source: 'Customers also viewed',
    description: 'Reason label of a product other shoppers viewed with this one.',
    ui_element: 'label',
    max_length: 40,
  }),
  refill: defineMessage({
    key: 'merch.reason.refill',
    source: 'Refills & spare parts',
    description: 'Reason label of a spare part or refill for the viewed product.',
    ui_element: 'label',
    max_length: 40,
  }),
  protection: defineMessage({
    key: 'merch.reason.protection',
    source: 'Protect your purchase',
    description: 'Reason label of a warranty or protection plan.',
    ui_element: 'label',
    max_length: 40,
  }),
  service: defineMessage({
    key: 'merch.reason.service',
    source: 'Add a service',
    description:
      'Reason label of a service (assembly, delivery, tailoring) offered with a product.',
    ui_element: 'label',
    max_length: 40,
  }),
  merchant_pick: defineMessage({
    key: 'merch.reason.merchant_pick',
    source: 'Our pick',
    description: 'Reason label of a product the merchant picked by hand.',
    ui_element: 'label',
    max_length: 40,
  }),
  similar_style: defineMessage({
    key: 'merch.reason.similar_style',
    source: 'Similar style',
    description: 'Reason label of an alternative product in a similar style.',
    ui_element: 'label',
    max_length: 40,
  }),
  upgrade: defineMessage({
    key: 'merch.reason.upgrade',
    source: 'Upgrade',
    description: 'Reason label of a higher-tier alternative to the viewed product.',
    ui_element: 'label',
    max_length: 40,
  }),
} as const satisfies Partial<
  Record<(typeof RELATION_REASON_CODE_VALUES)[number], MessageDescriptor>
>;

export const RECOMMENDATION_ERRORS = {
  PLACEMENT_NOT_FOUND: {
    status: 404,
    message: defineMessage({
      key: 'errors.PLACEMENT_NOT_FOUND',
      source: 'There is no recommendation placement with this key.',
      description:
        'Message of the merchandising error code PLACEMENT_NOT_FOUND, shown to developers when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_CONTEXT: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_CONTEXT',
      source: 'This placement needs a different context (a product or cart lines).',
      description:
        'Message of the merchandising error code INVALID_CONTEXT, shown to developers when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export function recommendationError(
  code: keyof typeof RECOMMENDATION_ERRORS,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = RECOMMENDATION_ERRORS[code];
  return new ApiError(
    {
      code,
      message: entry.message.source,
      messageKey: entry.message.key,
      ...(field === undefined ? {} : { field }),
      ...(details === undefined ? {} : { details }),
    },
    { status: entry.status },
  );
}

export const RecommendationContextSchema = z.object({
  product_id: z.string().min(1).max(100).optional(),
  variant_id: z.string().min(1).max(100).optional(),
  lines: z
    .array(
      z.object({
        variant_id: z.string().min(1).max(100),
        quantity: z.number().int().min(1).max(9999).default(1),
      }),
    )
    .max(100)
    .optional(),
  exclude_product_ids: z.array(z.string().min(1).max(100)).max(100).optional(),
});

export const RecommendationItemSchema = z.object({
  position: z.number().int(),
  kind: z.literal('product'),
  product: StorefrontProductSummarySchema,
  /** The variant to show and add (§8.8.5): the relation's target variant, else the product's default. */
  variant_id: z.string().nullable(),
  relation: z.object({
    type: z.enum(RELATION_TYPE_VALUES),
    origin: z.enum(RELATION_ORIGIN_VALUES),
    relation_id: z.string(),
  }),
  reason: z
    .object({
      code: z.enum(RELATION_REASON_CODE_VALUES),
      label: z.string(),
      message_key: z.string().nullable(),
    })
    .nullable(),
  suggested_quantity: z.number().int().nullable(),
  score: z.number(),
});

export const recommendationsGet = registry.define({
  name: 'recommendations.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get recommendations for a placement',
  summary:
    'The products a placement (pdp_complete_the_look, pdp_fbt, pdp_similar, pdp_upgrade, add_to_cart_addons, cart_fbt, checkout_addons, oos_alternatives, or one of the store) shows for a product (`context.product_id`) or cart lines (`context.lines`), from the product relations of the allowed types: pinned first, then manual order, then score. Only products visible in the channel and, unless the placement allows it, in stock; the anchors and `exclude_product_ids` are left out. `context` may be JSON text in a GET query. A paused placement answers no items with `empty_reason: paused`.',
  input: z.object({
    placement: z.string().regex(/^[a-z0-9_]{2,64}$/),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
    context: z.union([Json, z.string().max(8192)]).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_RECOMMENDATIONS).optional(),
  }),
  output: z.object({
    request_id: z.string(),
    placement: z.object({
      key: z.string(),
      title: z.string().nullable(),
      subtitle: z.string().nullable(),
      surface: z.enum(PLACEMENT_SURFACE_VALUES),
    }),
    ab_variant: z.string().nullable(),
    items: z.array(RecommendationItemSchema),
    bundle_offers: z.array(z.never()),
    comparison: z.null(),
    progress: z.null(),
    cache: z.object({ hit: z.boolean(), ttl_seconds: z.number().int() }),
    empty_reason: z.enum(['paused', 'insufficient_candidates', 'invalid_context']).nullable(),
  }),
  permissions: [],
  mcp: { exclude: true },
  channelScoped: true,
  http: { method: 'GET', path: '/recommendations' },
});
