import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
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
import { newId } from '../id.js';
import { channel } from './channels.js';
import { asset } from './media.js';
import { citext } from './identity.js';
import { product } from './products.js';
import { country } from './reference-data.js';
import { environment } from './tenancy.js';

// F08 brands (F08.6), tags (F08.7) and collections (F08.8 manual, F08.9 smart). Categories are in
// `categories.ts`. Products point at a brand through `product.brand_id` (F07 owns the column; the
// foreign key to `brand` is added by the F08.6 migration).

const TRANSLATION_STATUSES = ['draft', 'published'] as const;
const TRANSLATED_BY = ['human', 'machine'] as const;

export const COLLECTION_KINDS = ['manual', 'smart'] as const;
export type CollectionKind = (typeof COLLECTION_KINDS)[number];
export const COLLECTION_SORTS = [
  'manual',
  'best_selling',
  'newest',
  'price_asc',
  'price_desc',
  'name_asc',
  'name_desc',
  'rating_desc',
] as const;
export type CollectionSort = (typeof COLLECTION_SORTS)[number];
export const MATERIALIZATION_STATUSES = ['idle', 'pending', 'running', 'failed'] as const;
export type MaterializationStatus = (typeof MATERIALIZATION_STATUSES)[number];
export const RULE_MATCHES = ['all', 'any'] as const;
export const EVALUATION_SCOPES = ['global', 'per_channel'] as const;

/** An address value object as stored in `brand.manufacturer_address` (01 §5.1). */
export type AddressValue = Record<string, unknown>;

/** F08 §5.10 `brand` (prefix `brd`). Hard-deleted through `brand.delete`. */
export const brand = pgTable(
  'brand',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: jsonb('description').$type<Record<string, unknown>>(),
    description_plaintext: text('description_plaintext'),
    logo_asset_id: uuid('logo_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    logo_dark_asset_id: uuid('logo_dark_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    banner_asset_id: uuid('banner_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    website_url: text('website_url'),
    country_of_origin: char('country_of_origin', { length: 2 }).references(() => country.code),
    is_visible: boolean('is_visible').notNull().default(true),
    is_featured: boolean('is_featured').notNull().default(false),
    sort_order: integer('sort_order').notNull().default(0),
    manufacturer_legal_name: text('manufacturer_legal_name'),
    manufacturer_address: jsonb('manufacturer_address').$type<AddressValue>(),
    manufacturer_email: citext('manufacturer_email'),
    manufacturer_contact_url: text('manufacturer_contact_url'),
    eu_responsible_person: jsonb('eu_responsible_person').$type<Record<string, unknown>>(),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    seo_keywords: text('seo_keywords').array(),
    og_image_asset_id: uuid('og_image_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    canonical_url: text('canonical_url'),
    noindex: boolean('noindex').notNull().default(false),
    structured_data_overrides: jsonb('structured_data_overrides').$type<Record<string, unknown>>(),
    product_count: integer('product_count').notNull().default(0),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('brand_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check('brand_slug_length', sql`char_length(${t.slug}) BETWEEN 1 AND 255`),
    check('brand_website_url_length', sql`char_length(${t.website_url}) <= 2048`),
    check('brand_seo_title_length', sql`char_length(${t.seo_title}) <= 70`),
    check('brand_seo_description_length', sql`char_length(${t.seo_description}) <= 300`),
    check('brand_product_count_non_negative', sql`${t.product_count} >= 0`),
    uniqueIndex('ux_brand_slug').on(t.environment_id, t.slug),
    uniqueIndex('ux_brand_name_ci').on(t.environment_id, sql`lower(${t.name})`),
    uniqueIndex('ux_brand_external_reference')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_brand_visible_sort').on(t.environment_id, t.is_visible, t.sort_order, t.name),
    index('ix_brand_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
  ],
);
export type BrandRow = typeof brand.$inferSelect;

/** F08 §5.11 `brand_translation`. */
export const brandTranslation = pgTable(
  'brand_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    brand_id: uuid('brand_id')
      .notNull()
      .references(() => brand.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    description: jsonb('description').$type<Record<string, unknown>>(),
    description_plaintext: text('description_plaintext'),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    slug: text('slug'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.brand_id, t.locale] }),
    check('brand_translation_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    uniqueIndex('ux_brand_translation_slug')
      .on(t.environment_id, t.locale, t.slug)
      .where(sql`${t.slug} IS NOT NULL`),
  ],
);
export type BrandTranslationRow = typeof brandTranslation.$inferSelect;

/** F08 §5.12 `tag` (prefix `tag`): product-only labels; no metadata (a subset of the standard columns). */
export const tag = pgTable(
  'tag',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    is_public: boolean('is_public').notNull().default(false),
    color: text('color'),
    description: text('description'),
    product_count: integer('product_count').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    check('tag_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('tag_color_format', sql`${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
    check('tag_description_length', sql`char_length(${t.description}) <= 500`),
    check('tag_product_count_non_negative', sql`${t.product_count} >= 0`),
    uniqueIndex('ux_tag_slug').on(t.environment_id, t.slug),
    uniqueIndex('ux_tag_name_ci').on(t.environment_id, sql`lower(${t.name})`),
    index('ix_tag_public').on(t.environment_id, t.is_public),
  ],
);
export type TagRow = typeof tag.$inferSelect;

/** F08 §5.13 `product_tag`. */
export const productTag = pgTable(
  'product_tag',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    tag_id: uuid('tag_id')
      .notNull()
      .references(() => tag.id, { onDelete: 'cascade' }),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.product_id, t.tag_id] }),
    index('ix_product_tag_tag').on(t.environment_id, t.tag_id, t.product_id),
  ],
);
export type ProductTagRow = typeof productTag.$inferSelect;

/** F08 §5.5 `collection` (prefix `col`). Hard-deleted through `collection.delete`. */
export const collection = pgTable(
  'collection',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: jsonb('description').$type<Record<string, unknown>>(),
    description_plaintext: text('description_plaintext'),
    kind: text('kind', { enum: COLLECTION_KINDS }).notNull().default('manual'),
    rule_match: text('rule_match', { enum: RULE_MATCHES }),
    evaluation_scope: text('evaluation_scope', { enum: EVALUATION_SCOPES }),
    sort_strategy: text('sort_strategy', { enum: COLLECTION_SORTS }).notNull().default('manual'),
    best_selling_window_days: smallint('best_selling_window_days').notNull().default(30),
    background_asset_id: uuid('background_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    background_alt: text('background_alt'),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    seo_keywords: text('seo_keywords').array(),
    og_image_asset_id: uuid('og_image_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    canonical_url: text('canonical_url'),
    noindex: boolean('noindex').notNull().default(false),
    structured_data_overrides: jsonb('structured_data_overrides').$type<Record<string, unknown>>(),
    rule_fields: text('rule_fields')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    rules_version: integer('rules_version').notNull().default(0),
    materialization_status: text('materialization_status', { enum: MATERIALIZATION_STATUSES })
      .notNull()
      .default('idle'),
    materialized_rules_version: integer('materialized_rules_version').notNull().default(0),
    materialized_at: timestamptz('materialized_at'),
    materialization_error: jsonb('materialization_error').$type<{
      code: string;
      message: string;
      at: string;
    }>(),
    /** Retry bookkeeping of a failed run (§7.2): attempts so far and when the next one is due. */
    materialization_attempts: smallint('materialization_attempts').notNull().default(0),
    materialization_retry_at: timestamptz('materialization_retry_at'),
    /** When the run that is `running` began; a run older than 10 minutes counts as dead. */
    materialization_started_at: timestamptz('materialization_started_at'),
    product_count: integer('product_count').notNull().default(0),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('collection_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check('collection_slug_length', sql`char_length(${t.slug}) BETWEEN 1 AND 255`),
    check(
      'collection_smart_has_rules_config',
      sql`(${t.kind} = 'smart') = (${t.rule_match} IS NOT NULL AND ${t.evaluation_scope} IS NOT NULL)`,
    ),
    check('collection_window_range', sql`${t.best_selling_window_days} BETWEEN 7 AND 365`),
    check('collection_seo_title_length', sql`char_length(${t.seo_title}) <= 70`),
    check('collection_seo_description_length', sql`char_length(${t.seo_description}) <= 300`),
    check('collection_product_count_non_negative', sql`${t.product_count} >= 0`),
    uniqueIndex('ux_collection_slug').on(t.environment_id, t.slug),
    uniqueIndex('ux_collection_external_reference')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_collection_kind').on(t.environment_id, t.kind),
    index('ix_collection_rule_fields')
      .using('gin', t.rule_fields)
      .where(sql`${t.kind} = 'smart'`),
    index('ix_collection_status')
      .on(t.environment_id, t.materialization_status)
      .where(sql`${t.materialization_status} <> 'idle'`),
    index('ix_collection_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
  ],
);
export type CollectionRow = typeof collection.$inferSelect;

/** F08 §5.6 `collection_translation`. */
export const collectionTranslation = pgTable(
  'collection_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    collection_id: uuid('collection_id')
      .notNull()
      .references(() => collection.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    description: jsonb('description').$type<Record<string, unknown>>(),
    description_plaintext: text('description_plaintext'),
    background_alt: text('background_alt'),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    slug: text('slug'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.collection_id, t.locale] }),
    check('collection_translation_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    uniqueIndex('ux_collection_translation_slug')
      .on(t.environment_id, t.locale, t.slug)
      .where(sql`${t.slug} IS NOT NULL`),
  ],
);
export type CollectionTranslationRow = typeof collectionTranslation.$inferSelect;

/** F08 §5.7 `collection_rule`: one condition of a smart collection. */
export const collectionRule = pgTable(
  'collection_rule',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    collection_id: uuid('collection_id')
      .notNull()
      .references(() => collection.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    field: text('field').notNull(),
    operator: text('operator').notNull(),
    attribute_id: uuid('attribute_id'),
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'cascade' }),
    value: jsonb('value').$type<Record<string, unknown> | null>(),
    is_negated: boolean('is_negated').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('collection_rule_position_range', sql`${t.position} BETWEEN 0 AND 49`),
    uniqueIndex('ux_collection_rule_position').on(t.environment_id, t.collection_id, t.position),
    index('ix_collection_rule_attribute')
      .on(t.environment_id, t.attribute_id)
      .where(sql`${t.attribute_id} IS NOT NULL`),
    index('ix_collection_rule_ref').using('gin', sql`(${t.value} -> 'ids')`),
  ],
);
export type CollectionRuleRow = typeof collectionRule.$inferSelect;

/** F08 §5.8 `collection_product`: manual members, pins, exclusions and materialized rule rows. */
export const collectionProduct = pgTable(
  'collection_product',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    collection_id: uuid('collection_id')
      .notNull()
      .references(() => collection.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'cascade' }),
    source: text('source', { enum: ['manual', 'rule'] as const }).notNull(),
    is_pinned: boolean('is_pinned').notNull().default(false),
    is_excluded: boolean('is_excluded').notNull().default(false),
    position: integer('position'),
    matched_at: timestamptz('matched_at'),
    added_at: timestamptz('added_at').notNull().defaultNow(),
    added_by_type: text('added_by_type').$type<ActorType>(),
    added_by_id: uuid('added_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('collection_product_pin_or_exclude', sql`NOT (${t.is_pinned} AND ${t.is_excluded})`),
    check('collection_product_position_range', sql`${t.position} IS NULL OR ${t.position} >= 1`),
    uniqueIndex('ux_collection_product').on(
      t.environment_id,
      t.collection_id,
      t.product_id,
      sql`coalesce(${t.channel_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.source,
    ),
    index('ix_collection_product_list').on(
      t.environment_id,
      t.collection_id,
      t.is_excluded,
      sql`${t.is_pinned} DESC`,
      sql`${t.position} NULLS LAST`,
      t.product_id,
    ),
    index('ix_collection_product_product').on(t.environment_id, t.product_id),
    index('ix_collection_product_channel').on(t.environment_id, t.collection_id, t.channel_id),
  ],
);
export type CollectionProductRow = typeof collectionProduct.$inferSelect;

/** F08 §5.9 `collection_channel_listing`. */
export const collectionChannelListing = pgTable(
  'collection_channel_listing',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    collection_id: uuid('collection_id')
      .notNull()
      .references(() => collection.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    is_published: boolean('is_published').notNull().default(false),
    published_at: timestamptz('published_at'),
    unpublish_at: timestamptz('unpublish_at'),
    last_visibility: boolean('last_visibility').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.collection_id, t.channel_id] }),
    check(
      'ccl_unpublish_after_publish',
      sql`${t.unpublish_at} IS NULL OR ${t.published_at} IS NULL OR ${t.unpublish_at} > ${t.published_at}`,
    ),
    index('ccl_schedule_ix')
      .on(t.environment_id, t.published_at)
      .where(sql`${t.is_published}`),
    index('ccl_unpublish_ix')
      .on(t.environment_id, t.unpublish_at)
      .where(sql`${t.unpublish_at} IS NOT NULL`),
    index('ccl_channel_ix').on(t.environment_id, t.channel_id, t.is_published),
  ],
);
export type CollectionChannelListingRow = typeof collectionChannelListing.$inferSelect;

/**
 * The replay queue of §7.2 (NEW, not in the entity registry): products whose membership of a smart
 * collection must be re-evaluated. The worker consumers of F08.10 write it from events; the
 * materializer drains it. Idempotent per (collection, product); the newest `occurred_at` wins.
 */
export const collectionDirtyProduct = pgTable(
  'collection_dirty_product',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    collection_id: uuid('collection_id')
      .notNull()
      .references(() => collection.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id').notNull(),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.collection_id, t.product_id] }),
    index('ix_collection_dirty_env').on(t.environment_id, t.occurred_at),
  ],
);
export type CollectionDirtyProductRow = typeof collectionDirtyProduct.$inferSelect;
