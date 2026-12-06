import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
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
import { asset } from './media.js';
import { channel } from './channels.js';
import { productType } from './attributes.js';
import { citext } from './identity.js';
import { newId } from '../id.js';
import { environment } from './tenancy.js';

// F07 products and variants. One file for the whole module; each slice adds its tables.
// Foreign keys to tables other modules own (`category`, `brand`, `tax_class`) are plain uuid
// columns until those tables exist; the module that lands them adds the constraint.

export const PRODUCT_STATUSES = ['draft', 'active', 'archived'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];
export const GTIN_FORMATS = ['gtin_8', 'upc_a', 'ean_13', 'gtin_14'] as const;
export type GtinFormat = (typeof GTIN_FORMATS)[number];
const CONTENT_TRANSLATION_STATUSES = ['draft', 'published'] as const;
const CONTENT_TRANSLATED_BY = ['human', 'machine'] as const;

/** F07 §5.1 `product` (prefix `prd`). Soft-deleted. */
export const product = pgTable(
  'product',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_type_id: uuid('product_type_id')
      .notNull()
      .references(() => productType.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: jsonb('description').$type<Record<string, unknown>>(),
    description_plaintext: text('description_plaintext'),
    short_description: text('short_description'),
    status: text('status', { enum: PRODUCT_STATUSES }).notNull().default('draft'),
    status_changed_at: timestamptz('status_changed_at').notNull().defaultNow(),
    primary_category_id: uuid('primary_category_id'),
    brand_id: uuid('brand_id'),
    tax_class_id: uuid('tax_class_id'),
    // Plain FK (not deferrable): the create transaction inserts the product first and sets the
    // default variant after inserting the variant.
    default_variant_id: uuid('default_variant_id').references(
      (): AnyPgColumn => productVariant.id,
      {
        onDelete: 'set null',
      },
    ),
    weight_grams: numeric('weight_grams', { precision: 12, scale: 3 }),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    seo_keywords: text('seo_keywords')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    og_image_asset_id: uuid('og_image_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    canonical_url: text('canonical_url'),
    noindex: boolean('noindex').notNull().default(false),
    structured_data_overrides: jsonb('structured_data_overrides')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    search_keywords: text('search_keywords')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    search_boost: smallint('search_boost').notNull().default(0),
    rating_average: numeric('rating_average', { precision: 3, scale: 2 }),
    rating_count: integer('rating_count').notNull().default(0),
    is_gift_card_physical: boolean('is_gift_card_physical').notNull().default(false),
    available_variant_count: integer('available_variant_count').notNull().default(0),
    /** C-08: required attributes without a value; the catalog-wide "incomplete" filter. */
    missing_required_count: integer('missing_required_count').notNull().default(0),
    external_reference: text('external_reference'),
    archived_at: timestamptz('archived_at'),
    first_published_at: timestamptz('first_published_at'),
    deleted_at: timestamptz('deleted_at'),
    deleted_by_type: text('deleted_by_type').$type<ActorType>(),
    deleted_by_id: uuid('deleted_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('product_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check('product_slug_length', sql`char_length(${t.slug}) BETWEEN 1 AND 255`),
    check('product_short_description_length', sql`char_length(${t.short_description}) <= 500`),
    check(
      'product_description_plaintext_length',
      sql`char_length(${t.description_plaintext}) <= 100000`,
    ),
    check('product_seo_title_length', sql`char_length(${t.seo_title}) <= 70`),
    check('product_seo_description_length', sql`char_length(${t.seo_description}) <= 300`),
    check('product_seo_keywords_size', sql`cardinality(${t.seo_keywords}) <= 20`),
    check('product_search_keywords_size', sql`cardinality(${t.search_keywords}) <= 50`),
    check('product_search_boost_range', sql`${t.search_boost} BETWEEN -10 AND 10`),
    check(
      'product_weight_range',
      sql`${t.weight_grams} IS NULL OR ${t.weight_grams} BETWEEN 0 AND 10000000`,
    ),
    check('product_canonical_url_length', sql`char_length(${t.canonical_url}) <= 2048`),
    check('product_external_reference_length', sql`char_length(${t.external_reference}) <= 255`),
    check(
      'product_rating_average_range',
      sql`${t.rating_average} IS NULL OR ${t.rating_average} BETWEEN 1 AND 5`,
    ),
    check(
      'product_counts_non_negative',
      sql`${t.rating_count} >= 0 AND ${t.available_variant_count} >= 0 AND ${t.missing_required_count} >= 0`,
    ),
    uniqueIndex('ux_product_slug')
      .on(t.environment_id, t.slug)
      .where(sql`${t.deleted_at} IS NULL`),
    uniqueIndex('ux_product_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL AND ${t.deleted_at} IS NULL`),
    index('ix_product_type').on(t.environment_id, t.product_type_id),
    index('ix_product_category').on(t.environment_id, t.primary_category_id),
    index('ix_product_brand').on(t.environment_id, t.brand_id),
    index('ix_product_status_updated')
      .on(t.environment_id, t.status, sql`${t.updated_at} DESC`)
      .where(sql`${t.deleted_at} IS NULL`),
    index('ix_product_created')
      .on(t.environment_id, sql`${t.created_at} DESC`)
      .where(sql`${t.deleted_at} IS NULL`),
    index('ix_product_deleted')
      .on(t.environment_id, t.deleted_at)
      .where(sql`${t.deleted_at} IS NOT NULL`),
    index('ix_product_name_trgm').using('gin', t.environment_id, sql`${t.name} gin_trgm_ops`),
    // F07.6 search: prefix and substring matches on the slug.
    index('ix_product_slug_trgm').using('gin', t.environment_id, sql`${t.slug} gin_trgm_ops`),
    index('ix_product_metadata').using('gin', sql`${t.metadata} jsonb_path_ops`),
  ],
);

/** F07 §5.2 (created empty in F07.1; filled by F07.17). */
export const productTranslation = pgTable(
  'product_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    slug: text('slug'),
    description: jsonb('description').$type<Record<string, unknown>>(),
    description_plaintext: text('description_plaintext'),
    short_description: text('short_description'),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    translated_by: text('translated_by', { enum: CONTENT_TRANSLATED_BY })
      .notNull()
      .default('human'),
    status: text('status', { enum: CONTENT_TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.product_id, t.locale] }),
    check('product_translation_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check(
      'product_translation_short_description_length',
      sql`char_length(${t.short_description}) <= 500`,
    ),
    check('product_translation_seo_title_length', sql`char_length(${t.seo_title}) <= 70`),
    check(
      'product_translation_seo_description_length',
      sql`char_length(${t.seo_description}) <= 300`,
    ),
    uniqueIndex('ux_product_translation_slug')
      .on(t.environment_id, t.locale, t.slug)
      .where(sql`${t.slug} IS NOT NULL`),
  ],
);

/** F07 §5.3 `product_variant` (prefix `var`). Soft-deleted. */
export const productVariant = pgTable(
  'product_variant',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references((): AnyPgColumn => product.id, { onDelete: 'cascade' }),
    sku: citext('sku'),
    name: text('name'),
    sort_order: integer('sort_order').notNull().default(0),
    selection_signature: text('selection_signature'),
    gtin: text('gtin'),
    gtin_format: text('gtin_format', { enum: GTIN_FORMATS }),
    isbn: text('isbn'),
    mpn: text('mpn'),
    weight_grams: numeric('weight_grams', { precision: 12, scale: 3 }),
    length_mm: numeric('length_mm', { precision: 10, scale: 2 }),
    width_mm: numeric('width_mm', { precision: 10, scale: 2 }),
    height_mm: numeric('height_mm', { precision: 10, scale: 2 }),
    track_inventory: boolean('track_inventory').notNull().default(true),
    min_quantity_per_order: integer('min_quantity_per_order').notNull().default(1),
    max_quantity_per_order: integer('max_quantity_per_order'),
    quantity_increment: integer('quantity_increment').notNull().default(1),
    max_quantity_per_customer: integer('max_quantity_per_customer'),
    is_preorder: boolean('is_preorder').notNull().default(false),
    preorder_end_at: timestamptz('preorder_end_at'),
    preorder_global_threshold: integer('preorder_global_threshold'),
    preorder_ships_on: date('preorder_ships_on', { mode: 'string' }),
    is_shipping_required: boolean('is_shipping_required'),
    /** C-08 (renamed from `allows_custom_amount`): a gift-card variant with a shopper-entered amount. */
    is_open_amount: boolean('is_open_amount').notNull().default(false),
    external_reference: text('external_reference'),
    deleted_at: timestamptz('deleted_at'),
    deleted_by_type: text('deleted_by_type').$type<ActorType>(),
    deleted_by_id: uuid('deleted_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'product_variant_sku_format',
      sql`${t.sku} IS NULL OR (char_length(${t.sku}::text) <= 64 AND ${t.sku}::text ~ '^[A-Za-z0-9][A-Za-z0-9._\\-/]*$')`,
    ),
    check('product_variant_name_length', sql`char_length(${t.name}) <= 250`),
    check('product_variant_sort_order', sql`${t.sort_order} >= 0`),
    check(
      'product_variant_signature_format',
      sql`${t.selection_signature} IS NULL OR ${t.selection_signature} ~ '^[0-9a-f]{40}$'`,
    ),
    check('product_variant_mpn_length', sql`char_length(${t.mpn}) <= 70`),
    check('product_variant_weight_range', sql`${t.weight_grams} IS NULL OR ${t.weight_grams} >= 0`),
    check(
      'product_variant_dimensions_non_negative',
      sql`coalesce(${t.length_mm}, 0) >= 0 AND coalesce(${t.width_mm}, 0) >= 0 AND coalesce(${t.height_mm}, 0) >= 0`,
    ),
    check(
      'product_variant_quantity_limits',
      sql`${t.min_quantity_per_order} >= 1 AND ${t.quantity_increment} >= 1
        AND (${t.max_quantity_per_order} IS NULL OR ${t.max_quantity_per_order} >= ${t.min_quantity_per_order})
        AND ${t.min_quantity_per_order} % ${t.quantity_increment} = 0
        AND (${t.max_quantity_per_order} IS NULL OR ${t.max_quantity_per_order} % ${t.quantity_increment} = 0)
        AND (${t.max_quantity_per_customer} IS NULL OR ${t.max_quantity_per_customer} >= 1)`,
    ),
    check(
      'product_variant_preorder_threshold',
      sql`${t.preorder_global_threshold} IS NULL OR ${t.preorder_global_threshold} >= 0`,
    ),
    check(
      'product_variant_external_reference_length',
      sql`char_length(${t.external_reference}) <= 255`,
    ),
    uniqueIndex('ux_variant_sku')
      .on(t.environment_id, t.sku)
      .where(sql`${t.sku} IS NOT NULL AND ${t.deleted_at} IS NULL`),
    uniqueIndex('ux_variant_signature')
      .on(t.environment_id, t.product_id, t.selection_signature)
      .where(sql`${t.deleted_at} IS NULL AND ${t.selection_signature} IS NOT NULL`),
    uniqueIndex('ux_variant_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL AND ${t.deleted_at} IS NULL`),
    index('ix_variant_product_sort')
      .on(t.environment_id, t.product_id, t.sort_order)
      .where(sql`${t.deleted_at} IS NULL`),
    index('ix_variant_gtin')
      .on(t.environment_id, t.gtin)
      .where(sql`${t.gtin} IS NOT NULL`),
    index('ix_variant_isbn')
      .on(t.environment_id, t.isbn)
      .where(sql`${t.isbn} IS NOT NULL`),
    index('ix_variant_mpn')
      .on(t.environment_id, t.mpn)
      .where(sql`${t.mpn} IS NOT NULL`),
    // F07.6 search: SKU prefix and substring matches (`sku` is citext, the index is on its text).
    index('ix_variant_sku_trgm')
      .using('gin', t.environment_id, sql`(${t.sku}::text) gin_trgm_ops`)
      .where(sql`${t.sku} IS NOT NULL`),
    index('ix_variant_preorder_end')
      .on(t.environment_id, t.preorder_end_at)
      .where(sql`${t.is_preorder}`),
  ],
);

/** F07 §5.4 (created empty in F07.1; filled by F07.17). */
export const productVariantTranslation = pgTable(
  'product_variant_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    translated_by: text('translated_by', { enum: CONTENT_TRANSLATED_BY })
      .notNull()
      .default('human'),
    status: text('status', { enum: CONTENT_TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.variant_id, t.locale] }),
    check('product_variant_translation_name_length', sql`char_length(${t.name}) <= 250`),
  ],
);

/** F07 §5.5 `product_channel_listing` (prefix `pcl`): where and when a product is shown. */
export const productChannelListing = pgTable(
  'product_channel_listing',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    is_published: boolean('is_published').notNull().default(false),
    published_at: timestamptz('published_at'),
    unpublish_at: timestamptz('unpublish_at'),
    visible_in_listings: boolean('visible_in_listings').notNull().default(true),
    available_for_purchase_at: timestamptz('available_for_purchase_at'),
    is_visible_cached: boolean('is_visible_cached').notNull().default(false),
    currency: char('currency', { length: 3 }).notNull(),
    price_min_amount: numeric('price_min_amount', { precision: 19, scale: 4 }),
    price_max_amount: numeric('price_max_amount', { precision: 19, scale: 4 }),
    discounted_price_min_amount: numeric('discounted_price_min_amount', {
      precision: 19,
      scale: 4,
    }),
    discounted_price_max_amount: numeric('discounted_price_max_amount', {
      precision: 19,
      scale: 4,
    }),
    is_on_sale_cached: boolean('is_on_sale_cached').notNull().default(false),
    price_caches_updated_at: timestamptz('price_caches_updated_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'product_channel_listing_unpublish_after_publish',
      sql`${t.unpublish_at} IS NULL OR ${t.published_at} IS NULL OR ${t.unpublish_at} > ${t.published_at}`,
    ),
    uniqueIndex('ux_pcl_product_channel').on(t.environment_id, t.product_id, t.channel_id),
    index('ix_pcl_channel_visible').on(
      t.environment_id,
      t.channel_id,
      t.is_visible_cached,
      t.visible_in_listings,
    ),
    index('ix_pcl_schedule_publish')
      .on(t.environment_id, t.published_at)
      .where(sql`${t.is_published} AND NOT ${t.is_visible_cached}`),
    index('ix_pcl_schedule_unpublish')
      .on(t.environment_id, t.unpublish_at)
      .where(sql`${t.unpublish_at} IS NOT NULL AND ${t.is_visible_cached}`),
    index('ix_pcl_channel_price').on(t.environment_id, t.channel_id, t.discounted_price_min_amount),
  ],
);

/** F07 §5.6 `variant_channel_listing` (prefix `vcl`): the only catalog price. */
export const variantChannelListing = pgTable(
  'variant_channel_listing',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    product_channel_listing_id: uuid('product_channel_listing_id')
      .notNull()
      .references(() => productChannelListing.id, { onDelete: 'cascade' }),
    currency: char('currency', { length: 3 }).notNull(),
    price_amount: numeric('price_amount', { precision: 19, scale: 4 }),
    compare_at_amount: numeric('compare_at_amount', { precision: 19, scale: 4 }),
    cost_amount: numeric('cost_amount', { precision: 19, scale: 4 }),
    discounted_price_amount: numeric('discounted_price_amount', { precision: 19, scale: 4 }),
    discount_promotion_id: uuid('discount_promotion_id'),
    discounted_price_updated_at: timestamptz('discounted_price_updated_at'),
    reduction_started_at: timestamptz('reduction_started_at'),
    prior_price_amount: numeric('prior_price_amount', { precision: 19, scale: 4 }),
    prior_price_override_amount: numeric('prior_price_override_amount', {
      precision: 19,
      scale: 4,
    }),
    is_available_for_purchase: boolean('is_available_for_purchase').notNull().default(true),
    preorder_quantity_threshold: integer('preorder_quantity_threshold'),
    open_amount_min: numeric('open_amount_min', { precision: 19, scale: 4 }),
    open_amount_max: numeric('open_amount_max', { precision: 19, scale: 4 }),
    price_updated_at: timestamptz('price_updated_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'variant_channel_listing_amounts',
      sql`(${t.price_amount} IS NULL OR (${t.price_amount} >= 0 AND ${t.price_amount} <= 999999999))
        AND (${t.cost_amount} IS NULL OR ${t.cost_amount} >= 0)
        AND (${t.discounted_price_amount} IS NULL OR ${t.discounted_price_amount} <= ${t.price_amount})
        AND (${t.prior_price_override_amount} IS NULL OR ${t.prior_price_override_amount} >= 0)`,
    ),
    check(
      'variant_channel_listing_open_amount',
      sql`(${t.open_amount_min} IS NULL OR ${t.open_amount_min} > 0)
        AND (${t.open_amount_max} IS NULL OR ${t.open_amount_min} IS NULL OR ${t.open_amount_max} >= ${t.open_amount_min})`,
    ),
    check(
      'variant_channel_listing_preorder_threshold',
      sql`${t.preorder_quantity_threshold} IS NULL OR ${t.preorder_quantity_threshold} >= 0`,
    ),
    uniqueIndex('ux_vcl_variant_channel').on(t.environment_id, t.variant_id, t.channel_id),
    index('ix_vcl_channel_price').on(t.environment_id, t.channel_id, t.price_amount),
    index('ix_vcl_pcl').on(t.environment_id, t.product_channel_listing_id),
    index('ix_vcl_promotion')
      .on(t.environment_id, t.discount_promotion_id)
      .where(sql`${t.discount_promotion_id} IS NOT NULL`),
  ],
);

export const MEDIA_ROLES = [
  'gallery',
  'thumbnail',
  'hero',
  'swatch',
  'size_chart',
  'video',
  'model_3d',
] as const;
export type MediaRole = (typeof MEDIA_ROLES)[number];

/** F07 §5.8 `product_media` (prefix `pmd`): an asset of the library used by a product in a role. */
export const productMedia = pgTable(
  'product_media',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    asset_id: uuid('asset_id')
      .notNull()
      .references(() => asset.id, { onDelete: 'restrict' }),
    role: text('role', { enum: MEDIA_ROLES }).notNull().default('gallery'),
    sort_order: integer('sort_order').notNull().default(0),
    alt: text('alt'),
    caption: text('caption'),
    is_hidden_from_gallery: boolean('is_hidden_from_gallery').notNull().default(false),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'product_media_role_enum',
      sql`${t.role} IN ('gallery', 'thumbnail', 'hero', 'swatch', 'size_chart', 'video', 'model_3d')`,
    ),
    check('product_media_sort_order', sql`${t.sort_order} >= 0`),
    check('product_media_alt_length', sql`char_length(${t.alt}) <= 250`),
    check('product_media_caption_length', sql`char_length(${t.caption}) <= 500`),
    uniqueIndex('ux_pmd_product_asset_role').on(t.environment_id, t.product_id, t.asset_id, t.role),
    index('ix_pmd_product_sort').on(t.environment_id, t.product_id, t.sort_order),
    index('ix_pmd_asset').on(t.environment_id, t.asset_id),
  ],
);

/** F07 §5.9 `product_media_translation`: alt text and caption per locale. */
export const productMediaTranslation = pgTable(
  'product_media_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_media_id: uuid('product_media_id')
      .notNull()
      .references(() => productMedia.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    alt: text('alt'),
    caption: text('caption'),
    translated_by: text('translated_by', { enum: CONTENT_TRANSLATED_BY })
      .notNull()
      .default('human'),
    status: text('status', { enum: CONTENT_TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.product_media_id, t.locale] }),
    check('product_media_translation_alt_length', sql`char_length(${t.alt}) <= 250`),
    check('product_media_translation_caption_length', sql`char_length(${t.caption}) <= 500`),
  ],
);

/** F07 §5.10 `variant_media`: the subset of the product media shown for a variant, in order. */
export const variantMedia = pgTable(
  'variant_media',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    product_media_id: uuid('product_media_id')
      .notNull()
      .references(() => productMedia.id, { onDelete: 'cascade' }),
    sort_order: integer('sort_order').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.variant_id, t.product_media_id] }),
    index('ix_vm_media').on(t.environment_id, t.product_media_id),
  ],
);

export const PRICE_KINDS = ['price', 'discounted_price', 'compare_at'] as const;
export type PriceKind = (typeof PRICE_KINDS)[number];
export const PRICE_SOURCES = [
  'manual',
  'api',
  'import',
  'bulk',
  'price_rule',
  'promotion',
  'app',
  'system',
] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];

/**
 * F07 §5.7 `variant_price_history`: the append-only ledger of every price change per variant ×
 * channel. Partitioned monthly by `valid_from`; the partitioning clause, the partitions and
 * `create_variant_price_history_partition(month)` are in migration 0036, which Drizzle cannot
 * express (the columns and indexes below match it). The primary key contains the partition key.
 * `variant_id` has no foreign key: the purge job removes variants while the ledger is kept until
 * its retention ends (BR-F07-50).
 */
export const variantPriceHistory = pgTable(
  'variant_price_history',
  {
    id: uuid('id').$defaultFn(newId).notNull(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id').notNull(),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    currency: char('currency', { length: 3 }).notNull(),
    price_kind: text('price_kind', { enum: PRICE_KINDS }).notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }),
    previous_amount: numeric('previous_amount', { precision: 19, scale: 4 }),
    effective_amount: numeric('effective_amount', { precision: 19, scale: 4 }),
    valid_from: timestamptz('valid_from').notNull().defaultNow(),
    valid_to: timestamptz('valid_to'),
    source: text('source', { enum: PRICE_SOURCES }).notNull(),
    promotion_id: uuid('promotion_id'),
    actor_type: text('actor_type').$type<ActorType>(),
    actor_id: uuid('actor_id'),
    correlation_id: text('correlation_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.id, t.valid_from] }),
    check(
      'variant_price_history_kind_enum',
      sql`${t.price_kind} IN ('price', 'discounted_price', 'compare_at')`,
    ),
    check(
      'variant_price_history_source_enum',
      sql`${t.source} IN ('manual', 'api', 'import', 'bulk', 'price_rule', 'promotion', 'app', 'system')`,
    ),
    index('ix_vph_lookup').on(
      t.environment_id,
      t.variant_id,
      t.channel_id,
      t.price_kind,
      t.valid_from.desc(),
    ),
    // The spec's INCLUDE columns are key columns here: Drizzle has no INCLUDE, and the Omnibus
    // lookup (§8.6) is index-only either way.
    index('ix_vph_effective').on(
      t.environment_id,
      t.variant_id,
      t.channel_id,
      t.valid_from,
      t.effective_amount,
      t.valid_to,
    ),
  ],
);

export type ProductRow = typeof product.$inferSelect;
export type ProductMediaRow = typeof productMedia.$inferSelect;
export type ProductMediaTranslationRow = typeof productMediaTranslation.$inferSelect;
export type VariantMediaRow = typeof variantMedia.$inferSelect;
export type VariantPriceHistoryRow = typeof variantPriceHistory.$inferSelect;
export type ProductVariantRow = typeof productVariant.$inferSelect;
export type ProductChannelListingRow = typeof productChannelListing.$inferSelect;
export type VariantChannelListingRow = typeof variantChannelListing.$inferSelect;
