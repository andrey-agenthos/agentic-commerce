// F11 §9.2.1 `recommendations.get` and `recommendations.get_batch`, and the admin
// `placement.preview` with `explain` (§9.1.4), slice F11.7: the products a placement shows for a
// product or cart context, from the relation graph. Handler: apps/api/src/merchandising/recommend.ts.
import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { z } from 'zod';
import { ApiError, ErrorItemSchema } from '../errors.js';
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
/** §5.10.1 sources; `trending`, `recently_viewed`, `external_app` and `manual_list` yield nothing yet. */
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
/** §5.10.3 an A/B variant key, e.g. `A`, `B`, `manual_first`. */
export const AB_VARIANT_KEY = /^[A-Za-z0-9_-]{1,32}$/;
/**
 * F11.8 the shopper an A/B assignment follows (§5.10.3 `assignment = visitor`): the storefront's
 * own anonymous id (F19 visitor id or the storefront's cookie), sent with each request.
 */
const VisitorId = z.string().min(1).max(100);
/** `recommendations.get_batch` takes at most this many requests (§9.2.1). */
export const MAX_RECOMMENDATION_BATCH = 5;

/**
 * §5.10.1 one step of a placement's strategy chain. `weight` defaults to the environment's
 * `origin_weights` for the source; `max` (candidates per anchor = `max × overfetch`) to the
 * placement's `max_items`; `relation_types` narrows the placement's types for this step.
 */
export const PlacementStrategyStepSchema = z.object({
  source: z.enum(RECOMMENDATION_SOURCE_VALUES),
  weight: z.number().min(0).max(1).optional(),
  max: z.number().int().min(1).max(MAX_RECOMMENDATIONS).optional(),
  relation_types: z.array(z.enum(RELATION_TYPE_VALUES)).max(20).optional(),
  fallback_only: z.boolean().optional(),
  params: Json.optional(),
});

/** §5.10.1 a boost: `add` to the score when the candidate matches (`on_sale`, `brand`, `category`). */
export const PlacementBoostSchema = z.object({
  if: z.object({
    field: z.string().min(1).max(64),
    op: z.enum(['eq', 'any_of']),
    value: z.unknown(),
  }),
  add: z.number().min(-1).max(1),
});

/** §5.10.1 the strategy of a placement; stored as jsonb, parsed with these defaults on read. */
export const PlacementStrategySchema = z.object({
  mode: z.enum(['weighted_blend', 'chain_fill']).default('weighted_blend'),
  overfetch: z.number().int().min(1).max(10).default(3),
  steps: z.array(PlacementStrategyStepSchema).max(10).default([]),
  boosts: z.array(PlacementBoostSchema).max(20).default([]),
  personalize: Json.optional(),
});
export type PlacementStrategy = z.output<typeof PlacementStrategySchema>;

const PriceText = z.string().regex(/^\d+(\.\d+)?$/);

/** §5.10.2 business filters of a placement (BR-F11-26); stored as jsonb, defaults on read. */
export const PlacementFiltersSchema = z.object({
  in_stock: z.enum(['any_variant', 'anchor_matching_variant', 'ignore']).default('any_variant'),
  allow_backorder: z.boolean().default(false),
  exclude_in_cart: z.boolean().default(true),
  exclude_anchor_product: z.boolean().default(true),
  exclude_purchased_within_days: z.number().int().min(0).nullable().default(null),
  /** Target price / anchor price (cart: the highest line price); null = off. */
  price_band: z
    .object({
      min_ratio: z.number().min(0).nullable().default(null),
      max_ratio: z.number().min(0).nullable().default(null),
    })
    .nullable()
    .default(null),
  /** Per currency `[min, max]`, either end null = open. */
  absolute_price: z
    .object({
      by_currency: z.record(z.string(), z.tuple([PriceText.nullable(), PriceText.nullable()])),
    })
    .nullable()
    .default(null),
  margin_floor_percent: z.number().min(0).max(100).nullable().default(null),
  require_cost: z.boolean().default(false),
  exclude_selector: Json.nullable().default(null),
  include_selector: Json.nullable().default(null),
  /** null = every kind (gift cards follow `exclude_gift_cards`). */
  product_kinds: z
    .array(z.enum(['standard', 'gift_card', 'bundle', 'digital', 'service']))
    .nullable()
    .default(null),
  min_rating: z.number().min(0).max(5).nullable().default(null),
  exclude_gift_cards: z.boolean().default(true),
});
export type PlacementFilters = z.output<typeof PlacementFiltersSchema>;

/** §8.8.4 per-category and per-brand caps (null = no cap); relaxed rather than return too few. */
export const PlacementDiversitySchema = z.object({
  max_per_category: z.number().int().min(1).max(MAX_RECOMMENDATIONS).nullable().default(2),
  max_per_brand: z.number().int().min(1).max(MAX_RECOMMENDATIONS).nullable().default(3),
});
export type PlacementDiversity = z.output<typeof PlacementDiversitySchema>;

/** §8.8.3 why `placement.preview` left a candidate out. */
export const RECOMMENDATION_FILTER_REASON_VALUES = [
  'excluded',
  'anchor',
  'in_cart',
  'substitute_in_cart',
  'not_visible',
  'not_available_yet',
  'gift_card',
  'product_kind',
  'out_of_stock',
  'price_band',
  'absolute_price',
  'min_rating',
  'selector',
  'diversity',
  /** F11.16 §8.11.3: a threshold filler priced outside [missing, missing × slack]. */
  'threshold_price',
  /** `exclude_purchased_within_days`: the signed-in customer bought it recently. */
  'purchased',
  /** `margin_floor_percent` / `require_cost`. */
  'margin',
] as const;
export type RecommendationFilterReason = (typeof RECOMMENDATION_FILTER_REASON_VALUES)[number];

export type PlacementDefaults = {
  surface: (typeof PLACEMENT_SURFACE_VALUES)[number];
  context_type: (typeof PLACEMENT_CONTEXT_TYPE_VALUES)[number];
  relation_types: readonly RelationTypeValue[];
  steps: readonly { source: RecommendationSource; weight: number; fallback_only?: boolean }[];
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
      { source: 'bestsellers_in_complementary_categories', weight: 0.2, fallback_only: true },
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
      { source: 'bestsellers_in_category', weight: 0.2, fallback_only: true },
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
  // F11.15: the live F13 bundle offers of the product as `bundle_offers` cards (no items).
  pdp_bundle_offer: {
    surface: 'pdp',
    context_type: 'product',
    relation_types: [],
    steps: [{ source: 'promotion_offers', weight: 1 }],
    min_items: 0,
    max_items: 3,
  },
  // F11.16 §8.11.3: complements priced to close the nearest threshold, with `progress`.
  cart_threshold_fillers: {
    surface: 'cart',
    context_type: 'cart',
    relation_types: [
      'complementary',
      'accessory',
      'frequently_bought_together',
      'spare_part',
      'add_on',
    ],
    steps: [{ source: 'threshold_fillers', weight: 1 }],
    min_items: 1,
    max_items: 6,
  },
  // F11.16: spare parts and refills of the signed-in customer's past purchases.
  account_reorder_parts: {
    surface: 'account',
    context_type: 'customer',
    relation_types: ['spare_part'],
    steps: [{ source: 'buy_again', weight: 1 }],
    min_items: 1,
    max_items: 8,
  },
} as const satisfies Record<string, PlacementDefaults>;

/**
 * §8.9.3 reason codes of a recommended item: the relation's codes plus the two only the read path
 * gives: `threshold_filler` (§8.11.3 "Add {missing} for {reward}") and `bestseller` (an item of a
 * bestsellers source, without a relation).
 */
export const RECOMMENDATION_REASON_CODE_VALUES = [
  ...RELATION_REASON_CODE_VALUES,
  'threshold_filler',
  'bestseller',
] as const;
export type RecommendationReasonCode = (typeof RECOMMENDATION_REASON_CODE_VALUES)[number];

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
  bestseller: defineMessage({
    key: 'merch.reason.bestseller',
    source: 'Bestseller',
    description: 'Reason label of a product recommended because it sells well in its category.',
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
  color_match: defineMessage({
    key: 'merch.reason.color_match',
    source: 'Matches your {color} {anchor_type}',
    description:
      'Reason label of a product whose colour goes with the viewed one. {color} is the colour value, {anchor_type} the category of the viewed product.',
    ui_element: 'label',
    max_length: 60,
    placeholders: [
      { name: 'color', type: 'string', example: 'navy' },
      { name: 'anchor_type', type: 'string', example: 'suit' },
    ],
  }),
  compatible_with: defineMessage({
    key: 'merch.reason.compatible_with',
    source: 'Compatible with your {anchor_name}',
    description:
      'Reason label of a part or accessory that fits the viewed product. {anchor_name} is its name.',
    ui_element: 'label',
    max_length: 60,
    placeholders: [{ name: 'anchor_name', type: 'string', example: 'HP LaserJet M110' }],
  }),
  same_brand: defineMessage({
    key: 'merch.reason.same_brand',
    source: 'From the same brand',
    description: 'Reason label of a recommended product of the same brand.',
    ui_element: 'label',
    max_length: 40,
  }),
  size_compatible: defineMessage({
    key: 'merch.reason.size_compatible',
    source: 'Fits your size',
    description: 'Reason label of a product available in a size matching the viewed product.',
    ui_element: 'label',
    max_length: 40,
  }),
  premium_version: defineMessage({
    key: 'merch.reason.premium_version',
    source: 'Premium version',
    description: 'Reason label of a premium version of the viewed product.',
    ui_element: 'label',
    max_length: 40,
  }),
  newer_model: defineMessage({
    key: 'merch.reason.newer_model',
    source: 'Newer model',
    description: 'Reason label of a newer model of the viewed product.',
    ui_element: 'label',
    max_length: 40,
  }),
  ai_suggested: defineMessage({
    key: 'merch.reason.ai_suggested',
    source: 'You may also like',
    description: 'Reason label of a product suggested by the AI complement finder.',
    ui_element: 'label',
    max_length: 40,
  }),
  threshold_filler: defineMessage({
    key: 'merch.reason.threshold_filler',
    source: 'Add {missing} for {reward}',
    description:
      'Reason label of a cart filler product that closes the gap to a cart reward. {missing} is the formatted amount still missing, {reward} the reward (e.g. free shipping).',
    ui_element: 'label',
    max_length: 60,
    placeholders: [
      { name: 'missing', type: 'string', example: '30,00 KM' },
      { name: 'reward', type: 'string', example: 'free shipping' },
    ],
  }),
} as const satisfies Partial<Record<RecommendationReasonCode, MessageDescriptor>>;

/** F11.16 §8.11.3 the reward of a free-shipping threshold in `progress.reward_label`. */
export const NUDGE_MESSAGES = {
  free_shipping: defineMessage({
    key: 'merch.nudge.free_shipping',
    source: 'free shipping',
    description:
      'Reward of the free-shipping threshold in the cart progress bar and filler reasons ("Add 30,00 KM for free shipping"); lower case, it is inserted into a sentence.',
    ui_element: 'label',
    max_length: 40,
  }),
  a_discount: defineMessage({
    key: 'merch.nudge.a_discount',
    source: 'a discount',
    description:
      'Reward of a spend threshold promotion without its own label in the cart progress bar ("Add 30,00 KM for a discount"); lower case, it is inserted into a sentence.',
    ui_element: 'label',
    max_length: 40,
  }),
} as const satisfies Record<string, MessageDescriptor>;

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
        /** F11.16 the cart line id: add-on items name it in `attachment.line_metadata`. */
        line_id: z.string().min(1).max(100).optional(),
      }),
    )
    .max(100)
    .optional(),
  exclude_product_ids: z.array(z.string().min(1).max(100)).max(100).optional(),
});

const RecommendationMoney = z.object({ amount: z.string(), currency: z.string() });

/**
 * §8.10.7 a live F13 bundle offer priced for the anchor and the chosen partners by the F13 engine
 * (the discount checkout gives when the same variants are in the cart).
 */
export const RecommendationBundleOfferSchema = z.object({
  promotion_id: z.string(),
  type: z.enum(['bundle', 'buy_x_get_y']),
  label: z.string().nullable(),
  items: z.array(
    z.object({
      product_id: z.string(),
      variant_id: z.string(),
      quantity: z.number().int(),
      role: z.enum(['anchor', 'partner']),
      group_id: z.string().nullable(),
      unit_price: RecommendationMoney,
      discounted_unit_price: RecommendationMoney,
    }),
  ),
  items_total: RecommendationMoney,
  discount: RecommendationMoney,
  total: RecommendationMoney,
  /** discount / items_total × 100, two decimals. */
  savings_percent: z.number(),
  ends_at: z.string().nullable(),
});
export type RecommendationBundleOffer = z.output<typeof RecommendationBundleOfferSchema>;

/** §8.10.7 a `pdp_bundle_offer` card: the offer plus the partner products to show and add. */
export const RecommendationBundleOfferCardSchema = RecommendationBundleOfferSchema.extend({
  kind: z.literal('bundle_offer'),
  partner_items: z.array(
    z.object({
      product: StorefrontProductSummarySchema,
      variant_id: z.string(),
      quantity: z.number().int(),
      group_id: z.string().nullable(),
      group_label: z.string(),
    }),
  ),
});
export type RecommendationBundleOfferCard = z.output<typeof RecommendationBundleOfferCardSchema>;

/** §8.9.2 an upgrade against the anchor: price, up to 6 attributes and rating differences. */
export const RecommendationComparisonSchema = z.object({
  target_product_id: z.string(),
  /** Target price − anchor price (lowest discounted, else listed price in the channel). */
  price_delta: RecommendationMoney.nullable(),
  attributes: z
    .array(
      z.object({
        attribute: z.string(),
        anchor_value: z.string().nullable(),
        target_value: z.string().nullable(),
      }),
    )
    .max(6),
  rating_delta: z.number().nullable(),
});
export type RecommendationComparison = z.output<typeof RecommendationComparisonSchema>;

/** §8.11.3 the nearest cart threshold, for a progress bar. */
export const RecommendationProgressSchema = z.object({
  kind: z.enum(['subtotal_threshold', 'free_shipping_threshold']),
  /** The F13 promotion (`prm_…`) or F17 shipping method (`shm_…`) behind the threshold. */
  source_id: z.string(),
  threshold: RecommendationMoney,
  current: RecommendationMoney,
  missing: RecommendationMoney,
  /** current / threshold, 0–1. */
  ratio: z.number(),
  /** The reward: the promotion's label, else the F26 message `message_key`. */
  reward_label: z.string(),
  message_key: z.string().nullable(),
});
export type RecommendationProgress = z.output<typeof RecommendationProgressSchema>;

/**
 * §8.9.1 an add-on attached to a cart line: the storefront adds it with `line_metadata` (F15
 * keeps `_attached_to_line_id`), `quantity_per_anchor_unit` units per unit of the anchor line.
 */
export const RecommendationAttachmentSchema = z.object({
  anchor_product_id: z.string(),
  anchor_variant_id: z.string().nullable(),
  anchor_line_id: z.string().nullable(),
  quantity_per_anchor_unit: z.number().int(),
  line_metadata: z.record(z.string(), z.string()),
});

export const RecommendationItemSchema = z.object({
  position: z.number().int(),
  kind: z.literal('product'),
  product: StorefrontProductSummarySchema,
  /** The variant to show and add (§8.8.5): the relation's target variant, else the product's default. */
  variant_id: z.string().nullable(),
  /** Null for an item of a bestsellers source: no relation links it to the anchor. */
  relation: z
    .object({
      type: z.enum(RELATION_TYPE_VALUES),
      origin: z.enum(RELATION_ORIGIN_VALUES),
      relation_id: z.string(),
    })
    .nullable(),
  /**
   * §8.9.3 why it is shown: `label` is the store's own text (`message_key` null) or the English
   * source of the F26 message `message_key`, rendered with `params`, which the storefront
   * translates. Null when the placement has `include_reason_labels` off.
   */
  reason: z
    .object({
      code: z.enum(RECOMMENDATION_REASON_CODE_VALUES),
      label: z.string(),
      message_key: z.string().nullable(),
      params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    })
    .nullable(),
  suggested_quantity: z.number().int().nullable(),
  score: z.number(),
  /** The strategy source that contributed most to the score (§5.12 `source`). */
  source: z.enum(RECOMMENDATION_SOURCE_VALUES).optional(),
  /** F11.15: a live F13 bundle offer the anchor and this item complete together. */
  bundle_offer: RecommendationBundleOfferSchema.optional(),
  /** F11.16: upsell items, the comparison with the anchor (§8.9.2). */
  comparison: RecommendationComparisonSchema.optional(),
  /** F11.16: add-on items, the cart line they attach to (§8.9.1). */
  attachment: RecommendationAttachmentSchema.optional(),
});

/** `context` of a request: an object, or JSON text in a GET query. */
const ContextInput = z.union([Json, z.string().max(8192)]);

export const RecommendationResponseSchema = z.object({
  request_id: z.string(),
  placement: z.object({
    key: z.string(),
    title: z.string().nullable(),
    subtitle: z.string().nullable(),
    surface: z.enum(PLACEMENT_SURFACE_VALUES),
  }),
  ab_variant: z.string().nullable(),
  items: z.array(RecommendationItemSchema),
  /** F11.15 `pdp_bundle_offer` (a `promotion_offers` step): the product's live bundle offers. */
  bundle_offers: z.array(RecommendationBundleOfferCardSchema),
  /** F11.16 upsell placements: the comparison of the first item with the anchor. */
  comparison: RecommendationComparisonSchema.nullable(),
  /** F11.16 `threshold_fillers` placements: the nearest threshold of the cart. */
  progress: RecommendationProgressSchema.nullable(),
  /** `hit`: served from the response cache; `ttl_seconds`: the placement's cache lifetime. */
  cache: z.object({ hit: z.boolean(), ttl_seconds: z.number().int() }),
  empty_reason: z.enum(['paused', 'insufficient_candidates', 'invalid_context']).nullable(),
});
export type RecommendationResponse = z.output<typeof RecommendationResponseSchema>;

const GET_SUMMARY =
  'The products a placement (pdp_complete_the_look, pdp_fbt, pdp_similar, pdp_upgrade, add_to_cart_addons, cart_fbt, checkout_addons, oos_alternatives, or one of the store) shows for a product (`context.product_id`, optionally `variant_id`) or cart lines (`context.lines`), from the product relations of the allowed types. The strategy chain blends the sources by weight; pinned items come first, then manual order, then score, ties by product id, so the same input gives the same order. Only products visible and buyable in the channel and, unless the placement allows it, in stock; the anchors, cart lines (also given with a product context) and `exclude_product_ids` are left out; at most `max_per_category` / `max_per_brand` per category and brand unless too few remain. `context` may be JSON text in a GET query. A paused placement answers no items with `empty_reason: paused`. Responses are cached per placement version, A/B variant, anchors, channel, locale and minute (`cache.hit`). A placement with a running A/B experiment assigns the shopper a variant by `visitor_id` (or the signed-in customer, per the experiment) and answers with it in `ab_variant`; the same shopper always gets the same variant. `pdp_bundle_offer` answers `bundle_offers`: the live bundle offers of the product with a partner per group and the price the cart will get (items total, discount, total); other product placements add `bundle_offer` to an item that completes an offer with the product. Upsell items carry `comparison` (the first also as the top-level `comparison`), add-on items `attachment` (the cart line to attach to, from `context.lines[].line_id`). `cart_threshold_fillers` answers products priced to close the nearest spend or free-shipping threshold and `progress` (threshold, current, missing, reward). `account_reorder_parts` (customer context) needs a signed-in customer: spare parts of their past purchases.';

export const recommendationsGet = registry.define({
  name: 'recommendations.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get recommendations for a placement',
  summary: GET_SUMMARY,
  input: z.object({
    placement: z.string().regex(/^[a-z0-9_]{2,64}$/),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
    context: ContextInput.optional(),
    limit: z.coerce.number().int().min(1).max(MAX_RECOMMENDATIONS).optional(),
    visitor_id: VisitorId.optional(),
  }),
  output: RecommendationResponseSchema,
  permissions: [],
  mcp: { exclude: true },
  channelScoped: true,
  http: { method: 'GET', path: '/recommendations' },
});

export const recommendationsGetBatch = registry.define({
  name: 'recommendations.get_batch',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get recommendations for several placements',
  summary:
    'Up to five `recommendations.get` requests in one round trip (a product page with several placements), in the same channel, locale and `visitor_id` (A/B assignment). Each answer is the `recommendations.get` response, or the error that request alone would have had (`PLACEMENT_NOT_FOUND`, `INVALID_CONTEXT`, `INVALID`).',
  input: z.object({
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
    visitor_id: VisitorId.optional(),
    requests: z
      .array(
        z.object({
          placement: z.string().regex(/^[a-z0-9_]{2,64}$/),
          context: ContextInput.optional(),
          limit: z.number().int().min(1).max(MAX_RECOMMENDATIONS).optional(),
        }),
      )
      .min(1)
      .max(MAX_RECOMMENDATION_BATCH),
  }),
  output: z.object({
    responses: z.array(
      z.object({
        placement: z.string(),
        response: RecommendationResponseSchema.nullable(),
        error: ErrorItemSchema.nullable(),
      }),
    ),
  }),
  permissions: [],
  mcp: { exclude: true },
  channelScoped: true,
  http: { method: 'POST', path: '/recommendations/batch' },
});

export const RecommendationExplainSchema = z.object({
  /** Weighted signal per source (anchor weight × raw score, the best per source). */
  signals: z.record(z.string(), z.number()),
  /** Σ weight × signal / Σ weights of the strategy's steps. */
  base_score: z.number(),
  performance_factor: z.number(),
  /** Σ of the matched boosts (the score is multiplied by 1 + boost). */
  boost: z.number(),
  final_score: z.number(),
  pinned: z.boolean(),
  manual_rank: z.number().int().nullable(),
  relation_ids: z.array(z.string()),
  /** The §8.8.3 filters that were checked and passed. */
  filters_passed: z.array(z.string()),
  /** §8.8.4: pinned (ignores the caps), kept within the caps, or relaxed (taken to fill up). */
  diversity: z.enum(['pinned', 'kept', 'relaxed']),
  /** §8.8.5 why this variant is shown. */
  variant_choice: z.enum(['relation', 'anchor_match', 'default', 'first_available']),
});

export const placementPreview = registry.define({
  name: 'placement.preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview a recommendation placement',
  summary:
    'Runs a placement (its row, or the built-in default of its key) for a product or cart context in a channel, like `recommendations.get` but never cached, and explains it: per item the per-source signals, base and final score, boosts, the filters passed, the diversity decision and the variant choice; `filtered_out` lists the candidates left out with the reason (excluded, anchor, in_cart, substitute_in_cart, not_visible, not_available_yet, gift_card, product_kind, out_of_stock, price_band, absolute_price, min_rating, diversity); `steps` says what each strategy step contributed. `strategy`, `filters`, `diversity`, `relation_types`, `min_items` and `max_items` override the stored placement for an unsaved edit; `ab_variant` runs one variant of the stored experiment (its strategy and max_items) whatever the experiment status.',
  input: z.object({
    placement: z.string().regex(/^[a-z0-9_]{2,64}$/),
    channel_id: z.string().min(1).max(100),
    locale: z.string().min(2).max(35).optional(),
    context: ContextInput,
    limit: z.number().int().min(1).max(MAX_RECOMMENDATIONS).optional(),
    explain: z.boolean().default(true),
    ab_variant: z.string().regex(AB_VARIANT_KEY).optional(),
    relation_types: z.array(z.enum(RELATION_TYPE_VALUES)).max(20).optional(),
    strategy: Json.optional(),
    filters: Json.optional(),
    diversity: Json.optional(),
    min_items: z.number().int().min(0).max(MAX_RECOMMENDATIONS).optional(),
    max_items: z.number().int().min(1).max(MAX_RECOMMENDATIONS).optional(),
  }),
  output: RecommendationResponseSchema.extend({
    items: z.array(
      RecommendationItemSchema.extend({ explain: RecommendationExplainSchema.nullable() }),
    ),
    filtered_out: z.array(
      z.object({
        product_id: z.string(),
        reason: z.enum(RECOMMENDATION_FILTER_REASON_VALUES),
        relation_ids: z.array(z.string()),
      }),
    ),
    steps: z.array(
      z.object({
        source: z.enum(RECOMMENDATION_SOURCE_VALUES),
        weight: z.number(),
        candidates: z.number().int(),
        skipped: z
          .enum([
            'fallback_not_needed',
            'chain_filled',
            'source_not_available',
            'no_gap',
            'no_customer',
          ])
          .nullable(),
      }),
    ),
  }),
  permissions: ['merchandising:read'],
});
