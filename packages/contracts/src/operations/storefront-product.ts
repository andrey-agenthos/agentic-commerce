// F07 §9.5 Storefront operations (slice F07.7): products, variants and availability for a channel.
// Handlers: apps/api/src/products/storefront.ts. Never returns drafts, archived or deleted
// products, unpublished listings, `cost`, `private_metadata` or any internal field.
import { z } from 'zod';
import { listOutput } from '../list.js';
import { ProductCatalogFilterSchema } from './product-catalog.js';
import { registry } from './registry.js';
import { StorefrontBrandSummarySchema, StorefrontBreadcrumbSchema } from './storefront-refs.js';

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };

const Decimal = z.string().regex(/^\d+(\.\d+)?$/, 'decimal');
const Json = z.record(z.string(), z.unknown());

/** An amount with the decimals of its currency. */
export const StorefrontMoneySchema = z.object({ amount: z.string(), currency: z.string() });

/** `availability` of a product in a channel: it is visible, and buyable from `available_for_purchase_at`. */
export const STOREFRONT_AVAILABILITY = ['available', 'coming_soon'] as const;

export const StorefrontPricingRangeSchema = z.object({
  min: StorefrontMoneySchema.nullable(),
  max: StorefrontMoneySchema.nullable(),
  discounted_min: StorefrontMoneySchema.nullable(),
  discounted_max: StorefrontMoneySchema.nullable(),
  /**
   * The old price a list card strikes through (B1A.20): the compare-at price of the variant with
   * the lowest effective price, when higher than that price; else null.
   */
  compare_at_min: StorefrontMoneySchema.nullable().optional(),
  is_on_sale: z.boolean(),
});

/** §8.8 price block of one variant in the channel. */
export const StorefrontPricingSchema = z.object({
  channel: z.string(),
  price: StorefrontMoneySchema.nullable(),
  discounted_price: StorefrontMoneySchema.nullable(),
  /** Shown only when higher than the price. */
  compare_at: StorefrontMoneySchema.nullable(),
  /** EU Omnibus reference price: only in a price reduction, with `omnibus_mode = eu`, never for gift cards. */
  prior_price: StorefrontMoneySchema.nullable(),
  is_on_sale: z.boolean(),
  /** Set when a promotion (discounted price) is in force; `promotion_name` arrives with F13. */
  discount: z
    .object({
      amount: z.string(),
      percent: z.string(),
      promotion_name: z.string().nullable(),
    })
    .nullable(),
  reduction_started_at: z.iso.datetime().nullable(),
  /** From F12 `channel_tax_config`; null until the tax module reports it. */
  price_includes_tax: z.boolean().nullable(),
});

export const StorefrontImageSchema = z.object({ url: z.string(), alt: z.string().nullable() });

export const StorefrontMediaSchema = z.object({
  id: z.string(),
  role: z.enum(['gallery', 'thumbnail', 'hero', 'swatch', 'size_chart', 'video', 'model_3d']),
  type: z.string(),
  url: z.string(),
  alt: z.string().nullable(),
  caption: z.string().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  renditions: z.record(z.string(), z.string()),
});

export const StorefrontProductTypeSchema = z.object({
  slug: z.string(),
  kind: z.enum(['standard', 'gift_card', 'bundle', 'digital', 'service']),
  has_variants: z.boolean(),
});

const Rating = z.object({ average: z.string().nullable(), count: z.number().int() });

/** One row of `storefront_product.list`. */
export const StorefrontProductSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  short_description: z.string().nullable(),
  product_type: StorefrontProductTypeSchema,
  /**
   * The primary category in the request locale; null when the product has none or it is not
   * visible on the storefront (hidden, or in a hidden branch).
   */
  category: StorefrontBreadcrumbSchema.nullable(),
  /** The brand in the request locale; null when the product has none or it is hidden. */
  brand: StorefrontBrandSummarySchema.nullable(),
  thumbnail: StorefrontImageSchema.nullable(),
  pricing_range: StorefrontPricingRangeSchema,
  availability: z.enum(STOREFRONT_AVAILABILITY),
  available_for_purchase_at: z.iso.datetime().nullable(),
  rating: Rating,
  metadata: Json,
  updated_at: z.iso.datetime(),
  /** Set only when true: hidden from search engines. */
  noindex: z.boolean().optional(),
  /** Set only when the product has its own canonical URL. */
  canonical_url: z.string().optional(),
});
export type StorefrontProductSummary = z.infer<typeof StorefrontProductSummarySchema>;

export const StorefrontSelectionAttributeSchema = z.object({
  slug: z.string(),
  name: z.string(),
  input_type: z.string(),
  /** From F06 `selection_display`. */
  display: z.string(),
  values: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      swatch_hex: z.string().nullable(),
      /** At least one purchasable variant has this value. */
      available: z.boolean(),
    }),
  ),
});

export const StorefrontAttributeSchema = z.object({
  attribute: z.object({
    slug: z.string(),
    name: z.string(),
    input_type: z.string(),
    group: z.string().nullable(),
    unit: z.string().nullable().optional(),
    help_text: z.string().nullable().optional(),
    is_variant_selection: z.boolean().optional(),
    selection_display: z.string().nullable().optional(),
    required: z.boolean().optional(),
    /** B1A.4: a key specification of the product type (at most six, in type order). */
    key_spec: z.boolean().optional(),
    /** B1A.4: shown as a chip or flag. */
    badge: z.boolean().optional(),
  }),
  /** `slug` and `name`, plus the fields of the input type (F06 §9.1): `swatch`, `numeric`, `date`, … */
  values: z.array(
    z.object({ slug: z.string().nullable(), name: z.string() }).catchall(z.unknown()),
  ),
  /** The values as a person reads them in the locale (F06 §9.1). */
  display_value: z.string().optional(),
});

export const UNPURCHASABLE_REASONS = [
  'product_not_visible',
  'not_yet_available',
  'variant_deleted',
  'variant_not_in_channel',
  'no_price',
  'disabled',
  'custom_amount_bounds_missing',
] as const;

/** F10 §8.18, §9.10: what a shopper sees of the stock of a variant, shaped by `stock_display_mode`. */
export const STOREFRONT_STOCK_STATUS = [
  'in_stock',
  'low_stock',
  'out_of_stock',
  'backorder',
  'preorder',
  'not_tracked',
] as const;
export const StorefrontStockSchema = z.object({
  stock_status: z.enum(STOREFRONT_STOCK_STATUS),
  is_available: z.boolean(),
  /** Exact quantity (at most 9999) per the display mode; null when hidden or not limited. */
  quantity_available: z.number().int().nullable(),
  is_low_stock: z.boolean(),
  /** The most one checkout may hold: the variant's per-order maximum and, in `exact` mode, the stock. */
  max_quantity_per_checkout: z.number().int().nullable(),
  preorder: z
    .object({ end_at: z.iso.datetime().nullable(), remaining: z.number().int().nullable() })
    .nullable(),
  backorder: z.boolean(),
});
export type StorefrontStock = z.infer<typeof StorefrontStockSchema>;

export const StorefrontVariantSchema = z.object({
  id: z.string(),
  sku: z.string().nullable(),
  name: z.string(),
  is_default: z.boolean(),
  /** Attribute slug to value slug for the selection attributes of the product type. */
  selection: z.record(z.string(), z.string()),
  attributes: z.array(StorefrontAttributeSchema),
  media_ids: z.array(z.string()),
  pricing: StorefrontPricingSchema,
  purchasable: z.boolean(),
  unpurchasable_reason: z.enum(UNPURCHASABLE_REASONS).nullable(),
  /** From F10; null while F10 is not built and for variants that do not track inventory. */
  quantity_available: z.number().int().nullable(),
  /** From F10 (§9.10); null while the availability engine has no answer for the variant. */
  availability: StorefrontStockSchema.nullable(),
  is_preorder: z.boolean(),
  quantity_limits: z.object({
    min: z.number().int(),
    max: z.number().int().nullable(),
    increment: z.number().int(),
  }),
  gtin: z.string().nullable(),
  weight: z.object({ value: z.string(), unit: z.string() }).nullable(),
  /**
   * An open-amount gift card variant (F07 §8.15): the bounds of its channel listing for the amount
   * the shopper enters (`metadata.gift_card.amount`, F13 §28); null for any other variant.
   */
  open_amount: z.object({ min: z.string(), max: z.string(), currency: z.string() }).nullable(),
});
export type StorefrontVariant = z.infer<typeof StorefrontVariantSchema>;

export const StorefrontProductSchema = StorefrontProductSummarySchema.extend({
  description: Json.nullable(),
  tags: z.array(z.object({ name: z.string(), slug: z.string() })),
  collections: z.array(z.object({ name: z.string(), slug: z.string() })),
  attributes: z.array(StorefrontAttributeSchema),
  /** Present with `group_by: attribute_group`: the attributes by group, ungrouped last (F06 §9.1). */
  attribute_groups: z
    .array(
      z.object({
        group: z
          .object({ slug: z.string(), name: z.string(), description: z.string().nullable() })
          .nullable(),
        attributes: z.array(StorefrontAttributeSchema),
      }),
    )
    .optional(),
  media: z.array(StorefrontMediaSchema),
  selection_attributes: z.array(StorefrontSelectionAttributeSchema),
  variants: z.array(StorefrontVariantSchema),
  seo: z.object({
    title: z.string(),
    description: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
    og_image: z.string().nullable(),
    alternates: z.array(z.object({ locale: z.string(), url: z.string() })),
  }),
  /** The locale the texts are in. */
  locale: z.string(),
});
export type StorefrontProduct = z.infer<typeof StorefrontProductSchema>;

const ChannelInput = z.string().min(1).max(100).optional();
const LocaleInput = z.string().min(2).max(35).optional();

export const storefrontProductGet = registry.define({
  name: 'storefront_product.get',
  surface: 'storefront',
  kind: 'get',
  title: 'Get a product',
  summary:
    'A product with its variants, media, pricing and availability in a channel. `id` is the product id or its slug (a localized slug with `locale`); `ext:` references are not accepted. A product that is not visible in the channel is NOT_FOUND. `channel` is required unless the key is limited to one channel.',
  input: z.object({
    id: z.string().min(1).max(300),
    channel: ChannelInput,
    locale: LocaleInput,
    group_by: z.enum(['attribute_group']).optional(),
    unit_system: z.enum(['metric', 'imperial']).optional(),
  }),
  output: StorefrontProductSchema,
  http: { path: '/product/{id}' },
  channelScoped: true,
  ...STOREFRONT,
});

/** The `filter` of `storefront_product.list` (§9.5). Unknown keys are refused. */
export const StorefrontProductFilterSchema = z
  .object({
    ids: z.array(z.string().min(1).max(100)).min(1).max(100).optional(),
    slugs: z.array(z.string().min(1).max(255)).min(1).max(100).optional(),
    categories: z
      .object({
        ids: z.array(z.string().min(1).max(100)).min(1).max(100),
        include_descendants: z.boolean().default(true),
      })
      .optional(),
    product_types: z.array(z.string().min(1).max(100)).min(1).max(100).optional(),
    price: z.object({ gte: Decimal.optional(), lte: Decimal.optional() }).optional(),
    on_sale: z.boolean().optional(),
    in_stock: z.boolean().optional(),
    attributes: ProductCatalogFilterSchema.shape.attributes,
    rating_gte: Decimal.optional(),
    kinds: z
      .array(z.enum(['standard', 'gift_card', 'bundle', 'digital', 'service']))
      .min(1)
      .optional(),
  })
  .strict();
export type StorefrontProductFilter = z.infer<typeof StorefrontProductFilterSchema>;

export const STOREFRONT_PRODUCT_SORTS = [
  'relevance',
  'name',
  'price',
  'newest',
  'rating',
  'best_selling',
  'discount',
] as const;

export const storefrontProductList = registry.define({
  name: 'storefront_product.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List products',
  summary:
    'Products visible in a channel and shown in listings. `filter` (an object, or JSON text in a GET query) takes ids, slugs, categories, product_types, price, on_sale, in_stock, attributes, rating_gte and kinds; ids and slugs also return products hidden from listings. `sort` is relevance (with `search`), name, price, newest, rating, best_selling (units sold in the channel in the last 30 days, then newest) or discount (the largest percentage off of a variant against its price or higher compare-at price, then newest); `direction` overrides the default of each.',
  input: z.object({
    channel: ChannelInput,
    locale: LocaleInput,
    first: z.coerce.number().int().min(1).max(100).default(24),
    after: z.string().min(1).max(2048).optional(),
    filter: z.union([Json, z.string().max(8192)]).optional(),
    search: z.string().min(1).max(200).optional(),
    sort: z.enum(STOREFRONT_PRODUCT_SORTS).optional(),
    direction: z.enum(['asc', 'desc']).optional(),
  }),
  output: listOutput(StorefrontProductSummarySchema),
  http: { path: '/product' },
  channelScoped: true,
  ...STOREFRONT,
});

export const StorefrontVariantDetailSchema = StorefrontVariantSchema.extend({
  product: StorefrontProductSummarySchema,
  media: z.array(StorefrontMediaSchema),
});

export const storefrontVariantGet = registry.define({
  name: 'storefront_variant.get',
  surface: 'storefront',
  kind: 'get',
  title: 'Get a variant',
  summary:
    'A variant (by id or SKU) with its price and purchasability in a channel, and a summary of its product. NOT_FOUND when the product is not visible in the channel or the variant has no listing there.',
  input: z.object({ id: z.string().min(1).max(300), channel: ChannelInput, locale: LocaleInput }),
  output: StorefrontVariantDetailSchema,
  http: { path: '/variant/{id}' },
  channelScoped: true,
  ...STOREFRONT,
});

export const StorefrontAvailabilitySchema = z.object({
  product: z.string(),
  channel: z.string(),
  availability: z.enum(STOREFRONT_AVAILABILITY),
  variants: z.array(
    z.object({
      id: z.string(),
      sku: z.string().nullable(),
      purchasable: z.boolean(),
      reason: z.enum(UNPURCHASABLE_REASONS).nullable(),
      quantity_available: z.number().int().nullable(),
      availability: StorefrontStockSchema.nullable(),
      is_preorder: z.boolean(),
      ships_on: z.string().nullable(),
    }),
  ),
});

export const storefrontProductAvailability = registry.define({
  name: 'storefront_product.availability',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Product availability',
  summary:
    'Per variant: whether it can be bought now and why not, the quantity in stock (F10), pre-order state and ship date. Not cached for long: use it next to a cached product.',
  input: z.object({
    id: z.string().min(1).max(300),
    channel: ChannelInput,
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
  }),
  output: StorefrontAvailabilitySchema,
  http: { method: 'GET', path: '/product/{id}/availability' },
  channelScoped: true,
  ...STOREFRONT,
});
