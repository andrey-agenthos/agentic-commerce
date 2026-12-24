// F07 §9 products and variants (slice F07.1: core). Handlers: apps/api/src/products.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { AssignedAttributeSchema } from './attribute-output.js';
import { registry } from './registry.js';

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `prd_…`, `slug:<slug>` or `ext:<external_reference>`. */
const ProductReference = z.string().min(1).max(300);
/** `var_…`, `sku:<sku>` or `ext:<external_reference>`. */
const VariantReference = z.string().min(1).max(300);
/** A decimal string such as `"1.250"` (never a JSON number, 01 §6). */
const Decimal = z.string().regex(/^\d+(\.\d+)?$/, 'decimal');

export const WEIGHT_INPUT_UNITS = ['g', 'kg', 'lb', 'oz'] as const;
export const DIMENSION_INPUT_UNITS = ['mm', 'cm', 'm', 'in', 'ft'] as const;
export const PRODUCT_STATUS_VALUES = ['draft', 'active', 'archived'] as const;
export const GTIN_FORMAT_VALUES = ['gtin_8', 'upc_a', 'ean_13', 'gtin_14'] as const;

/** Variants per `product.create` call and per product (F07 §14.1). */
export const MAX_VARIANTS_PER_CREATE = 100;
export const MAX_VARIANTS_PER_PRODUCT = 2000;
/** Days a soft-deleted product can be restored (BR-F07-49). */
export const PRODUCT_RESTORE_DAYS = 30;

export const WeightInput = z.object({
  value: Decimal,
  unit: z.enum(WEIGHT_INPUT_UNITS),
});
export const DimensionsInput = z.object({
  length: Decimal.optional(),
  width: Decimal.optional(),
  height: Decimal.optional(),
  unit: z.enum(DIMENSION_INPUT_UNITS),
});
export const QuantityLimitsInput = z.object({
  min_per_order: z.number().int().min(1).optional(),
  max_per_order: Nullable(z.number().int().min(1)),
  increment: z.number().int().min(1).optional(),
  max_per_customer: Nullable(z.number().int().min(1)),
});
export const PreorderInput = z.object({
  enabled: z.boolean().optional(),
  end_at: Nullable(z.iso.datetime({ offset: true })),
  global_threshold: Nullable(z.number().int().min(0)),
  ships_on: Nullable(z.iso.date()),
});
export const SeoInput = z.object({
  title: Nullable(z.string().max(70)),
  description: Nullable(z.string().max(300)),
  keywords: z.array(z.string().min(1).max(64)).max(20).optional(),
  og_image: Nullable(z.string().max(100)),
  canonical_url: Nullable(z.url().max(2048)),
  noindex: z.boolean().optional(),
  structured_data_overrides: Json.optional(),
});

export const ProductWarningSchema = z.object({
  code: z.string(),
  field: z.string().optional(),
  details: Json.optional(),
});
export type ProductWarning = z.infer<typeof ProductWarningSchema>;

/**
 * One attribute assignment (F06 §8.1): `attribute` plus the single value key of its input type
 * (`dropdown`, `numeric`, …). The assignment service validates the rest.
 */
export const AttributeEntrySchema = z
  .object({ attribute: z.string().min(1).max(300) })
  .catchall(z.unknown());
const AttributeEntries = z.array(AttributeEntrySchema).max(200).optional();

// ---------------------------------------------------------------------------------------------
// Channel listings (F07.3)

const IsoDateTime = z.iso.datetime({ offset: true });
export const LISTING_AVAILABILITY_VALUES = [
  'hidden',
  'scheduled',
  'coming_soon',
  'available',
  'expired',
] as const;
export const UNPURCHASABLE_REASON_VALUES = [
  'product_not_visible',
  'not_yet_available',
  'variant_deleted',
  'variant_not_in_channel',
  'no_price',
  'disabled',
  'custom_amount_bounds_missing',
] as const;

export const ProductChannelListingInputSchema = z.object({
  channel: z.string().min(1).max(100),
  is_published: z.boolean().optional(),
  published_at: Nullable(IsoDateTime),
  unpublish_at: Nullable(IsoDateTime),
  visible_in_listings: z.boolean().optional(),
  available_for_purchase_at: Nullable(IsoDateTime),
});
export const VariantChannelListingInputSchema = z.object({
  channel: z.string().min(1).max(100),
  /** Must equal the currency of the channel; checked so a wrong guess is an error, not a conversion. */
  currency: z.string().length(3).optional(),
  price: Nullable(Decimal),
  compare_at: Nullable(Decimal),
  cost: Nullable(Decimal),
  /** Read-only: promotions write it (BR-F07-36), so sending it is a `READ_ONLY_FIELD` error. */
  discounted_price: z.unknown().optional(),
  is_available_for_purchase: z.boolean().optional(),
  preorder_quantity_threshold: Nullable(z.number().int().min(0)),
  open_amount_min: Nullable(Decimal),
  open_amount_max: Nullable(Decimal),
});

export const ProductChannelListingSchema = z.object({
  id: z.string(),
  channel: z.string(),
  is_published: z.boolean(),
  published_at: z.iso.datetime().nullable(),
  unpublish_at: z.iso.datetime().nullable(),
  visible_in_listings: z.boolean(),
  available_for_purchase_at: z.iso.datetime().nullable(),
  is_visible: z.boolean(),
  availability: z.enum(LISTING_AVAILABILITY_VALUES),
  currency: z.string(),
  price_min: z.string().nullable(),
  price_max: z.string().nullable(),
  discounted_price_min: z.string().nullable(),
  discounted_price_max: z.string().nullable(),
  is_on_sale: z.boolean(),
  price_caches_updated_at: z.iso.datetime().nullable(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ProductChannelListing = z.infer<typeof ProductChannelListingSchema>;

export const VariantChannelListingSchema = z.object({
  id: z.string(),
  channel: z.string(),
  currency: z.string(),
  price: z.string().nullable(),
  compare_at: z.string().nullable(),
  /** Absent without `products:read_cost`. */
  cost: z.string().nullable().optional(),
  discounted_price: z.string().nullable(),
  effective_price: z.string().nullable(),
  /** EU Omnibus reference price of a running reduction (§8.6): the override, else the computed one. */
  prior_price: z.string().nullable(),
  reduction_started_at: z.iso.datetime().nullable(),
  is_available_for_purchase: z.boolean(),
  preorder_quantity_threshold: z.number().int().nullable(),
  open_amount_min: z.string().nullable(),
  open_amount_max: z.string().nullable(),
  purchasable: z.boolean(),
  unpurchasable_reason: z.enum(UNPURCHASABLE_REASON_VALUES).nullable(),
  price_updated_at: z.iso.datetime().nullable(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type VariantChannelListing = z.infer<typeof VariantChannelListingSchema>;

// ---------------------------------------------------------------------------------------------
// Media (F07 §5.8–5.10)

export const MEDIA_ROLE_VALUES = [
  'gallery',
  'thumbnail',
  'hero',
  'swatch',
  'size_chart',
  'video',
  'model_3d',
] as const;
/** Media of one product, and of one variant (BR-F07-41). */
export const MAX_MEDIA_PER_PRODUCT = 250;
export const MAX_MEDIA_PER_VARIANT = 50;

export const ProductMediaTranslationInputSchema = z.object({
  locale: z.string().min(2).max(35),
  alt: Nullable(z.string().max(250)),
  caption: Nullable(z.string().max(500)),
  status: z.enum(['draft', 'published']).optional(),
  translated_by: z.enum(['human', 'machine']).optional(),
});

export const ProductMediaInputSchema = z.object({
  /** Public id of an asset of the library (`ast_…`), ready to use. */
  asset: z.string().min(1).max(100),
  role: z.enum(MEDIA_ROLE_VALUES).optional(),
  alt: Nullable(z.string().max(250)),
  caption: Nullable(z.string().max(500)),
  /** Position in the product's media; the media goes last when omitted. */
  sort_order: z.number().int().min(0).optional(),
  is_hidden_from_gallery: z.boolean().optional(),
  /** Variants (ids, `sku:…` or `ext:…`) that also show this media. */
  variants: z.array(z.string().min(1).max(300)).max(MAX_VARIANTS_PER_PRODUCT).optional(),
});

export const ProductMediaSchema = z.object({
  id: z.string(),
  asset: z.string(),
  role: z.enum(MEDIA_ROLE_VALUES),
  sort_order: z.number().int(),
  alt: z.string().nullable(),
  caption: z.string().nullable(),
  is_hidden_from_gallery: z.boolean(),
  /** What the asset is (`image`, `video`, …), absent when the asset is gone. */
  asset_kind: z.string().nullable(),
  /** The asset was moved to the trash: the dashboard shows a placeholder (EC-11). */
  is_asset_missing: z.boolean(),
  translations: z.array(
    z.object({
      locale: z.string(),
      alt: z.string().nullable(),
      caption: z.string().nullable(),
      status: z.enum(['draft', 'published']),
      translated_by: z.enum(['human', 'machine']),
    }),
  ),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ProductMedia = z.infer<typeof ProductMediaSchema>;

// ---------------------------------------------------------------------------------------------
// Variant

const variantFields = {
  /** Values of the variant attributes of the type (replace semantics per attribute, BR-F06-32). */
  attributes: AttributeEntries,
  /** Prices and availability per channel; the product must be listed in each channel (BR-F07-16). */
  channel_listings: z.array(VariantChannelListingInputSchema).max(50).optional(),
  sku: Nullable(z.string().max(64)),
  name: Nullable(z.string().max(250)),
  gtin: Nullable(z.string().max(32)),
  isbn: Nullable(z.string().max(32)),
  mpn: Nullable(z.string().max(70)),
  weight: Nullable(WeightInput),
  dimensions: Nullable(DimensionsInput),
  track_inventory: z.boolean().optional(),
  quantity_limits: QuantityLimitsInput.optional(),
  preorder: PreorderInput.optional(),
  is_shipping_required: Nullable(z.boolean()),
  is_open_amount: z.boolean().optional(),
  external_reference: Nullable(z.string().min(1).max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

/** Variants cannot have variants (BR-F07-05): the key is declared only to be refused. */
const noNestedVariants = z.never().optional();

export const VariantInputSchema = z.object({
  ...variantFields,
  variants: noNestedVariants,
});

export const VariantSchema = z.object({
  id: z.string(),
  product_id: z.string(),
  sku: z.string().nullable(),
  name: z.string().nullable(),
  /** The name shown to people: the explicit one, or the product name for a single-variant product (§8.5). */
  display_name: z.string(),
  sort_order: z.number().int(),
  is_default: z.boolean(),
  selection_signature: z.string().nullable(),
  gtin: z.string().nullable(),
  gtin_format: z.enum(GTIN_FORMAT_VALUES).nullable(),
  isbn: z.string().nullable(),
  isbn13: z.string().nullable(),
  mpn: z.string().nullable(),
  weight_grams: z.string().nullable(),
  effective_weight_grams: z.string(),
  dimensions_mm: z.object({
    length: z.string().nullable(),
    width: z.string().nullable(),
    height: z.string().nullable(),
  }),
  track_inventory: z.boolean(),
  quantity_limits: z.object({
    min_per_order: z.number().int(),
    max_per_order: z.number().int().nullable(),
    increment: z.number().int(),
    max_per_customer: z.number().int().nullable(),
  }),
  preorder: z.object({
    enabled: z.boolean(),
    end_at: z.iso.datetime().nullable(),
    global_threshold: z.number().int().nullable(),
    ships_on: z.string().nullable(),
  }),
  is_shipping_required: z.boolean().nullable(),
  is_open_amount: z.boolean(),
  external_reference: z.string().nullable(),
  deleted_at: z.iso.datetime().nullable(),
  /** What the variant holds, options included, in type order (F06 §9.1); empty attributes are left out. */
  attributes: z.array(AssignedAttributeSchema),
  channel_listings: z.array(VariantChannelListingSchema),
  /** Product media shown for this variant, in order (BR-F07-44); empty means the product gallery. */
  media: z.array(z.string()),
  /** Asset of the first image of `media`, else of the product (BR-F07-43). */
  thumbnail: z.string().nullable(),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Variant = z.infer<typeof VariantSchema>;

export const VariantResultSchema = VariantSchema.extend({
  warnings: z.array(ProductWarningSchema),
});

// ---------------------------------------------------------------------------------------------
// Product

const productFields = {
  /** Values of the product attributes of the type (replace semantics per attribute, BR-F06-32). */
  attributes: AttributeEntries,
  name: z.string().min(1).max(250).optional(),
  slug: z.string().min(1).max(255).optional(),
  short_description: Nullable(z.string().max(500)),
  /** A rich text document (01 §5), `product.description` policy. */
  description: Nullable(Json),
  primary_category: Nullable(z.string().max(100)),
  brand: Nullable(z.string().max(100)),
  tax_class: Nullable(z.string().max(100)),
  weight: Nullable(WeightInput),
  seo: SeoInput.optional(),
  search_keywords: z.array(z.string().min(1).max(64)).max(50).optional(),
  search_boost: z.number().int().min(-10).max(10).optional(),
  is_gift_card_physical: z.boolean().optional(),
  external_reference: Nullable(z.string().min(1).max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

export const ProductTypeSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['standard', 'gift_card', 'bundle', 'digital', 'service']),
  has_variants: z.boolean(),
});

export const ProductSchema = z.object({
  id: z.string(),
  product_type: ProductTypeSummarySchema,
  name: z.string(),
  slug: z.string(),
  description: Json.nullable(),
  description_plaintext: z.string().nullable(),
  short_description: z.string().nullable(),
  status: z.enum(PRODUCT_STATUS_VALUES),
  status_changed_at: z.iso.datetime(),
  primary_category: z.string().nullable(),
  brand: z.string().nullable(),
  tax_class: z.string().nullable(),
  default_variant_id: z.string().nullable(),
  weight_grams: z.string().nullable(),
  /** `weight_grams` in the store's weight unit (BR-F07-25). */
  weight_display: z.object({ value: z.string(), unit: z.enum(WEIGHT_INPUT_UNITS) }).nullable(),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    keywords: z.array(z.string()),
    og_image: z.string().nullable(),
    canonical_url: z.string().nullable(),
    noindex: z.boolean(),
    structured_data_overrides: Json,
  }),
  search_keywords: z.array(z.string()),
  search_boost: z.number().int(),
  rating: z.object({ average: z.string().nullable(), count: z.number().int() }),
  is_gift_card_physical: z.boolean(),
  available_variant_count: z.number().int(),
  missing_required_count: z.number().int(),
  external_reference: z.string().nullable(),
  archived_at: z.iso.datetime().nullable(),
  first_published_at: z.iso.datetime().nullable(),
  deleted_at: z.iso.datetime().nullable(),
  purge_after: z.iso.datetime().nullable(),
  /** What the product itself holds, in type order (F06 §9.1); empty attributes are left out. */
  attributes: z.array(AssignedAttributeSchema),
  channel_listings: z.array(ProductChannelListingSchema),
  media: z.array(ProductMediaSchema),
  /** Asset of the thumbnail role, else of the first gallery image (BR-F07-43). */
  thumbnail: z.string().nullable(),
  /** The first 100 non-deleted variants in order. */
  variants: z.array(VariantSchema),
  variants_count: z.number().int(),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Product = z.infer<typeof ProductSchema>;

export const ProductResultSchema = ProductSchema.extend({
  warnings: z.array(ProductWarningSchema),
});

// ---------------------------------------------------------------------------------------------
// Product operations

export const productCreate = registry.define({
  name: 'product.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a product',
  summary:
    'Creates a draft product with its variants in one transaction. A product type without variants gets its single default variant automatically; a type with selection attributes needs at least one variant. Products carry no price: prices live on channel listings.',
  input: z.object({
    ...productFields,
    product_type: z.string().min(1).max(300),
    name: z.string().min(1).max(250),
    /** `active` runs the publish gate and needs `products:publish`. */
    status: z.enum(['draft', 'active']).optional(),
    channel_listings: z.array(ProductChannelListingInputSchema).max(50).optional(),
    variants: z.array(VariantInputSchema).max(MAX_VARIANTS_PER_CREATE).optional(),
    /** The position in `variants`, or `sku:<sku>` of one of them; the first by default. */
    default_variant: z.union([z.number().int().min(0), z.string().min(1).max(100)]).optional(),
  }),
  output: ProductResultSchema,
  permissions: ['products:write'],
});

export const productGet = registry.define({
  name: 'product.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a product',
  summary:
    'One product with its first 100 variants, by id, `slug:<slug>` or `ext:<external_reference>`.',
  input: z.object({ id: ProductReference }),
  output: ProductSchema,
  permissions: ['products:read'],
});

export const productUpdate = registry.define({
  name: 'product.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a product',
  summary:
    'Patches the product. The slug only changes when `regenerate_slug` is true or a slug is given. Variants are edited with the variant operations.',
  input: z.object({
    id: ProductReference,
    ...productFields,
    regenerate_slug: z.boolean().optional(),
    channel_listings: z.array(ProductChannelListingInputSchema).max(50).optional(),
    /** `active` runs the publish gate, `draft` takes it offline; both need `products:publish`. Archive with `product.archive`. */
    status: z.enum(['draft', 'active']).optional(),
  }),
  output: ProductResultSchema,
  permissions: ['products:write'],
});

const lifecycle = (name: string, title: string, summary: string) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: ProductReference }),
    output: ProductResultSchema,
    permissions: ['products:publish'],
    idempotent: true,
  });

export const productActivate = lifecycle(
  'product.activate',
  'Activate a product',
  'Moves a draft product to active after the publish gate: name and slug set, every required product attribute filled, a primary category when the store requires one. Idempotent on an active product.',
);
export const productArchive = lifecycle(
  'product.archive',
  'Archive a product',
  'Archives a draft or active product. Listings stay as they are so it can come back, but the product is no longer visible.',
);
export const productUnarchive = lifecycle(
  'product.unarchive',
  'Unarchive a product',
  'Brings an archived product back as a draft.',
);

export const productUpdateChannelListings = registry.define({
  name: 'product.update_channel_listings',
  surface: 'admin',
  kind: 'action',
  title: 'Update the channel listings of a product',
  summary:
    'Adds or changes the product in channels (visibility, schedule, availability) and removes it from others. Publishing needs `products:publish` and runs the publish gate; removing a channel that holds priced variant listings needs `remove_variant_listings`.',
  input: z.object({
    id: ProductReference,
    add_or_update: z.array(ProductChannelListingInputSchema).max(50).optional(),
    remove_channels: z.array(z.string().min(1).max(100)).max(50).optional(),
    remove_variant_listings: z.boolean().optional(),
  }),
  output: ProductResultSchema,
  permissions: ['products:write'],
  idempotent: true,
});

export const variantUpdateChannelListings = registry.define({
  name: 'variant.update_channel_listings',
  surface: 'admin',
  kind: 'action',
  title: 'Update the channel listings of a variant',
  summary:
    'Sets price, compare-at price, cost, availability and open-amount bounds of the variant per channel, and removes it from channels. The product must be listed in the channel. Cost needs `products:read_cost`; making the variant purchasable where the product is visible needs `products:publish`.',
  input: z.object({
    id: VariantReference,
    add_or_update: z.array(VariantChannelListingInputSchema).max(50).optional(),
    remove_channels: z.array(z.string().min(1).max(100)).max(50).optional(),
  }),
  output: VariantResultSchema,
  permissions: ['products:write'],
  idempotent: true,
});

export const variantSetMedia = registry.define({
  name: 'variant.set_media',
  surface: 'admin',
  kind: 'action',
  title: 'Set the media of a variant',
  summary:
    "Replaces the media shown for the variant with the listed product media, in this order. An empty list falls back to the product gallery. The media must belong to the variant's product.",
  input: z.object({
    id: VariantReference,
    product_media_ids: z.array(z.string().min(1).max(100)).max(MAX_MEDIA_PER_PRODUCT),
  }),
  output: VariantResultSchema,
  permissions: ['products:write'],
  idempotent: true,
});

export const productDelete = registry.define({
  name: 'product.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a product',
  summary:
    'Soft-deletes the product and its variants. They can be restored for 30 days; the slug and SKUs are free again immediately.',
  input: z.object({ id: ProductReference }),
  output: z.object({
    id: z.string(),
    deleted_at: z.iso.datetime(),
    purge_after: z.iso.datetime(),
  }),
  permissions: ['products:delete'],
  destructive: true,
});

export const productRestore = registry.define({
  name: 'product.restore',
  surface: 'admin',
  kind: 'action',
  title: 'Restore a deleted product',
  summary:
    'Restores a product deleted less than 30 days ago, as a draft. A slug or SKU taken in the meantime gets a `-restored` suffix and a warning.',
  input: z.object({ id: ProductReference }),
  output: ProductResultSchema,
  permissions: ['products:delete'],
  idempotent: true,
});

export const productSetDefaultVariant = registry.define({
  name: 'product.set_default_variant',
  surface: 'admin',
  kind: 'action',
  title: 'Set the default variant',
  summary: 'Chooses the variant that is pre-selected on the product page.',
  input: z.object({ id: ProductReference, variant: VariantReference }),
  output: ProductSchema,
  permissions: ['products:write'],
  idempotent: true,
});

export const productReorderVariants = registry.define({
  name: 'product.reorder_variants',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder the variants of a product',
  summary: 'Sets the order of all non-deleted variants; the list must name every one of them.',
  input: z.object({
    id: ProductReference,
    variant_ids: z.array(VariantReference).min(1).max(MAX_VARIANTS_PER_PRODUCT),
  }),
  output: ProductSchema,
  permissions: ['products:write'],
  idempotent: true,
});

export const productAddMedia = registry.define({
  name: 'product.add_media',
  surface: 'admin',
  kind: 'action',
  title: 'Add media to a product',
  summary:
    'Attaches assets of the library to the product in a role and optionally to variants. The asset must be ready and fit the role; roles have limits (one thumbnail, one hero, …).',
  input: z.object({
    id: ProductReference,
    items: z.array(ProductMediaInputSchema).min(1).max(50),
  }),
  output: ProductResultSchema,
  permissions: ['products:write'],
  idempotent: false,
});

export const productUpdateMedia = registry.define({
  name: 'product.update_media',
  surface: 'admin',
  kind: 'action',
  title: 'Update a media of a product',
  summary:
    'Changes the role, alt text, caption or gallery visibility of a media, and its translations.',
  input: z.object({
    id: ProductReference,
    media: z.string().min(1).max(100),
    role: z.enum(MEDIA_ROLE_VALUES).optional(),
    alt: Nullable(z.string().max(250)),
    caption: Nullable(z.string().max(500)),
    is_hidden_from_gallery: z.boolean().optional(),
    translations: z.array(ProductMediaTranslationInputSchema).max(100).optional(),
  }),
  output: ProductResultSchema,
  permissions: ['products:write'],
  idempotent: true,
});

export const productRemoveMedia = registry.define({
  name: 'product.remove_media',
  surface: 'admin',
  kind: 'action',
  title: 'Remove media from a product',
  summary: 'Detaches media from the product and from its variants. The assets stay in the library.',
  input: z.object({
    id: ProductReference,
    media_ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_MEDIA_PER_PRODUCT),
  }),
  output: ProductResultSchema,
  permissions: ['products:write'],
  idempotent: true,
});

export const productReorderMedia = registry.define({
  name: 'product.reorder_media',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder the media of a product',
  summary: 'Sets the order of all media of the product; the list must name every one of them.',
  input: z.object({
    id: ProductReference,
    media_ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_MEDIA_PER_PRODUCT),
  }),
  output: ProductResultSchema,
  permissions: ['products:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Variant operations

export const variantGet = registry.define({
  name: 'variant.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a variant',
  summary: 'One variant by id, `sku:<sku>` or `ext:<external_reference>`.',
  input: z.object({ id: VariantReference }),
  output: VariantSchema,
  permissions: ['products:read'],
});

export const variantCreate = registry.define({
  name: 'variant.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a variant',
  summary:
    'Adds a variant to a product whose type allows several. A product type without variants has exactly one.',
  input: z.object({ product: ProductReference, ...variantFields, variants: noNestedVariants }),
  output: VariantResultSchema,
  permissions: ['products:write'],
});

export const variantUpdate = registry.define({
  name: 'variant.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a variant',
  summary: 'Patches the variant.',
  input: z.object({ id: VariantReference, ...variantFields, variants: noNestedVariants }),
  output: VariantResultSchema,
  permissions: ['products:write'],
});

export const variantDelete = registry.define({
  name: 'variant.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a variant',
  summary:
    'Soft-deletes the variant. The last variant of a product cannot be deleted. When the default variant goes, the first remaining one becomes the default.',
  input: z.object({ id: VariantReference }),
  output: z.object({ id: z.string() }),
  permissions: ['products:delete'],
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10)

/** The product snapshot of the events: no private metadata, variants only as ids. */
export const ProductEventSchema = ProductSchema.omit({
  private_metadata: true,
  variants: true,
}).extend({ variant_ids: z.array(z.string()) });

export const VariantEventSchema = VariantSchema.omit({ private_metadata: true });

const SAMPLE_TIME = '2026-12-02T10:00:00.000Z';
const SAMPLE_PRODUCT = {
  id: 'prd_sample',
  product_type: {
    id: 'pty_sample',
    name: 'Apparel',
    kind: 'standard' as const,
    has_variants: true,
  },
  name: 'Classic Tee',
  slug: 'classic-tee',
  description: null,
  description_plaintext: null,
  short_description: null,
  status: 'draft' as const,
  status_changed_at: SAMPLE_TIME,
  primary_category: null,
  brand: null,
  tax_class: null,
  default_variant_id: 'var_sample',
  weight_grams: null,
  weight_display: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: {},
  },
  search_keywords: [],
  search_boost: 0,
  rating: { average: null, count: 0 },
  is_gift_card_physical: false,
  available_variant_count: 1,
  missing_required_count: 0,
  external_reference: null,
  archived_at: null,
  first_published_at: null,
  deleted_at: null,
  purge_after: null,
  variants_count: 1,
  attributes: [],
  channel_listings: [],
  media: [],
  thumbnail: null,
  variant_ids: ['var_sample'],
  metadata: {},
  version: 1,
  created_at: SAMPLE_TIME,
  updated_at: SAMPLE_TIME,
};
const SAMPLE_VARIANT = {
  id: 'var_sample',
  product_id: 'prd_sample',
  sku: 'CLASSIC-TEE-RED-M',
  name: null,
  display_name: 'Classic Tee',
  sort_order: 0,
  is_default: true,
  selection_signature: null,
  gtin: null,
  gtin_format: null,
  isbn: null,
  isbn13: null,
  mpn: null,
  weight_grams: null,
  effective_weight_grams: '0',
  dimensions_mm: { length: null, width: null, height: null },
  track_inventory: true,
  quantity_limits: { min_per_order: 1, max_per_order: null, increment: 1, max_per_customer: null },
  preorder: { enabled: false, end_at: null, global_threshold: null, ships_on: null },
  is_shipping_required: null,
  is_open_amount: false,
  external_reference: null,
  deleted_at: null,
  attributes: [],
  channel_listings: [],
  media: [],
  thumbnail: null,
  metadata: {},
  version: 1,
  created_at: SAMPLE_TIME,
  updated_at: SAMPLE_TIME,
};

const productEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F07',
    subjectType: 'product',
    description,
    data: ProductEventSchema,
    sample: SAMPLE_PRODUCT,
    requiredPermission: 'products:read',
  });
const variantEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F07',
    subjectType: 'product_variant',
    description,
    data: VariantEventSchema,
    sample: SAMPLE_VARIANT,
    requiredPermission: 'products:read',
  });

/** `duplicated_from` (§10.1) is the id of the source product when `product.duplicate` made it. */
export const productCreated = eventRegistry.define({
  type: 'product.created',
  emitterModule: 'F07',
  subjectType: 'product',
  description: 'A product was created.',
  data: ProductEventSchema.extend({ duplicated_from: z.string().optional() }),
  sample: SAMPLE_PRODUCT,
  requiredPermission: 'products:read',
});
export const productUpdated = productEvent(
  'product.updated',
  'A product changed (fields, variant order or default variant); `changes` lists the scalar fields.',
);
export const productArchived = productEvent('product.archived', 'A product was archived.');
export const productDeleted = productEvent('product.deleted', 'A product was soft-deleted.');
export const productRestored = productEvent('product.restored', 'A deleted product was restored.');
export const variantCreated = variantEvent('variant.created', 'A variant was created.');
export const variantUpdated = variantEvent('variant.updated', 'A variant changed.');
export const variantDeleted = variantEvent('variant.deleted', 'A variant was soft-deleted.');

const ListingCause = z.enum(['edit', 'status', 'schedule', 'delete', 'restore']);
export const ProductVisibilityEventSchema = z.object({
  channel_id: z.string(),
  cause: ListingCause,
  product: ProductEventSchema,
});
const visibilityEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F07',
    subjectType: 'product',
    description,
    data: ProductVisibilityEventSchema,
    sample: { channel_id: 'chn_sample', cause: 'edit', product: SAMPLE_PRODUCT },
    requiredPermission: 'products:read',
  });
export const productPublished = visibilityEvent(
  'product.published',
  'A product became visible in a channel (status, listing edit or schedule).',
);
export const productUnpublished = visibilityEvent(
  'product.unpublished',
  'A product stopped being visible in a channel.',
);
export const productChannelListingUpdated = eventRegistry.define({
  type: 'product.channel_listing.updated',
  emitterModule: 'F07',
  subjectType: 'product',
  description: 'The listing of a product in a channel changed.',
  data: z.object({
    channel_id: z.string(),
    cause: z.enum(['edit', 'schedule']),
    listing: ProductChannelListingSchema.nullable(),
  }),
  sample: { channel_id: 'chn_sample', cause: 'edit', listing: null },
  requiredPermission: 'products:read',
});
export const productMediaUpdated = eventRegistry.define({
  type: 'product.media.updated',
  emitterModule: 'F07',
  subjectType: 'product',
  description: 'Media of a product was added, changed, removed or reordered.',
  data: z.object({
    product_id: z.string(),
    media: z.array(z.string()),
    added: z.array(z.string()),
    removed: z.array(z.string()),
  }),
  sample: { product_id: 'prd_sample', media: ['pmd_sample'], added: ['pmd_sample'], removed: [] },
  requiredPermission: 'products:read',
});

/** Why a price changed (F07 §9, `cause`). */
export const PRICE_CAUSES = [
  'manual',
  'api',
  'import',
  'bulk',
  'price_rule',
  'promotion',
  'app',
  'system',
] as const;

/** BR-F07-35: the effective or base price of a variant changed in a channel. */
export const variantPriceChanged = eventRegistry.define({
  type: 'variant.price_changed',
  emitterModule: 'F07',
  subjectType: 'product_variant',
  description:
    'The base or the effective price of a variant changed in a channel. One event per variant and channel in a transaction.',
  data: z.object({
    variant_id: z.string(),
    product_id: z.string(),
    sku: z.string().nullable(),
    channel_id: z.string(),
    currency: z.string(),
    old_price: z.string().nullable(),
    new_price: z.string().nullable(),
    old_effective_price: z.string().nullable(),
    new_effective_price: z.string().nullable(),
    compare_at: z.string().nullable(),
    prior_price: z.string().nullable(),
    change_percent: z.string().nullable(),
    cause: z.enum(PRICE_CAUSES),
    promotion_id: z.string().nullable(),
    purchasable: z.boolean(),
  }),
  sample: {
    variant_id: 'var_sample',
    product_id: 'prd_sample',
    sku: 'CLASSIC-TEE-RED-M',
    channel_id: 'chn_sample',
    currency: 'PLN',
    old_price: '79.00',
    new_price: '79.00',
    old_effective_price: '79.00',
    new_effective_price: '59.00',
    compare_at: null,
    prior_price: '79.00',
    change_percent: '-25.32',
    cause: 'promotion',
    promotion_id: null,
    purchasable: true,
  },
  requiredPermission: 'products:read',
});

/** §8.7: the base price changed, F13 recomputes the discounted price (internal, no webhooks). */
export const catalogPricingDirty = eventRegistry.define({
  type: 'catalog.pricing_dirty',
  emitterModule: 'F07',
  subjectType: 'product_variant',
  description: 'The base price of a variant changed in a channel; promotions must be recomputed.',
  data: z.object({ variant_id: z.string(), channel_id: z.string() }),
  sample: { variant_id: 'var_sample', channel_id: 'chn_sample' },
  requiredPermission: 'products:read',
  webhookSubscribable: false,
});
export const variantChannelListingUpdated = eventRegistry.define({
  type: 'variant.channel_listing.updated',
  emitterModule: 'F07',
  subjectType: 'product_variant',
  description:
    'The price or availability of a variant in a channel changed. Cost is never included.',
  data: z.object({
    channel_id: z.string(),
    product_id: z.string(),
    listing: VariantChannelListingSchema.nullable(),
  }),
  sample: { channel_id: 'chn_sample', product_id: 'prd_sample', listing: null },
  requiredPermission: 'products:read',
});
