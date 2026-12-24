// F11 §8.10.7 / §12.5 the "Create bundle offer from relations" wizard (slice F11.15): partners
// from the relation graph with their evidence, the reward preview table and the submit that
// creates the F13 `bundle` promotion (also the MCP composite
// `merchandising_create_bundle_offer_from_relations`, §9.3). Handlers:
// apps/api/src/merchandising/bundle-offer.handlers.ts.
import { z } from 'zod';
import { PromotionSchema } from './discounts.js';
import { RELATION_TYPE_VALUES } from './merchandising-relation.js';
import { registry } from './registry.js';

const Ref = z.string().min(1).max(300);
const Amount = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Money = z.object({ amount: z.string(), currency: z.string() });

/** §8.10.7 step 2: relation types a wizard reads partners from by default. */
export const BUNDLE_OFFER_RELATION_TYPES = [
  'complementary',
  'accessory',
  'frequently_bought_together',
] as const;
/** §12.5: up to 4 groups in all, the anchor group included. */
export const MAX_BUNDLE_OFFER_PARTNER_GROUPS = 3;
/** §8.10.7 step 5: the placements a wizard offer is meant for. */
export const BUNDLE_OFFER_PLACEMENTS = ['pdp_bundle_offer', 'pdp_fbt', 'cart_fbt'] as const;

/** Step 1: the anchor group — one product, a category (with its subcategories) or a collection. */
export const BundleOfferAnchorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('product'), product_id: Ref }),
  z.object({ kind: z.literal('category'), category_id: Ref }),
  z.object({ kind: z.literal('collection'), collection_id: Ref }),
]);
export type BundleOfferAnchor = z.output<typeof BundleOfferAnchorSchema>;

/** Step 2: a partner group — specific products, or a whole category (with subcategories). */
export const BundleOfferGroupSchema = z
  .object({
    label: z.string().min(1).max(80).optional(),
    product_ids: z.array(Ref).min(1).max(100).optional(),
    category_id: Ref.optional(),
  })
  .refine((group) => (group.product_ids === undefined) !== (group.category_id === undefined), {
    error: 'product_ids_or_category_id',
  });
export type BundleOfferGroup = z.output<typeof BundleOfferGroupSchema>;

/**
 * Step 3: % off all items (roles both), % off the partner items only (anchor qualifier, partners
 * reward) or a fixed price for the bundle per channel.
 */
export const BundleOfferRewardSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('percent_all'), percent: z.number().gt(0).max(100) }),
  z.object({ kind: z.literal('percent_partner'), percent: z.number().gt(0).max(100) }),
  z.object({
    kind: z.literal('fixed_price'),
    prices: z
      .array(z.object({ channel_id: Ref, amount: Amount }))
      .min(1)
      .max(50),
  }),
]);
export type BundleOfferReward = z.output<typeof BundleOfferRewardSchema>;

const RelationTypes = z
  .array(z.enum(RELATION_TYPE_VALUES))
  .min(1)
  .max(10)
  .default([...BUNDLE_OFFER_RELATION_TYPES]);

const Evidence = {
  /** Co-purchase confidence anchor → partner (orders with both / orders with the anchor). */
  attach_rate: z.number().nullable(),
  lift: z.number().nullable(),
  /** Orders with both (co-purchase mining, F11.6). */
  co_orders: z.number().int().nullable(),
};

export const merchandisingBundleOfferPartners = registry.define({
  name: 'merchandising.bundle_offer_partners',
  surface: 'admin',
  kind: 'read_action',
  title: 'Bundle offer partners from relations',
  summary:
    'Step 2 of the "Create bundle offer" wizard: the active relations (complementary, accessory, frequently bought together by default) from the anchor — one product, a category with its subcategories or a collection — grouped by the target\'s primary category, with the count of relations and products and the co-purchase evidence (attach rate, lift, orders with both) per group and per product. Groups are ordered by relations, then attach rate.',
  input: z.object({
    anchor: BundleOfferAnchorSchema,
    relation_types: RelationTypes,
    products_per_group: z.number().int().min(1).max(50).default(10),
  }),
  output: z.object({
    anchor_product_count: z.number().int(),
    /** The anchor category or collection had more products than were scanned. */
    truncated: z.boolean(),
    groups: z.array(
      z.object({
        category_id: z.string().nullable(),
        relation_count: z.number().int(),
        product_count: z.number().int(),
        ...Evidence,
        products: z.array(
          z.object({
            product_id: z.string(),
            name: z.string(),
            relation_ids: z.array(z.string()),
            relation_types: z.array(z.enum(RELATION_TYPE_VALUES)),
            score: z.number(),
            ...Evidence,
          }),
        ),
      }),
    ),
  }),
  permissions: ['merchandising:read'],
  http: { method: 'POST', path: '/merchandising/bundle-offer/partners' },
});

export const merchandisingBundleOfferPreview = registry.define({
  name: 'merchandising.bundle_offer_preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview a bundle offer from relations',
  summary:
    'Step 3 of the "Create bundle offer" wizard: for the top 5 anchor and partner combinations (by relation score, co-purchase first) the items total, the discount of the reward, the new total and the savings in the channel, at the variants\' listing prices. Warnings: `no_price` (a product has no price in the channel), `no_discount` (the fixed bundle price is not below the items total). The margin after discount needs the cost and is null.',
  input: z.object({
    anchor: BundleOfferAnchorSchema,
    groups: z.array(BundleOfferGroupSchema).min(1).max(MAX_BUNDLE_OFFER_PARTNER_GROUPS),
    reward: BundleOfferRewardSchema,
    channel_id: Ref,
    relation_types: RelationTypes,
  }),
  output: z.object({
    currency: z.string(),
    combinations: z.array(
      z.object({
        items: z.array(
          z.object({
            product_id: z.string(),
            name: z.string(),
            variant_id: z.string().nullable(),
            role: z.enum(['anchor', 'partner']),
            unit_price: Money.nullable(),
          }),
        ),
        items_total: Money.nullable(),
        discount: Money.nullable(),
        total: Money.nullable(),
        savings_percent: z.number().nullable(),
        margin_after_discount: Money.nullable(),
        warnings: z.array(z.enum(['no_price', 'no_discount'])),
      }),
    ),
  }),
  permissions: ['merchandising:read'],
  http: { method: 'POST', path: '/merchandising/bundle-offer/preview' },
});

export const merchandisingCreateBundleOfferFromRelations = registry.define({
  name: 'merchandising.create_bundle_offer_from_relations',
  surface: 'admin',
  kind: 'action',
  title: 'Create a bundle offer from relations',
  summary:
    'The "Create bundle offer" wizard in one call (§8.10.7): creates an F13 promotion of type `bundle` with one group for the anchor (product, category with subcategories, or collection) and one per partner group (products or a category), each quantity 1. Reward `percent_all` (roles both, template bundle_percent), `percent_partner` (anchor qualifier, partners reward) or `fixed_price` per channel (template bundle_fixed_price). Defaults protect sale items: does not combine with catalogue promotions unless `combines_with_catalogue`. `metadata.created_from` records `module: "F11"`, the anchor, the relation ids and the placements. A draft unless `activate` (needs discounts:publish); review the draft, then `promotion_activate`.',
  input: z.object({
    name: z.string().min(1).max(250),
    anchor: BundleOfferAnchorSchema,
    anchor_label: z.string().min(1).max(80).optional(),
    groups: z.array(BundleOfferGroupSchema).min(1).max(MAX_BUNDLE_OFFER_PARTNER_GROUPS),
    reward: BundleOfferRewardSchema,
    /** Channels of a percentage reward; a fixed price names its channels in `reward.prices`. */
    channel_ids: z.array(Ref).max(50).default([]),
    starts_at: z.iso.datetime().nullable().optional(),
    ends_at: z.iso.datetime().nullable().optional(),
    max_applications_per_order: z.number().int().min(1).nullable().optional(),
    budget_amounts: z.record(z.string(), Amount).optional(),
    combines_with_catalogue: z.boolean().default(false),
    storefront_label: z.string().min(1).max(60).optional(),
    placements: z
      .array(z.enum(BUNDLE_OFFER_PLACEMENTS))
      .max(BUNDLE_OFFER_PLACEMENTS.length)
      .default(['pdp_bundle_offer', 'cart_fbt']),
    relation_types: RelationTypes,
    activate: z.boolean().default(false),
  }),
  output: z.object({
    promotion: PromotionSchema,
    relation_ids: z.array(z.string()),
  }),
  permissions: ['merchandising:write', 'discounts:write'],
  idempotent: false,
  http: { method: 'POST', path: '/merchandising/bundle-offer' },
});
