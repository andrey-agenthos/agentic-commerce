import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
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
import { attribute, attributeGroup } from './attributes.js';
import { category } from './categories.js';
import { brand, collection } from './collections.js';
import { channel } from './channels.js';
import { asset } from './media.js';
import { product } from './products.js';
import { environment } from './tenancy.js';

// F21 content: page types and pages (slice F21.3, MVP part) and the attribute assignment of page
// types (`page_type_attribute`, F21.2).

export const STRUCTURED_DATA_TYPES = [
  'none',
  'web_page',
  'article',
  'blog_posting',
  'news_article',
  'faq_page',
  'about_page',
  'contact_page',
  'collection_page',
  'local_business',
  'store',
  'person',
  'how_to',
] as const;
export const PAGE_DEFAULT_SORTS = [
  'published_at_desc',
  'title_asc',
  'sort_asc',
  'updated_at_desc',
] as const;
export const SITEMAP_CHANGEFREQS = [
  'always',
  'hourly',
  'daily',
  'weekly',
  'monthly',
  'yearly',
  'never',
] as const;
export const PAGE_STATUSES = ['draft', 'published', 'archived'] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];
export const CHANNEL_VISIBILITIES = ['all', 'selected'] as const;
const TRANSLATION_STATUSES = ['draft', 'published'] as const;
const TRANSLATED_BY = ['human', 'machine'] as const;

/** F21 §5.1 `page_type`: a content model. */
export const pageType = pgTable(
  'page_type',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    icon: text('icon'),
    is_routable: boolean('is_routable').notNull().default(true),
    url_prefix: text('url_prefix'),
    url_prefix_translations: jsonb('url_prefix_translations')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    has_content: boolean('has_content').notNull().default(true),
    allowed_blocks: text('allowed_blocks').array(),
    is_hierarchical: boolean('is_hierarchical').notNull().default(false),
    nested_urls: boolean('nested_urls').notNull().default(false),
    structured_data_type: text('structured_data_type', { enum: STRUCTURED_DATA_TYPES })
      .notNull()
      .default('web_page'),
    role_attribute_map: jsonb('role_attribute_map')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    default_sort: text('default_sort', { enum: PAGE_DEFAULT_SORTS })
      .notNull()
      .default('published_at_desc'),
    include_in_sitemap: boolean('include_in_sitemap').notNull().default(true),
    sitemap_priority: numeric('sitemap_priority', { precision: 2, scale: 1 }),
    sitemap_changefreq: text('sitemap_changefreq', { enum: SITEMAP_CHANGEFREQS }),
    template_hint: text('template_hint'),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    check('page_type_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 128`),
    check('page_type_description_length', sql`char_length(${t.description}) <= 1000`),
    check(
      'page_type_url_prefix_format',
      sql`${t.url_prefix} IS NULL OR ${t.url_prefix} = '' OR (char_length(${t.url_prefix}) <= 100 AND ${t.url_prefix} ~ '^[a-z0-9]+(-[a-z0-9]+)*(/[a-z0-9]+(-[a-z0-9]+)*)*$')`,
    ),
    check(
      'page_type_routable_prefix',
      sql`(${t.is_routable} AND ${t.url_prefix} IS NOT NULL) OR (NOT ${t.is_routable} AND ${t.url_prefix} IS NULL)`,
    ),
    check('page_type_nested_needs_hierarchy', sql`NOT ${t.nested_urls} OR ${t.is_hierarchical}`),
    check(
      'page_type_sitemap_priority_range',
      sql`${t.sitemap_priority} IS NULL OR ${t.sitemap_priority} BETWEEN 0 AND 1`,
    ),
    check('page_type_template_hint_length', sql`char_length(${t.template_hint}) <= 64`),
    uniqueIndex('ux_page_type_slug').on(t.environment_id, t.slug),
    uniqueIndex('ux_page_type_url_prefix')
      .on(t.environment_id, t.url_prefix)
      .where(sql`${t.is_routable}`),
  ],
);
export type PageTypeRow = typeof pageType.$inferSelect;

/** F21 §5.2 `page_type_attribute`: F06 attributes of a page type (mirrors `product_type_attribute`). */
export const pageTypeAttribute = pgTable(
  'page_type_attribute',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    page_type_id: uuid('page_type_id')
      .notNull()
      .references(() => pageType.id, { onDelete: 'cascade' }),
    attribute_id: uuid('attribute_id')
      .notNull()
      .references(() => attribute.id, { onDelete: 'cascade' }),
    attribute_group_id: uuid('attribute_group_id').references(() => attributeGroup.id, {
      onDelete: 'set null',
    }),
    sort: integer('sort').notNull().default(0),
    is_required: boolean('is_required'),
    is_filterable: boolean('is_filterable').notNull().default(false),
    is_list_column: boolean('is_list_column').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.page_type_id, t.attribute_id] }),
    check('page_type_attribute_sort', sql`${t.sort} >= 0`),
    index('ix_page_type_attribute_attribute').on(t.environment_id, t.attribute_id),
  ],
);
export type PageTypeAttributeRow = typeof pageTypeAttribute.$inferSelect;

/** F21 §5.3 `page` (soft delete). */
export const page = pgTable(
  'page',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    page_type_id: uuid('page_type_id')
      .notNull()
      .references(() => pageType.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    slug: text('slug').notNull(),
    content: jsonb('content').$type<Record<string, unknown>>(),
    content_plaintext: text('content_plaintext'),
    excerpt: text('excerpt'),
    word_count: integer('word_count').notNull().default(0),
    status: text('status', { enum: PAGE_STATUSES }).notNull().default('draft'),
    published_at: timestamptz('published_at'),
    unpublish_at: timestamptz('unpublish_at'),
    first_published_at: timestamptz('first_published_at'),
    channel_visibility: text('channel_visibility', { enum: CHANNEL_VISIBILITIES })
      .notNull()
      .default('all'),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    parent_page_id: uuid('parent_page_id').references((): AnyPgColumn => page.id, {
      onDelete: 'set null',
    }),
    path_ids: uuid('path_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    sort: integer('sort').notNull().default(0),
    template: text('template'),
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
    external_reference: text('external_reference'),
    preview_secret: text('preview_secret'),
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('page_title_length', sql`char_length(${t.title}) BETWEEN 1 AND 255`),
    check('page_slug_length', sql`char_length(${t.slug}) BETWEEN 1 AND 255`),
    check('page_excerpt_length', sql`char_length(${t.excerpt}) <= 500`),
    check('page_seo_title_length', sql`char_length(${t.seo_title}) <= 70`),
    check('page_seo_description_length', sql`char_length(${t.seo_description}) <= 300`),
    check('page_template_length', sql`char_length(${t.template}) <= 64`),
    check(
      'page_published_has_date',
      sql`${t.status} <> 'published' OR ${t.published_at} IS NOT NULL`,
    ),
    check(
      'page_unpublish_after_publish',
      sql`${t.unpublish_at} IS NULL OR ${t.published_at} IS NULL OR ${t.unpublish_at} > ${t.published_at}`,
    ),
    check(
      'page_selected_channels',
      sql`${t.channel_visibility} = 'all' OR cardinality(${t.channel_ids}) > 0`,
    ),
    uniqueIndex('ux_page_slug')
      .on(t.environment_id, t.slug)
      .where(sql`${t.deleted_at} IS NULL`),
    uniqueIndex('ux_page_external_reference')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL AND ${t.deleted_at} IS NULL`),
    index('ix_page_type_status')
      .on(t.environment_id, t.page_type_id, t.status, t.published_at.desc())
      .where(sql`${t.deleted_at} IS NULL`),
    index('ix_page_parent').on(t.environment_id, t.parent_page_id, t.sort),
    index('ix_page_channels').using('gin', t.channel_ids),
    index('ix_page_schedule').on(t.status, t.published_at),
    index('ix_page_unpublish')
      .on(t.environment_id, t.unpublish_at)
      .where(sql`${t.unpublish_at} IS NOT NULL`),
    index('ix_page_title_trgm').using('gin', sql`${t.title} gin_trgm_ops`),
  ],
);
export type PageRow = typeof page.$inferSelect;

/** F21 §5.4 `page_translation`. */
export const pageTranslation = pgTable(
  'page_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    page_id: uuid('page_id')
      .notNull()
      .references(() => page.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    title: text('title'),
    slug: text('slug'),
    content: jsonb('content').$type<Record<string, unknown>>(),
    content_plaintext: text('content_plaintext'),
    excerpt: text('excerpt'),
    seo_title: text('seo_title'),
    seo_description: text('seo_description'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.page_id, t.locale] }),
    check('page_translation_title_length', sql`char_length(${t.title}) <= 255`),
    check('page_translation_excerpt_length', sql`char_length(${t.excerpt}) <= 500`),
    check('page_translation_seo_title_length', sql`char_length(${t.seo_title}) <= 70`),
    check('page_translation_seo_description_length', sql`char_length(${t.seo_description}) <= 300`),
    uniqueIndex('ux_page_translation_slug')
      .on(t.environment_id, t.locale, t.slug)
      .where(sql`${t.slug} IS NOT NULL`),
    index('ix_page_translation_status').on(t.environment_id, t.locale, t.status),
  ],
);
export type PageTranslationRow = typeof pageTranslation.$inferSelect;

// F21 menus (slice F21.7, MVP part): `menu`, `menu_item`, `menu_item_translation` (§5.5–5.7).

export const MENU_PLACEMENTS = [
  'header',
  'footer',
  'mobile',
  'sidebar',
  'account',
  'checkout',
  'custom',
] as const;
export const MENU_LINK_TYPES = [
  'category',
  'collection',
  'page',
  'product',
  'brand',
  'url',
  'none',
] as const;
export type MenuLinkType = (typeof MENU_LINK_TYPES)[number];
export const MENU_BADGE_STYLES = ['default', 'highlight', 'sale', 'new'] as const;
export const MENU_RELS = ['nofollow', 'noopener', 'noreferrer', 'sponsored', 'ugc'] as const;

/** F21 §5.5 `menu`. */
export const menu = pgTable(
  'menu',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    placement: text('placement', { enum: MENU_PLACEMENTS }).notNull().default('custom'),
    description: text('description'),
    max_depth: integer('max_depth').notNull().default(3),
    channel_visibility: text('channel_visibility', { enum: CHANNEL_VISIBILITIES })
      .notNull()
      .default('all'),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    hide_unavailable_targets: boolean('hide_unavailable_targets').notNull().default(true),
    item_count: integer('item_count').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    check('menu_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 128`),
    check('menu_description_length', sql`char_length(${t.description}) <= 500`),
    check('menu_max_depth_range', sql`${t.max_depth} BETWEEN 1 AND 5`),
    check('menu_item_count_range', sql`${t.item_count} BETWEEN 0 AND 500`),
    check(
      'menu_selected_channels',
      sql`${t.channel_visibility} = 'all' OR cardinality(${t.channel_ids}) > 0`,
    ),
    uniqueIndex('ux_menu_slug').on(t.environment_id, t.slug),
  ],
);
export type MenuRow = typeof menu.$inferSelect;

/** F21 §5.6 `menu_item`: one node of a menu tree. */
export const menuItem = pgTable(
  'menu_item',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    menu_id: uuid('menu_id')
      .notNull()
      .references(() => menu.id, { onDelete: 'cascade' }),
    parent_id: uuid('parent_id').references((): AnyPgColumn => menuItem.id, {
      onDelete: 'cascade',
    }),
    depth: integer('depth').notNull().default(0),
    sort: integer('sort').notNull().default(0),
    name: text('name').notNull(),
    link_type: text('link_type', { enum: MENU_LINK_TYPES }).notNull(),
    category_id: uuid('category_id').references(() => category.id, { onDelete: 'cascade' }),
    collection_id: uuid('collection_id').references(() => collection.id, { onDelete: 'cascade' }),
    page_id: uuid('page_id').references(() => page.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id').references(() => product.id, { onDelete: 'cascade' }),
    brand_id: uuid('brand_id').references(() => brand.id, { onDelete: 'cascade' }),
    url: text('url'),
    use_target_name: boolean('use_target_name').notNull().default(false),
    open_in_new_tab: boolean('open_in_new_tab').notNull().default(false),
    rel: text('rel')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    badge: text('badge'),
    badge_style: text('badge_style', { enum: MENU_BADGE_STYLES }),
    image_asset_id: uuid('image_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    description: text('description'),
    style_hint: text('style_hint'),
    is_visible: boolean('is_visible').notNull().default(true),
    channel_visibility: text('channel_visibility', { enum: CHANNEL_VISIBILITIES })
      .notNull()
      .default('all'),
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    visible_from: timestamptz('visible_from'),
    visible_until: timestamptz('visible_until'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('menu_item_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 128`),
    check('menu_item_depth_range', sql`${t.depth} BETWEEN 0 AND 4`),
    check('menu_item_url_length', sql`char_length(${t.url}) <= 2048`),
    check('menu_item_badge_length', sql`char_length(${t.badge}) <= 24`),
    check('menu_item_description_length', sql`char_length(${t.description}) <= 255`),
    check('menu_item_style_hint_length', sql`char_length(${t.style_hint}) <= 64`),
    check(
      'menu_item_one_target',
      sql`(${t.category_id} IS NOT NULL) = (${t.link_type} = 'category')
        AND (${t.collection_id} IS NOT NULL) = (${t.link_type} = 'collection')
        AND (${t.page_id} IS NOT NULL) = (${t.link_type} = 'page')
        AND (${t.product_id} IS NOT NULL) = (${t.link_type} = 'product')
        AND (${t.brand_id} IS NOT NULL) = (${t.link_type} = 'brand')
        AND (${t.url} IS NOT NULL) = (${t.link_type} = 'url')`,
    ),
    check(
      'menu_item_visible_window',
      sql`${t.visible_from} IS NULL OR ${t.visible_until} IS NULL OR ${t.visible_until} > ${t.visible_from}`,
    ),
    index('ix_menu_item_tree').on(t.environment_id, t.menu_id, t.parent_id, t.sort),
    index('ix_menu_item_category').on(t.environment_id, t.category_id),
    index('ix_menu_item_collection').on(t.environment_id, t.collection_id),
    index('ix_menu_item_page').on(t.environment_id, t.page_id),
    index('ix_menu_item_product').on(t.environment_id, t.product_id),
    index('ix_menu_item_brand').on(t.environment_id, t.brand_id),
  ],
);
export type MenuItemRow = typeof menuItem.$inferSelect;

/** F21 §5.7 `menu_item_translation`. */
export const menuItemTranslation = pgTable(
  'menu_item_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    menu_item_id: uuid('menu_item_id')
      .notNull()
      .references(() => menuItem.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    badge: text('badge'),
    description: text('description'),
    url: text('url'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.menu_item_id, t.locale] }),
    check('menu_item_translation_name_length', sql`char_length(${t.name}) <= 128`),
    check('menu_item_translation_badge_length', sql`char_length(${t.badge}) <= 24`),
    check('menu_item_translation_description_length', sql`char_length(${t.description}) <= 255`),
    check('menu_item_translation_url_length', sql`char_length(${t.url}) <= 2048`),
  ],
);
export type MenuItemTranslationRow = typeof menuItemTranslation.$inferSelect;

// F21 redirects (slice F21.5, MVP part): `url_redirect` (§5.8).

export const REDIRECT_MATCH_TYPES = ['exact', 'prefix', 'pattern'] as const;
export const REDIRECT_TARGET_TYPES = ['path', 'url', 'entity', 'none'] as const;
export const REDIRECT_ENTITY_TYPES = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'home',
] as const;
export const REDIRECT_DISABLED_REASONS = [
  'manual',
  'reclaimed',
  'target_deleted',
  'loop_detected',
  'expired',
] as const;
export const REDIRECT_ORIGINS = [
  'manual',
  'auto_slug_change',
  'auto_path_change',
  'auto_delete',
  'import',
  'app',
  'migration',
] as const;

/** F21 §5.8 `url_redirect`. */
export const urlRedirect = pgTable(
  'url_redirect',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    match_type: text('match_type', { enum: REDIRECT_MATCH_TYPES }).notNull().default('exact'),
    source_path: text('source_path').notNull(),
    source_path_normalized: text('source_path_normalized').notNull(),
    match_query: boolean('match_query').notNull().default(false),
    case_sensitive: boolean('case_sensitive').notNull().default(false),
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'cascade' }),
    locale: text('locale'),
    apply_to_locale_variants: boolean('apply_to_locale_variants').notNull().default(true),
    target_type: text('target_type', { enum: REDIRECT_TARGET_TYPES }).notNull(),
    target_path: text('target_path'),
    target_url: text('target_url'),
    target_entity_type: text('target_entity_type', { enum: REDIRECT_ENTITY_TYPES }),
    target_entity_id: uuid('target_entity_id'),
    status_code: integer('status_code').notNull().default(301),
    preserve_query: boolean('preserve_query').notNull().default(true),
    preserve_suffix: boolean('preserve_suffix').notNull().default(true),
    is_forced: boolean('is_forced').notNull().default(false),
    is_enabled: boolean('is_enabled').notNull().default(true),
    disabled_reason: text('disabled_reason', { enum: REDIRECT_DISABLED_REASONS }),
    priority: integer('priority').notNull().default(100),
    origin: text('origin', { enum: REDIRECT_ORIGINS }).notNull().default('manual'),
    origin_entity_type: text('origin_entity_type'),
    origin_entity_id: uuid('origin_entity_id'),
    starts_at: timestamptz('starts_at'),
    expires_at: timestamptz('expires_at'),
    note: text('note'),
    hit_count: bigint('hit_count', { mode: 'number' }).notNull().default(0),
    last_hit_at: timestamptz('last_hit_at'),
    // FK to F23 `import_job` when F23 is built.
    import_job_id: uuid('import_job_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'url_redirect_source_path',
      sql`left(${t.source_path}, 1) = '/' AND char_length(${t.source_path}) <= 2048`,
    ),
    check('url_redirect_status_code', sql`${t.status_code} IN (301, 302, 307, 308, 410)`),
    check('url_redirect_gone', sql`(${t.status_code} = 410) = (${t.target_type} = 'none')`),
    check(
      'url_redirect_target',
      sql`(${t.target_path} IS NOT NULL) = (${t.target_type} = 'path')
        AND (${t.target_url} IS NOT NULL) = (${t.target_type} = 'url')
        AND (${t.target_entity_type} IS NOT NULL) = (${t.target_type} = 'entity')
        AND (${t.target_entity_id} IS NULL OR ${t.target_type} = 'entity')`,
    ),
    check('url_redirect_match_query', sql`${t.match_type} = 'exact' OR NOT ${t.match_query}`),
    check('url_redirect_priority', sql`${t.priority} BETWEEN 0 AND 1000`),
    check(
      'url_redirect_window',
      sql`${t.expires_at} IS NULL OR ${t.starts_at} IS NULL OR ${t.expires_at} > ${t.starts_at}`,
    ),
    check('url_redirect_note_length', sql`char_length(${t.note}) <= 500`),
    uniqueIndex('ux_url_redirect_source')
      .on(
        t.environment_id,
        t.match_type,
        t.source_path_normalized,
        sql`coalesce(${t.channel_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`coalesce(${t.locale}, '')`,
      )
      .where(sql`${t.is_enabled}`),
    index('ix_url_redirect_target_entity').on(
      t.environment_id,
      t.target_entity_type,
      t.target_entity_id,
    ),
    index('ix_url_redirect_origin_entity').on(
      t.environment_id,
      t.origin_entity_type,
      t.origin_entity_id,
    ),
    index('ix_url_redirect_rules')
      .on(t.environment_id, t.match_type, t.priority)
      .where(sql`${t.match_type} <> 'exact' AND ${t.is_enabled}`),
    index('ix_url_redirect_last_hit').on(t.environment_id, t.last_hit_at),
    index('ix_url_redirect_source_trgm').using('gin', sql`${t.source_path} gin_trgm_ops`),
    index('ix_url_redirect_target_path')
      .on(t.environment_id, t.target_path)
      .where(sql`${t.target_type} = 'path'`),
  ],
);
export type UrlRedirectRow = typeof urlRedirect.$inferSelect;

// F21 §5.9 SEO settings (F21.4): one row per environment, written on the first update.

export const SEO_LOCALE_URL_STRATEGIES = [
  'none',
  'path_prefix',
  'subdomain',
  'channel_domain',
] as const;
export const SEO_HREFLANG_STRATEGIES = ['none', 'channel_locales', 'hreflang_groups'] as const;
export const SEO_CANONICAL_STRATEGIES = ['self', 'primary_channel'] as const;

/** §8.3.1 default URL patterns (categories use the F08 `/c/` route prefix). */
export const DEFAULT_URL_PATTERNS = {
  home: '/',
  product: '/products/{slug}',
  category: '/c/{path}',
  collection: '/collections/{slug}',
  brand: '/brands/{slug}',
  page: '/{page_type.url_prefix}/{slug}',
  search: '/search',
  variant_param: 'variant',
};
/** §8.5 default title templates. */
export const DEFAULT_TITLE_TEMPLATES: Record<string, Record<string, string>> = {
  product: { default: '{name} | {store_name}' },
  category: { default: '{name} | {store_name}' },
  collection: { default: '{name} | {store_name}' },
  brand: { default: '{name} | {store_name}' },
  page: { default: '{title} | {store_name}' },
  home: { default: '{store_name}' },
};
export const DEFAULT_STRUCTURED_DATA_ENABLED = {
  product: true,
  category: true,
  collection: true,
  brand: true,
  page: true,
  organization: true,
  website: true,
  breadcrumbs: true,
};
export const DEFAULT_WEBSITE_SEARCH_ACTION = {
  enabled: true,
  target_template: '{storefront_url}/search?q={search_term_string}',
};
export const DEFAULT_BREADCRUMBS = {
  enabled: true,
  include_home: true,
  home_label: { en: 'Home' },
};
export const DEFAULT_DELETED_ENTITY_BEHAVIOR = {
  product: 'redirect_parent',
  category: 'redirect_parent',
  collection: 'gone',
  brand: 'gone',
  page: 'gone',
};

type JsonObject = Record<string, unknown>;

export const seoSettings = pgTable(
  'seo_settings',
  {
    environment_id: environmentId()
      .primaryKey()
      .references(() => environment.id, { onDelete: 'cascade' }),
    url_patterns: jsonb('url_patterns')
      .$type<Record<string, string>>()
      .notNull()
      .default(DEFAULT_URL_PATTERNS),
    locale_url_strategy: text('locale_url_strategy', { enum: SEO_LOCALE_URL_STRATEGIES })
      .notNull()
      .default('path_prefix'),
    prefix_default_locale: boolean('prefix_default_locale').notNull().default(false),
    trailing_slash: text('trailing_slash', { enum: ['never', 'always'] })
      .notNull()
      .default('never'),
    lowercase_paths: boolean('lowercase_paths').notNull().default(true),
    title_templates: jsonb('title_templates')
      .$type<Record<string, Record<string, string>>>()
      .notNull()
      .default(DEFAULT_TITLE_TEMPLATES),
    description_templates: jsonb('description_templates')
      .$type<Record<string, Record<string, string>>>()
      .notNull()
      .default({}),
    apply_template_to_custom_titles: boolean('apply_template_to_custom_titles')
      .notNull()
      .default(false),
    default_meta_description: jsonb('default_meta_description')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    default_og_image_asset_id: uuid('default_og_image_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    twitter_site: text('twitter_site'),
    facebook_app_id: text('facebook_app_id'),
    verification_tags: jsonb('verification_tags')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    robots_txt: jsonb('robots_txt').$type<Record<string, string>>().notNull().default({}),
    sitemap_config: jsonb('sitemap_config').$type<JsonObject>().notNull().default({}),
    hreflang_strategy: text('hreflang_strategy', { enum: SEO_HREFLANG_STRATEGIES })
      .notNull()
      .default('channel_locales'),
    hreflang_groups: jsonb('hreflang_groups').$type<JsonObject[]>().notNull().default([]),
    canonical_strategy: text('canonical_strategy', { enum: SEO_CANONICAL_STRATEGIES })
      .notNull()
      .default('self'),
    primary_channel_id: uuid('primary_channel_id').references(() => channel.id, {
      onDelete: 'set null',
    }),
    organization: jsonb('organization').$type<JsonObject>().notNull().default({}),
    website_search_action: jsonb('website_search_action')
      .$type<{ enabled: boolean; target_template: string }>()
      .notNull()
      .default(DEFAULT_WEBSITE_SEARCH_ACTION),
    breadcrumbs: jsonb('breadcrumbs')
      .$type<{ enabled: boolean; include_home: boolean; home_label: Record<string, string> }>()
      .notNull()
      .default(DEFAULT_BREADCRUMBS),
    structured_data_enabled: jsonb('structured_data_enabled')
      .$type<Record<string, boolean>>()
      .notNull()
      .default(DEFAULT_STRUCTURED_DATA_ENABLED),
    auto_redirect_on_slug_change: boolean('auto_redirect_on_slug_change').notNull().default(true),
    deleted_entity_behavior: jsonb('deleted_entity_behavior')
      .$type<Record<string, string>>()
      .notNull()
      .default(DEFAULT_DELETED_ENTITY_BEHAVIOR),
    audit_config: jsonb('audit_config').$type<JsonObject>().notNull().default({}),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'seo_settings_twitter_site',
      sql`${t.twitter_site} IS NULL OR ${t.twitter_site} ~ '^@[A-Za-z0-9_]{1,15}$'`,
    ),
    check(
      'seo_settings_facebook_app_id',
      sql`${t.facebook_app_id} IS NULL OR ${t.facebook_app_id} ~ '^[0-9]{1,32}$'`,
    ),
  ],
);
export type SeoSettingsRow = typeof seoSettings.$inferSelect;

// F21 §5.10–5.11 SEO audit (F21.10): one row per run and the current state of every issue,
// upserted per run by fingerprint.

export const SEO_AUDIT_TRIGGERS = ['schedule', 'manual', 'api'] as const;
export const SEO_AUDIT_RUN_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'canceled',
] as const;
export const SEO_AUDIT_SEVERITIES = ['error', 'warning', 'info'] as const;
export const SEO_AUDIT_ISSUE_STATUSES = ['open', 'ignored', 'resolved'] as const;
export const SEO_AUDIT_ENTITY_TYPES = [
  'product',
  'product_variant',
  'category',
  'collection',
  'brand',
  'page',
  'menu_item',
  'url_redirect',
  'asset',
  'seo_settings',
] as const;

export const seoAuditRun = pgTable(
  'seo_audit_run',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    trigger: text('trigger', { enum: SEO_AUDIT_TRIGGERS }).notNull(),
    scope: jsonb('scope').$type<JsonObject>().notNull().default({}),
    status: text('status', { enum: SEO_AUDIT_RUN_STATUSES }).notNull().default('queued'),
    progress: jsonb('progress').$type<JsonObject>().notNull().default({}),
    summary: jsonb('summary').$type<JsonObject>().notNull().default({}),
    started_at: timestamptz('started_at'),
    finished_at: timestamptz('finished_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
    error_message: text('error_message'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_seo_audit_run_created').on(t.environment_id, t.created_at.desc()),
  ],
);
export type SeoAuditRunRow = typeof seoAuditRun.$inferSelect;

export const seoAuditIssue = pgTable(
  'seo_audit_issue',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    fingerprint: text('fingerprint').notNull(),
    code: text('code').notNull(),
    severity: text('severity', { enum: SEO_AUDIT_SEVERITIES }).notNull(),
    entity_type: text('entity_type', { enum: SEO_AUDIT_ENTITY_TYPES }).notNull(),
    entity_id: uuid('entity_id').notNull(),
    entity_label: text('entity_label').notNull(),
    channel_id: uuid('channel_id'),
    locale: text('locale'),
    details: jsonb('details').$type<JsonObject>().notNull().default({}),
    /** md5 of `details`: an ignored issue re-opens when its details change (AC-F21-27). */
    details_hash: text('details_hash').notNull(),
    status: text('status', { enum: SEO_AUDIT_ISSUE_STATUSES }).notNull().default('open'),
    ignored_reason: text('ignored_reason'),
    ignored_by_type: text('ignored_by_type').$type<ActorType>(),
    ignored_by_id: uuid('ignored_by_id'),
    first_seen_run_id: uuid('first_seen_run_id')
      .notNull()
      .references(() => seoAuditRun.id, { onDelete: 'cascade' }),
    last_seen_run_id: uuid('last_seen_run_id')
      .notNull()
      .references(() => seoAuditRun.id, { onDelete: 'cascade' }),
    first_seen_at: timestamptz('first_seen_at').notNull(),
    last_seen_at: timestamptz('last_seen_at').notNull(),
    resolved_at: timestamptz('resolved_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_seo_audit_issue_fingerprint').on(t.environment_id, t.fingerprint),
    index('ix_seo_audit_issue_status').on(t.environment_id, t.status, t.severity, t.code),
    index('ix_seo_audit_issue_entity').on(t.environment_id, t.entity_type, t.entity_id),
    check('seo_audit_issue_label', sql`char_length(${t.entity_label}) <= 255`),
    check(
      'seo_audit_issue_reason',
      sql`${t.ignored_reason} IS NULL OR char_length(${t.ignored_reason}) <= 500`,
    ),
  ],
);
export type SeoAuditIssueRow = typeof seoAuditIssue.$inferSelect;
