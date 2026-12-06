import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { asset } from './media.js';
import { product } from './products.js';
import { environment } from './tenancy.js';

// F08 categories, collections, brands and tags. One file for the module; each slice adds its
// tables. Products point at a category through `product.primary_category_id` (F07 owns the column).

export const CATEGORY_SORTS = [
  'best_selling',
  'newest',
  'price_asc',
  'price_desc',
  'name_asc',
  'name_desc',
  'rating_desc',
] as const;
export type CategorySort = (typeof CATEGORY_SORTS)[number];
export const FACET_MODES = ['inherit', 'extend', 'replace'] as const;
export type FacetMode = (typeof FACET_MODES)[number];

/** The `facet_config` of a category (F08 §5.1.1). */
export type FacetConfig = {
  mode: FacetMode;
  facets: Record<string, unknown>[];
  hidden: string[];
};

/** F08 §5.1 `category` (prefix `cat`). Hard-deleted through `category.delete`. */
export const category = pgTable(
  'category',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    parent_id: uuid('parent_id').references((): AnyPgColumn => category.id, {
      onDelete: 'restrict',
    }),
    path: text('path').notNull(),
    depth: smallint('depth').notNull().default(0),
    sort_order: integer('sort_order').notNull().default(0),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    slug_path: text('slug_path').notNull(),
    description: jsonb('description').$type<Record<string, unknown>>(),
    description_plaintext: text('description_plaintext'),
    background_asset_id: uuid('background_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    background_alt: text('background_alt'),
    icon_asset_id: uuid('icon_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    is_visible: boolean('is_visible').notNull().default(true),
    default_sort: text('default_sort', { enum: CATEGORY_SORTS }),
    facet_config: jsonb('facet_config')
      .$type<FacetConfig>()
      .notNull()
      .default(sql`'{"mode":"inherit","facets":[],"hidden":[]}'::jsonb`),
    layout_key: text('layout_key'),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    seo_keywords: text('seo_keywords').array(),
    og_image_asset_id: uuid('og_image_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    canonical_url: text('canonical_url'),
    noindex: boolean('noindex').notNull().default(false),
    structured_data_overrides: jsonb('structured_data_overrides').$type<Record<string, unknown>>(),
    children_count: integer('children_count').notNull().default(0),
    product_count_direct: integer('product_count_direct').notNull().default(0),
    product_count_total: integer('product_count_total').notNull().default(0),
    counts_refreshed_at: timestamptz('counts_refreshed_at'),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('category_not_own_parent', sql`${t.parent_id} IS NULL OR ${t.parent_id} <> ${t.id}`),
    check(
      'category_path_format',
      sql`${t.path} ~ '^(/[0-9a-f-]{36})+/$' AND length(${t.path}) <= 400`,
    ),
    check('category_depth_range', sql`${t.depth} BETWEEN 0 AND 9`),
    check('category_depth_root', sql`(${t.depth} = 0) = (${t.parent_id} IS NULL)`),
    check('category_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check('category_slug_length', sql`char_length(${t.slug}) BETWEEN 1 AND 255`),
    check('category_slug_path_length', sql`char_length(${t.slug_path}) <= 2600`),
    check('category_background_alt_length', sql`char_length(${t.background_alt}) <= 255`),
    check('category_seo_title_length', sql`char_length(${t.seo_title}) <= 70`),
    check('category_seo_description_length', sql`char_length(${t.seo_description}) <= 300`),
    check('category_layout_key_format', sql`${t.layout_key} ~ '^[a-z0-9_]{1,64}$'`),
    check('category_canonical_url_length', sql`char_length(${t.canonical_url}) <= 2048`),
    check(
      'category_counts_non_negative',
      sql`${t.children_count} >= 0 AND ${t.product_count_direct} >= 0 AND ${t.product_count_total} >= 0`,
    ),
    check(
      'category_default_sort_not_manual',
      sql`${t.default_sort} IS NULL OR ${t.default_sort} IN ('best_selling','newest','price_asc','price_desc','name_asc','name_desc','rating_desc')`,
    ),
    uniqueIndex('ux_category_slug').on(t.environment_id, t.slug),
    uniqueIndex('ux_category_slug_path').on(t.environment_id, t.slug_path),
    uniqueIndex('ux_category_external_reference')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_category_parent_sort').on(t.environment_id, t.parent_id, t.sort_order, t.id),
    index('ix_category_path').on(t.environment_id, sql`${t.path} text_pattern_ops`),
    index('ix_category_depth').on(t.environment_id, t.depth),
    index('ix_category_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
  ],
);
export type CategoryRow = typeof category.$inferSelect;

const TRANSLATION_STATUSES = ['draft', 'published'] as const;
const TRANSLATED_BY = ['human', 'machine'] as const;

/** F08 §5.2 `category_translation`. */
export const categoryTranslation = pgTable(
  'category_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    category_id: uuid('category_id')
      .notNull()
      .references(() => category.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    description: jsonb('description').$type<Record<string, unknown>>(),
    description_plaintext: text('description_plaintext'),
    background_alt: text('background_alt'),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    slug: text('slug'),
    slug_path: text('slug_path'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.category_id, t.locale] }),
    check('category_translation_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check('category_translation_seo_title_length', sql`char_length(${t.seo_title}) <= 70`),
    check(
      'category_translation_seo_description_length',
      sql`char_length(${t.seo_description}) <= 300`,
    ),
    uniqueIndex('ux_category_translation_slug')
      .on(t.environment_id, t.locale, t.slug)
      .where(sql`${t.slug} IS NOT NULL`),
    uniqueIndex('ux_category_translation_slug_path')
      .on(t.environment_id, t.locale, t.slug_path)
      .where(sql`${t.slug_path} IS NOT NULL`),
  ],
);
export type CategoryTranslationRow = typeof categoryTranslation.$inferSelect;

/**
 * F08 §5.4 `product_category` (F08.3): the additional categories of a product. The primary one is
 * `product.primary_category_id` (F07) and never appears here (BR-F08-07).
 */
export const productCategory = pgTable(
  'product_category',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    category_id: uuid('category_id')
      .notNull()
      .references(() => category.id, { onDelete: 'cascade' }),
    sort_order: smallint('sort_order').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.product_id, t.category_id] }),
    check('product_category_sort_order', sql`${t.sort_order} BETWEEN 0 AND 19`),
    index('ix_product_category_category').on(t.environment_id, t.category_id, t.product_id),
  ],
);
export type ProductCategoryRow = typeof productCategory.$inferSelect;

/**
 * F08 §5.3 `category_product_pin` (F08.4): products pinned to the top of a category listing in the
 * default sort. Positions are dense 1..n per category (BR-F08-21); every write replaces the whole
 * list, so the unique position index never sees a half-shifted state.
 */
export const categoryProductPin = pgTable(
  'category_product_pin',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    category_id: uuid('category_id')
      .notNull()
      .references(() => category.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    pinned_at: timestamptz('pinned_at').notNull().defaultNow(),
    pinned_by_type: text('pinned_by_type').$type<ActorType>(),
    pinned_by_id: uuid('pinned_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.category_id, t.product_id] }),
    check('category_product_pin_position', sql`${t.position} BETWEEN 1 AND 500`),
    unique('cpp_position_uq').on(t.category_id, t.position),
    index('cpp_product_ix').on(t.environment_id, t.product_id),
  ],
);
export type CategoryProductPinRow = typeof categoryProductPin.$inferSelect;
