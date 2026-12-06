// F07 §9.2–9.3: the admin list, matrix generator, duplicate, change-type and bulk operations
// (slices F07.6, F07.8, F07.9). Handlers: apps/api/src/products.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import {
  ProductSchema,
  ProductWarningSchema,
  VariantInputSchema,
  VariantSchema,
  productCreate,
} from './product.js';
import { registry } from './registry.js';

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const Decimal = z.string().regex(/^\d+(\.\d+)?$/, 'decimal');
const ProductReference = z.string().min(1).max(300);
const VariantReference = z.string().min(1).max(300);
const IsoDateTime = z.iso.datetime({ offset: true });

/** Items per synchronous bulk call; more goes to the F23 bulk operation queue. */
export const MAX_SYNC_BULK = 100;
/** Combinations of one matrix generator run (§8.3) and per sync run. */
export const MAX_GENERATED_COMBINATIONS = 2000;
export const MAX_SYNC_GENERATED = 100;

export const BULK_ERROR_POLICIES = [
  'reject_everything',
  'reject_failed_rows',
  'ignore_failed',
] as const;
const ErrorPolicy = z.enum(BULK_ERROR_POLICIES).default('reject_failed_rows');

// ---------------------------------------------------------------------------------------------
// F07.6 list

export const PRODUCT_MISSING_VALUES = [
  'primary_category',
  'media',
  'seo_description',
  'description',
  'gtin',
  'required_attributes',
] as const;

export const PRODUCT_LIST_AVAILABILITY_STATES = [
  'available',
  'scheduled',
  'hidden',
  'not_listed',
  'coming_soon',
] as const;

/**
 * The part of the admin list filter (§9.2.1) that is not a plain field comparison. It is sent as
 * the `catalog_filter` input (an object, or JSON text in a GET query); scalar fields (`status`,
 * `product_type`, `kind`, `brand`, `created_at`, …) go through the generic `filter` predicate.
 */
export const ProductCatalogFilterSchema = z.object({
  /** Primary or additional category match; descendants come from the F08 category tree. */
  categories: z
    .object({
      ids: z.array(z.string().min(1).max(100)).min(1).max(100),
      include_descendants: z.boolean().default(true),
      match: z.enum(['primary', 'primary_or_additional']).default('primary_or_additional'),
    })
    .optional(),
  has_category: z.boolean().optional(),
  collections: z.array(z.string().min(1).max(100)).max(100).optional(),
  tags: z
    .object({
      ids: z.array(z.string().min(1).max(100)).max(100),
      match: z.enum(['any', 'all']).default('any'),
    })
    .optional(),
  channel_availability: z
    .object({
      channel: z.string().min(1).max(100),
      state: z.array(z.enum(PRODUCT_LIST_AVAILABILITY_STATES)).min(1),
    })
    .optional(),
  stock_status: z
    .object({
      channel: z.string().min(1).max(100),
      state: z.array(z.enum(['in_stock', 'low_stock', 'out_of_stock', 'not_tracked'])).min(1),
    })
    .optional(),
  price: z
    .object({
      channel: z.string().min(1).max(100),
      gte: Decimal.optional(),
      lte: Decimal.optional(),
      kind: z.enum(['base', 'effective']).default('effective'),
    })
    .optional(),
  on_sale: z.object({ channel: z.string().min(1).max(100), value: z.boolean() }).optional(),
  /** One entry per attribute; shapes follow F06 §12.4 filter editors. */
  attributes: z
    .array(
      z.object({
        attribute: z.string().min(1).max(300),
        values: z.array(z.string().min(1).max(300)).max(100).optional(),
        range: z.object({ gte: Decimal.optional(), lte: Decimal.optional() }).optional(),
        boolean: z.boolean().optional(),
        date_range: z
          .object({ gte: z.iso.date().optional(), lte: z.iso.date().optional() })
          .optional(),
        is_set: z.boolean().optional(),
      }),
    )
    .max(20)
    .optional(),
  /** Products missing everything listed; `price:<channel>` and `translation:<locale>` are open-ended. */
  missing: z
    .array(
      z.union([
        z.enum(PRODUCT_MISSING_VALUES),
        z.string().regex(/^(price|translation):[A-Za-z0-9_.-]+$/),
      ]),
    )
    .max(20)
    .optional(),
  /** `ABC*` prefix match on the SKU of any variant. */
  has_variants_with_sku: z.string().min(1).max(64).optional(),
  gtin: z.string().min(1).max(32).optional(),
});
export type ProductCatalogFilter = z.infer<typeof ProductCatalogFilterSchema>;

export const ProductListChannelSchema = z.object({
  channel: z.string(),
  is_visible: z.boolean(),
  availability: z.enum(['hidden', 'scheduled', 'coming_soon', 'available', 'expired']),
  published_at: z.iso.datetime().nullable(),
  currency: z.string(),
  price_min: z.string().nullable(),
  price_max: z.string().nullable(),
  discounted_price_min: z.string().nullable(),
  discounted_price_max: z.string().nullable(),
  is_on_sale: z.boolean(),
});

/** One row of `product.list`: the summary fields of §9.1, never the variants. */
export const ProductListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(['draft', 'active', 'archived']),
  product_type: z.object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(['standard', 'gift_card', 'bundle', 'digital', 'service']),
    has_variants: z.boolean(),
  }),
  primary_category: z.string().nullable(),
  brand: z.string().nullable(),
  /** Asset id of the thumbnail (BR-F07-43). */
  thumbnail: z.string().nullable(),
  variants_count: z.number().int(),
  /** SKU of the default variant. */
  default_sku: z.string().nullable(),
  available_variant_count: z.number().int(),
  missing_required_count: z.number().int(),
  rating: z.object({ average: z.string().nullable(), count: z.number().int() }),
  external_reference: z.string().nullable(),
  /** Every channel the product is listed in, for the "3/4 published" cell. */
  channels: z.array(ProductListChannelSchema),
  deleted_at: z.iso.datetime().nullable(),
  purge_after: z.iso.datetime().nullable(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ProductListItem = z.infer<typeof ProductListItemSchema>;

export const productList = registry.define({
  name: 'product.list',
  surface: 'admin',
  kind: 'list',
  title: 'List products',
  summary:
    'Products of the environment. `filter` takes the predicate fields (status, product_type, kind, brand, primary_category, name, slug, variants_count, missing_required_count, created_at, updated_at, external_reference); `catalog_filter` takes categories (with descendants), availability, price, attribute and missing-information filters. Sort by name, created_at, updated_at, status, price (needs `channel`), product_type, brand, rating, variants_count or rank (with `search`). `search` matches name, slug, SKU, GTIN/ISBN/MPN and external reference. `include_deleted` lists the trash.',
  input: listInput({
    catalog_filter: z.union([z.string().max(8192), ProductCatalogFilterSchema]).optional(),
    include_deleted: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .optional(),
  }),
  output: listOutput(ProductListItemSchema),
  permissions: ['products:read'],
  channelScoped: true,
});

export const VariantCatalogFilterSchema = z.object({
  purchasable: z.object({ channel: z.string().min(1).max(100), value: z.boolean() }).optional(),
  missing_price_in_channel: z.string().min(1).max(100).optional(),
  attributes: ProductCatalogFilterSchema.shape.attributes,
  skus: z.array(z.string().min(1).max(64)).max(100).optional(),
  gtins: z.array(z.string().min(1).max(32)).max(100).optional(),
});

export const variantList = registry.define({
  name: 'variant.list',
  surface: 'admin',
  kind: 'list',
  title: 'List variants',
  summary:
    'Variants across products, or of one product (`product`). `filter` takes sku, gtin, name, product, track_inventory, is_preorder, sort_order, created_at and updated_at; `catalog_filter` takes purchasable and missing-price filters per channel. Sort by sku, name, sort_order, price (needs `channel`) or updated_at.',
  input: listInput({
    product: ProductReference.optional(),
    catalog_filter: z.union([z.string().max(8192), VariantCatalogFilterSchema]).optional(),
  }),
  output: listOutput(VariantSchema),
  permissions: ['products:read'],
  channelScoped: true,
});

// ---------------------------------------------------------------------------------------------
// F07.8 matrix generator (§8.3)

export const GENERATED_SKU_CASES = ['upper', 'lower', 'keep'] as const;

export const GenerateAxisValueSchema = z.union([
  /** An existing value: id or `slug:<slug>`; for a numeric attribute a decimal string. */
  z.string().min(1).max(300),
  /** A value created with the run (needs `attributes:write` or an attribute that allows inline values). */
  z.object({
    new: z.string().min(1).max(250),
    swatch_hex: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
  }),
]);

export const GenerateAxisSchema = z.object({
  attribute: z.string().min(1).max(300),
  values: z.array(GenerateAxisValueSchema).min(1).max(100),
});

export const GeneratePlanRowSchema = z.object({
  /** The selection values in axis order, with the labels the review table shows. */
  combo: z.array(
    z.object({
      attribute: z.string(),
      attribute_name: z.string(),
      value: z.string(),
      value_name: z.string(),
      is_new: z.boolean(),
    }),
  ),
  action: z.enum(['create', 'skip_existing', 'error']),
  sku: z.string().nullable(),
  name: z.string().nullable(),
  error: z
    .object({ code: z.string(), message: z.string().optional(), details: Json.optional() })
    .nullable(),
});
export type GeneratePlanRow = z.infer<typeof GeneratePlanRowSchema>;

export const productVariantsGenerate = registry.define({
  name: 'product.variants_generate',
  surface: 'admin',
  kind: 'action',
  title: 'Generate variants',
  summary:
    'Builds the variants of a product from the values of its selection attributes (the Cartesian product of the axes). `dry_run` returns the plan (create, skip_existing, error) and writes nothing. Up to 100 variants are created at once; more is handed to a bulk operation and its id returned. Existing combinations are skipped when `skip_existing` is true; a SKU that exists is a `SKU_CONFLICT` row, and the run fails unless `skip_errors` is set.',
  input: z.object({
    product: ProductReference,
    axes: z.array(GenerateAxisSchema).min(1).max(10),
    /** Tokens: `{product_slug}`, `{seq}`, `{seq:3}`, and `{<attribute_slug>}` of each axis. */
    sku_template: Nullable(z.string().max(200)),
    sku_case: z.enum(GENERATED_SKU_CASES).default('upper'),
    name_template: Nullable(z.string().max(200)),
    defaults: z
      .object({
        track_inventory: z.boolean().optional(),
        weight: VariantInputSchema.shape.weight,
        channel_listings: z
          .array(
            z.object({
              channel: z.string().min(1).max(100),
              price: Nullable(Decimal),
              compare_at: Nullable(Decimal),
              cost: Nullable(Decimal),
            }),
          )
          .max(50)
          .optional(),
        stock: z
          .array(
            z.object({ warehouse: z.string().min(1).max(100), quantity: z.number().int().min(0) }),
          )
          .max(50)
          .optional(),
        variant_attributes: VariantInputSchema.shape.attributes,
      })
      .optional(),
    /** Rows to leave out of the run, by the `sku` or the combination key of the plan. */
    exclude: z.array(z.string().min(1).max(300)).max(MAX_GENERATED_COMBINATIONS).optional(),
    skip_existing: z.boolean().default(true),
    skip_errors: z.boolean().default(false),
    dry_run: z.boolean().default(false),
  }),
  output: z.object({
    dry_run: z.boolean(),
    plan: z.array(GeneratePlanRowSchema),
    summary: z.object({
      create: z.number().int(),
      skip_existing: z.number().int(),
      error: z.number().int(),
    }),
    /** Values the run creates (`attribute`, `name`). */
    new_values: z.array(z.object({ attribute: z.string(), name: z.string() })),
    created: z.array(z.string()),
    skipped: z.array(z.string()),
    /** Set when the run was handed to a bulk operation (more than 100 variants). */
    bulk_operation: z.string().nullable(),
  }),
  permissions: ['products:write'],
  bulk: true,
});

// ---------------------------------------------------------------------------------------------
// F07.9 duplicate, change type, bulk

export const productDuplicate = registry.define({
  name: 'product.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a product',
  summary:
    'Copies a product as a draft with a new name and slug (§8.9). Variants get cleared SKUs (`sku_strategy`), barcodes are not copied unless `barcodes` is true, listings are copied unpublished. Stock is not copied by default. A copy of more than 100 variants runs as a bulk operation and returns its id.',
  input: z.object({
    id: ProductReference,
    name: z.string().min(1).max(250),
    sku_strategy: z.enum(['clear', 'suffix', 'template']).default('clear'),
    sku_template: Nullable(z.string().max(200)),
    attributes: z.boolean().default(true),
    variants: z.boolean().default(true),
    barcodes: z.boolean().default(false),
    media: z.boolean().default(true),
    channel_listings: z.boolean().default(true),
    categories: z.boolean().default(true),
    collections: z.boolean().default(true),
    tags: z.boolean().default(true),
    brand: z.boolean().default(true),
    seo: z.boolean().default(true),
    translations: z.boolean().default(true),
    metadata: z.boolean().default(true),
    stock: z.boolean().default(false),
    digital_content: z.boolean().default(true),
    relations: z.boolean().default(false),
  }),
  output: z.object({ product: ProductSchema.nullable(), bulk_operation: z.string().nullable() }),
  permissions: ['products:write'],
});

export const ChangeTypeImpactSchema = z.object({
  old_type: z.object({ id: z.string(), name: z.string(), kind: z.string() }),
  new_type: z.object({ id: z.string(), name: z.string(), kind: z.string() }),
  product_attributes_kept: z.array(z.object({ attribute: z.string(), name: z.string() })),
  product_attributes_removed: z.array(
    z.object({ attribute: z.string(), name: z.string(), value_preview: z.string().nullable() }),
  ),
  product_attributes_missing_required: z.array(
    z.object({ attribute: z.string(), name: z.string() }),
  ),
  variant_attributes_kept: z.array(z.object({ attribute: z.string(), name: z.string() })),
  variant_attributes_removed: z.array(
    z.object({ attribute: z.string(), name: z.string(), variants_with_value: z.number().int() }),
  ),
  /** For each variant and each selection attribute of the new type: kept, mapped or missing. */
  selection: z.array(
    z.object({
      variant: z.string(),
      attribute: z.string(),
      status: z.enum(['kept', 'mapped', 'missing']),
      value: z.string().nullable(),
    }),
  ),
  signature_collisions: z.array(z.array(z.string())),
  shipping_change: z.object({ from: z.boolean(), to: z.boolean() }),
  tax_class_change: z.boolean(),
  kind_change: z.object({ from: z.string(), to: z.string() }).nullable(),
  digital_content_to_remove: z.number().int(),
  /** Number of attribute values (product and variant) the change deletes. */
  removed_value_count: z.number().int(),
});
export type ChangeTypeImpact = z.infer<typeof ChangeTypeImpactSchema>;

export const productChangeType = registry.define({
  name: 'product.change_type',
  surface: 'admin',
  kind: 'action',
  title: 'Change the product type',
  summary:
    'Moves a product to another product type (§8.10). `dry_run` returns the impact and writes nothing. Without `confirm`, a change that deletes attribute values or digital content fails with CONFIRMATION_REQUIRED and the impact in `details`. A kind change must be allowed by BR-F07-47 (a gift card cannot become a standard product).',
  input: z.object({
    product: ProductReference,
    product_type: z.string().min(1).max(300),
    /** Values for the selection attributes of the new type, per variant or `default` for the single variant. */
    selection_value_mapping: z
      .array(
        z.object({
          attribute: z.string().min(1).max(300),
          variant: VariantReference.optional(),
          default: z.string().min(1).max(300).optional(),
          value: z.string().min(1).max(300).optional(),
        }),
      )
      .max(10_000)
      .optional(),
    dry_run: z.boolean().default(true),
    confirm: z.boolean().default(false),
  }),
  output: z.object({
    dry_run: z.boolean(),
    impact: ChangeTypeImpactSchema,
    product: ProductSchema.nullable(),
    /** `STATUS_REVERTED_TO_DRAFT` when the publish gate failed under the new type. */
    warnings: z.array(ProductWarningSchema).optional(),
  }),
  permissions: ['products:write'],
  destructive: true,
});

export const CatalogBulkItemResultSchema = z.object({
  id: z.string(),
  status: z.enum(['ok', 'failed', 'skipped']),
  error: z
    .object({
      code: z.string(),
      field: z.string().optional(),
      message: z.string().optional(),
      details: Json.optional(),
    })
    .nullable(),
  /** Set by `variant.bulk_create`: the id of the variant created for the item. */
  created_id: z.string().nullable().optional(),
});
export const CatalogBulkResultSchema = z.object({
  results: z.array(CatalogBulkItemResultSchema),
  ok: z.number().int(),
  failed: z.number().int(),
  /** Set when the work went to the F23 bulk operation queue (more than 100 items or a filter). */
  bulk_operation: z.string().nullable(),
});
export type CatalogBulkResult = z.infer<typeof CatalogBulkResultSchema>;

export const ADJUST_PRICE_MODES = ['percent', 'fixed', 'set'] as const;
export const ADJUST_PRICE_ROUNDING = ['none', 'x.99', 'x.95', 'x.00', 'nearest_0.05'] as const;
export const ADJUST_PRICE_TARGETS = ['price', 'compare_at', 'price_to_compare_at'] as const;

/** One patch operation of `product.bulk_update` (§8.19). */
export const BulkUpdateOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('set'),
    field: z.enum(['brand_id', 'primary_category_id', 'tax_class_id', 'status']),
    value: z.string().max(100).nullable(),
  }),
  z.object({
    op: z.enum(['add', 'remove']),
    field: z.enum(['tag_ids', 'additional_category_ids', 'collection_ids']),
    value: z.array(z.string().min(1).max(100)).min(1).max(100),
  }),
  z.object({
    op: z.literal('set_attribute'),
    attribute: z.string().min(1).max(300),
    value: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal('channel_listing'),
    channel: z.string().min(1).max(100),
    value: z.object({
      is_published: z.boolean().optional(),
      published_at: z
        .union([IsoDateTime, z.literal('now')])
        .nullable()
        .optional(),
      unpublish_at: Nullable(IsoDateTime),
      visible_in_listings: z.boolean().optional(),
      available_for_purchase_at: z
        .union([IsoDateTime, z.literal('now')])
        .nullable()
        .optional(),
    }),
  }),
  z.object({
    op: z.literal('adjust_price'),
    channel: z.string().min(1).max(100),
    mode: z.enum(ADJUST_PRICE_MODES),
    value: z.string().regex(/^-?\d+(\.\d+)?$/),
    rounding: z.enum(ADJUST_PRICE_ROUNDING).default('none'),
    apply_to: z.enum(ADJUST_PRICE_TARGETS).default('price'),
  }),
]);
export type BulkUpdateOperation = z.infer<typeof BulkUpdateOperationSchema>;

export const productBulkUpdate = registry.define({
  name: 'product.bulk_update',
  surface: 'admin',
  kind: 'action',
  title: 'Update products in bulk',
  summary:
    'Applies patch operations to up to 100 products (§8.19). `adjust_price` changes the variant prices of a channel (percent, fixed, set) with rounding and writes price history with source `bulk`. `error_policy`: `reject_everything` is one transaction, `reject_failed_rows` gives each product its own. More than 100 products or a `filter` goes to a bulk operation. `dry_run` returns the per-product result without writing.',
  input: z.object({
    ids: z.array(ProductReference).min(1).max(MAX_SYNC_BULK).optional(),
    /** The predicate and catalog filter of `product.list`, to act on everything matching (runs as a bulk operation). */
    filter: z.union([z.string().max(8192), Json]).optional(),
    catalog_filter: z.union([z.string().max(8192), ProductCatalogFilterSchema]).optional(),
    operations: z.array(BulkUpdateOperationSchema).min(1).max(20),
    error_policy: ErrorPolicy,
    dry_run: z.boolean().default(false),
  }),
  output: CatalogBulkResultSchema,
  permissions: ['products:write'],
  bulk: true,
});

export const productBulkCreate = registry.define({
  name: 'product.bulk_create',
  surface: 'admin',
  kind: 'action',
  title: 'Create products in bulk',
  summary:
    'Creates up to 100 products, each as `product.create` does. Results are per item, in order.',
  input: z.object({
    products: z.array(productCreate.input).min(1).max(MAX_SYNC_BULK),
    error_policy: ErrorPolicy,
  }),
  output: CatalogBulkResultSchema,
  permissions: ['products:write'],
  bulk: true,
});

export const productBulkDelete = registry.define({
  name: 'product.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Move products to the trash',
  summary:
    'Soft-deletes up to 100 products, as `product.delete` does for each. Results are per id.',
  input: z.object({ ids: z.array(ProductReference).min(1).max(MAX_SYNC_BULK) }),
  output: CatalogBulkResultSchema,
  permissions: ['products:delete'],
  destructive: true,
  bulk: true,
});

export const productBulkPublish = registry.define({
  name: 'product.bulk_publish',
  surface: 'admin',
  kind: 'action',
  title: 'Publish products in channels',
  summary:
    'Publishes up to 100 products in the given channels (published_at defaults to now) and optionally sets their status to active. Each product runs the publish gate on its own; failures are per item.',
  input: z.object({
    ids: z.array(ProductReference).min(1).max(MAX_SYNC_BULK),
    channels: z.array(z.string().min(1).max(100)).min(1).max(50),
    published_at: Nullable(IsoDateTime),
    available_for_purchase_at: Nullable(IsoDateTime),
    activate: z.boolean().default(false),
  }),
  output: CatalogBulkResultSchema,
  permissions: ['products:publish'],
  bulk: true,
});

export const productBulkUnpublish = registry.define({
  name: 'product.bulk_unpublish',
  surface: 'admin',
  kind: 'action',
  title: 'Unpublish products from channels',
  summary: 'Unpublishes up to 100 products in the given channels. Failures are per item.',
  input: z.object({
    ids: z.array(ProductReference).min(1).max(MAX_SYNC_BULK),
    channels: z.array(z.string().min(1).max(100)).min(1).max(50),
  }),
  output: CatalogBulkResultSchema,
  permissions: ['products:publish'],
  bulk: true,
});

export const productPurge = registry.define({
  name: 'product.purge',
  surface: 'admin',
  kind: 'delete',
  http: { path: '/product/{id}/purge' },
  title: 'Delete a product permanently',
  summary:
    'Hard-deletes a product that is already in the trash, with its variants, media links and listings. Needs the store administrator role; orders keep their snapshots.',
  input: z.object({ id: ProductReference }),
  output: z.object({ id: z.string() }),
  permissions: ['products:delete'],
  destructive: true,
});

// -- variants ----------------------------------------------------------------------------------

export const variantBulkCreate = registry.define({
  name: 'variant.bulk_create',
  surface: 'admin',
  kind: 'action',
  title: 'Create variants in bulk',
  summary: 'Creates up to 100 variants of one product, as `variant.create` does for each.',
  input: z.object({
    product: ProductReference,
    variants: z.array(VariantInputSchema).min(1).max(MAX_SYNC_BULK),
    error_policy: ErrorPolicy,
  }),
  output: CatalogBulkResultSchema,
  permissions: ['products:write'],
  bulk: true,
});

export const variantBulkUpdate = registry.define({
  name: 'variant.bulk_update',
  surface: 'admin',
  kind: 'action',
  title: 'Update variants in bulk',
  summary:
    'Patches up to 100 variants, as `variant.update` does for each. Each item carries the `id` of its variant and optionally its `expected_version`.',
  input: z.object({
    items: z
      .array(
        VariantInputSchema.extend({
          id: VariantReference,
          expected_version: z.number().int().min(1).optional(),
        }),
      )
      .min(1)
      .max(MAX_SYNC_BULK),
    error_policy: ErrorPolicy,
  }),
  output: CatalogBulkResultSchema,
  permissions: ['products:write'],
  bulk: true,
});

export const variantBulkDelete = registry.define({
  name: 'variant.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete variants in bulk',
  summary:
    'Soft-deletes up to 100 variants, as `variant.delete` does for each. The last variant of a product stays.',
  input: z.object({ ids: z.array(VariantReference).min(1).max(MAX_SYNC_BULK) }),
  output: CatalogBulkResultSchema,
  permissions: ['products:delete'],
  destructive: true,
  bulk: true,
});

export const variantChannelListingBulkUpdate = registry.define({
  name: 'variant_channel_listing.bulk_update',
  surface: 'admin',
  kind: 'action',
  title: 'Update variant prices in bulk',
  summary:
    'Sets price, compare-at, cost and availability of variant listings, up to 100 items. Price history rows get `source` (default `bulk`). Cost needs `products:read_cost`.',
  input: z.object({
    items: z
      .array(
        z.object({
          variant: VariantReference,
          channel: z.string().min(1).max(100),
          price: Nullable(Decimal),
          compare_at: Nullable(Decimal),
          cost: Nullable(Decimal),
          is_available_for_purchase: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(MAX_SYNC_BULK),
    source: z.enum(['manual', 'api', 'import', 'bulk']).default('bulk'),
    error_policy: ErrorPolicy,
  }),
  output: CatalogBulkResultSchema,
  permissions: ['products:write'],
  bulk: true,
});

// ---------------------------------------------------------------------------------------------
// Events of F07.9 (§10.1)

/** `product.change_type`: the product moved to another type; the attribute values it lost. */
export const productTypeChanged = eventRegistry.define({
  type: 'product.type_changed',
  emitterModule: 'F07',
  subjectType: 'product',
  description: 'A product moved to another product type.',
  data: z.object({
    product_id: z.string(),
    old_product_type_id: z.string(),
    new_product_type_id: z.string(),
    removed_attributes: z.array(z.string()),
  }),
  sample: {
    product_id: 'prd_sample',
    old_product_type_id: 'pty_old',
    new_product_type_id: 'pty_new',
    removed_attributes: ['atr_sample'],
  },
  requiredPermission: 'products:read',
});

/** `product.purge` removed the product for good; internal, for the search index and cleanup jobs. */
export const productPurged = eventRegistry.define({
  type: 'product.purged',
  emitterModule: 'F07',
  subjectType: 'product',
  description: 'A product in the trash was deleted permanently.',
  data: z.object({ product_id: z.string(), slug: z.string(), variant_ids: z.array(z.string()) }),
  sample: { product_id: 'prd_sample', slug: 'classic-tee', variant_ids: ['var_sample'] },
  requiredPermission: 'products:read',
  webhookSubscribable: false,
});
