// F26 UI localization tables. One writer: the T0-E track.
// Both tables are global (G, 06 §2.2): no tenant column, no RLS. Only the platform writes them
// (the release pipeline through `ui_message.sync_from_source`, the platform console); tenants read
// compiled catalogs. `ui_locale`, `ui_translation` and `ui_catalog_build` (F26.2) reference
// `platform_release` (F02.1); `ui_message.introduced_in_version` stays plain text because the
// message sync of F26.1 may run before the release row exists.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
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
import { timestamptz } from '../columns.js';
import { newId } from '../id.js';
import { platformRelease } from './tenancy.js';

export const UI_NAMESPACE_SURFACES = [
  'dashboard',
  'emails',
  'api_messages',
  'storefront_messages',
  'platform_console',
  'shared',
] as const;
export const UI_NAMESPACE_LOADS = ['eager', 'route', 'on_demand'] as const;

const inList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`);

/** F26 §5.2. */
export const uiNamespace = pgTable(
  'ui_namespace',
  {
    key: text('key').primaryKey(),
    owner_module: text('owner_module').notNull(),
    surface: text('surface', { enum: UI_NAMESPACE_SURFACES }).notNull(),
    load: text('load', { enum: UI_NAMESPACE_LOADS }).notNull().default('route'),
    description: text('description'),
  },
  (t) => [
    check('ui_namespace_key_format', sql`${t.key} ~ '^[a-z][a-z0-9_]{1,31}$'`),
    check('ui_namespace_owner_module_format', sql`${t.owner_module} ~ '^F[0-9]{2}$'`),
    check('ui_namespace_surface_valid', inList('surface', UI_NAMESPACE_SURFACES)),
    check('ui_namespace_load_valid', inList('load', UI_NAMESPACE_LOADS)),
  ],
);

export const UI_PLACEHOLDER_TYPES = [
  'string',
  'number',
  'integer',
  'money',
  'date',
  'time',
  'datetime',
  'relative_time',
  'unit',
  'list',
  'enum_ref',
  'plural',
  'select',
  'tag',
] as const;
export const UI_ELEMENT_KINDS = [
  'button',
  'label',
  'title',
  'heading',
  'tooltip',
  'placeholder',
  'message',
  'toast',
  'email_subject',
  'email_body',
  'enum_label',
  'aria',
  'other',
] as const;
export const UI_OVERRIDE_SCOPES = ['none', 'org', 'environment'] as const;
export const UI_MESSAGE_STATUSES = ['active', 'deprecated', 'removed'] as const;

export interface UiPlaceholder {
  name: string;
  type: (typeof UI_PLACEHOLDER_TYPES)[number];
  example: string | number;
}

/**
 * F26 §5.3. `key` follows BR-F26-01; the CHECK below is its pattern (`MESSAGE_KEY_PATTERN` in
 * `@commerce/messages`), with the error-code and two-segment `errors.<CODE>` cases of the amended
 * rule. `is_overridable` and `override_scope` are kept consistent by a CHECK.
 */
export const uiMessage = pgTable(
  'ui_message',
  {
    key: text('key').primaryKey(),
    namespace: text('namespace')
      .notNull()
      .references(() => uiNamespace.key),
    source_text: text('source_text').notNull(),
    source_hash: text('source_hash').notNull(),
    description: text('description').notNull(),
    placeholders: jsonb('placeholders').$type<UiPlaceholder[]>().notNull().default([]),
    allowed_tags: text('allowed_tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    max_length: smallint('max_length'),
    ui_element: text('ui_element', { enum: UI_ELEMENT_KINDS }).notNull().default('other'),
    is_overridable: boolean('is_overridable').notNull().default(false),
    override_scope: text('override_scope', { enum: UI_OVERRIDE_SCOPES }).notNull().default('none'),
    screenshot_asset_url: text('screenshot_asset_url'),
    status: text('status', { enum: UI_MESSAGE_STATUSES }).notNull().default('active'),
    introduced_in_version: text('introduced_in_version').notNull(),
    deprecated_in_version: text('deprecated_in_version'),
    invalidate_on_change: boolean('invalidate_on_change').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    check(
      'ui_message_key_format',
      sql`${t.key} ~ '^[a-z][a-z0-9_]{1,31}(\\.[a-z0-9_]+){0,4}\\.([a-z0-9_]+|[A-Z][A-Z0-9_]*)$' AND ${t.key} LIKE '%.%'`,
    ),
    check('ui_message_namespace_is_key_prefix', sql`split_part(${t.key}, '.', 1) = ${t.namespace}`),
    check('ui_message_source_text_length', sql`char_length(${t.source_text}) <= 4000`),
    check('ui_message_description_length', sql`char_length(${t.description}) BETWEEN 10 AND 1000`),
    check(
      'ui_message_max_length_range',
      sql`${t.max_length} IS NULL OR ${t.max_length} BETWEEN 1 AND 4000`,
    ),
    check('ui_message_ui_element_valid', inList('ui_element', UI_ELEMENT_KINDS)),
    check('ui_message_override_scope_valid', inList('override_scope', UI_OVERRIDE_SCOPES)),
    check(
      'ui_message_override_consistent',
      sql`${t.is_overridable} = (${t.override_scope} <> 'none') AND (${t.override_scope} <> 'environment' OR ${t.namespace} = 'storefront')`,
    ),
    check('ui_message_status_valid', inList('status', UI_MESSAGE_STATUSES)),
    check(
      'ui_message_screenshot_https',
      sql`${t.screenshot_asset_url} IS NULL OR ${t.screenshot_asset_url} LIKE 'https://%'`,
    ),
    index('ui_message_namespace_status_idx').on(t.namespace, t.status),
    index('ui_message_introduced_idx').on(t.introduced_in_version),
    index('ui_message_source_text_trgm_idx').using('gin', t.source_text.op('gin_trgm_ops')),
  ],
);

export const LOCALE_STATUSES = ['planned', 'alpha', 'beta', 'ga', 'deprecated'] as const;
export const LOCALE_DIRECTIONS = ['ltr', 'rtl'] as const;
export const LOCALE_SURFACES = [
  'dashboard',
  'emails',
  'api_messages',
  'storefront_messages',
  'platform_console',
] as const;
export const LOCALE_VISIBILITIES = ['everyone', 'opt_in', 'internal'] as const;
export const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;

/** `{namespace: 0..1}` plus `_dashboard` and `_overall` (F26 §8.6). */
export type LocaleCompleteness = Record<string, number>;

const subsetOf = (column: string, values: readonly string[]) =>
  sql.raw(`${column} <@ ARRAY[${values.map((v) => `'${v}'`).join(', ')}]::text[]`);

/**
 * F26 §5.1. `fallback_chain` members and cycles cannot be foreign keys; the registry code checks
 * them (`fallbackChainProblem` in `@commerce/messages/catalog`). `completeness` is a cache written
 * by the catalog build.
 */
export const uiLocale = pgTable(
  'ui_locale',
  {
    code: text('code').primaryKey(),
    english_name: text('english_name').notNull(),
    native_name: text('native_name').notNull(),
    direction: text('direction', { enum: LOCALE_DIRECTIONS }).notNull().default('ltr'),
    status: text('status', { enum: LOCALE_STATUSES }).notNull().default('planned'),
    fallback_chain: text('fallback_chain')
      .array()
      .notNull()
      .default(sql`'{en}'::text[]`),
    plural_categories: text('plural_categories').array().notNull(),
    ordinal_categories: text('ordinal_categories').array().notNull(),
    surfaces: text('surfaces')
      .array()
      .notNull()
      .default(sql`'{dashboard,emails,api_messages}'::text[]`),
    is_pseudo: boolean('is_pseudo').notNull().default(false),
    visibility: text('visibility', { enum: LOCALE_VISIBILITIES }).notNull().default('internal'),
    completeness: jsonb('completeness').$type<LocaleCompleteness>().notNull().default({}),
    reviewed_completeness: jsonb('reviewed_completeness')
      .$type<LocaleCompleteness>()
      .notNull()
      .default({}),
    ga_since_version: text('ga_since_version').references(() => platformRelease.version),
    deprecated_at: timestamptz('deprecated_at'),
    deprecation_target: text('deprecation_target').references((): AnyPgColumn => uiLocale.code),
    help_center_base_url: text('help_center_base_url'),
    sort: smallint('sort').notNull().default(100),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    check('ui_locale_code_format', sql`${t.code} ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'`),
    check('ui_locale_english_name_length', sql`char_length(${t.english_name}) BETWEEN 1 AND 64`),
    check('ui_locale_native_name_length', sql`char_length(${t.native_name}) BETWEEN 1 AND 64`),
    check('ui_locale_direction_valid', inList('direction', LOCALE_DIRECTIONS)),
    check('ui_locale_status_valid', inList('status', LOCALE_STATUSES)),
    check('ui_locale_visibility_valid', inList('visibility', LOCALE_VISIBILITIES)),
    check(
      'ui_locale_fallback_chain_valid',
      sql`cardinality(${t.fallback_chain}) BETWEEN 1 AND 4 AND ${t.fallback_chain}[cardinality(${t.fallback_chain})] = 'en'`,
    ),
    check(
      'ui_locale_plural_categories_valid',
      sql`${t.plural_categories} @> ARRAY['other']::text[] AND ${subsetOf('plural_categories', PLURAL_CATEGORIES)}`,
    ),
    check(
      'ui_locale_ordinal_categories_valid',
      sql`${t.ordinal_categories} @> ARRAY['other']::text[] AND ${subsetOf('ordinal_categories', PLURAL_CATEGORIES)}`,
    ),
    check(
      'ui_locale_surfaces_valid',
      sql`cardinality(${t.surfaces}) >= 1 AND ${subsetOf('surfaces', LOCALE_SURFACES)}`,
    ),
    check(
      'ui_locale_help_center_https',
      sql`${t.help_center_base_url} IS NULL OR ${t.help_center_base_url} LIKE 'https://%'`,
    ),
    check(
      'ui_locale_deprecation_consistent',
      sql`${t.deprecation_target} IS NULL OR ${t.deprecation_target} <> ${t.code}`,
    ),
    index('ui_locale_status_sort_idx').on(t.status, t.sort),
  ],
);

export const TRANSLATION_STATUSES = [
  'machine',
  'draft',
  'translated',
  'reviewed',
  'approved',
] as const;
export const TRANSLATION_ORIGINS = ['human', 'machine', 'tms', 'import'] as const;

/**
 * F26 §5.4. One row per (message, locale); `locale <> 'en'` because the English text is the
 * message source. A pseudo-locale is generated, never translated: the console refuses it, the
 * build ignores any row.
 */
export const uiTranslation = pgTable(
  'ui_translation',
  {
    message_key: text('message_key')
      .notNull()
      .references(() => uiMessage.key, { onDelete: 'cascade' }),
    locale: text('locale')
      .notNull()
      .references(() => uiLocale.code),
    text: text('text').notNull(),
    status: text('status', { enum: TRANSLATION_STATUSES }).notNull().default('draft'),
    source_hash: text('source_hash').notNull(),
    origin: text('origin', { enum: TRANSLATION_ORIGINS }).notNull(),
    translator_ref: text('translator_ref'),
    reviewer_ref: text('reviewer_ref'),
    tms_external_id: text('tms_external_id'),
    comment: text('comment'),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.message_key, t.locale], name: 'ui_translation_pkey' }),
    check('ui_translation_locale_not_source', sql`${t.locale} <> 'en'`),
    check('ui_translation_status_valid', inList('status', TRANSLATION_STATUSES)),
    check('ui_translation_origin_valid', inList('origin', TRANSLATION_ORIGINS)),
    check('ui_translation_comment_length', sql`char_length(${t.comment}) <= 1000`),
    index('ui_translation_locale_status_idx').on(t.locale, t.status),
    index('ui_translation_locale_key_idx').on(t.locale, t.message_key, t.source_hash),
  ],
);

export const CATALOG_BUILD_STATUSES = ['building', 'published', 'superseded', 'failed'] as const;

/**
 * F26 §5.6: one compiled namespace catalog of one locale for one platform release. `building`
 * is a build that has been written to storage and awaits publishing (or is still running);
 * publishing makes it `published` and supersedes the previous revision. A failed build has no
 * file: `url` and `content_hash` are empty and `error` says why. The URL is immutable.
 */
export const uiCatalogBuild = pgTable(
  'ui_catalog_build',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    platform_version: text('platform_version')
      .notNull()
      .references(() => platformRelease.version),
    locale: text('locale')
      .notNull()
      .references(() => uiLocale.code),
    namespace: text('namespace')
      .notNull()
      .references(() => uiNamespace.key),
    revision: integer('revision').notNull().default(1),
    content_hash: text('content_hash').notNull(),
    url: text('url').notNull(),
    message_count: integer('message_count').notNull(),
    translated_count: integer('translated_count').notNull(),
    completeness: numeric('completeness', { precision: 5, scale: 4 }).notNull(),
    status: text('status', { enum: CATALOG_BUILD_STATUSES }).notNull().default('building'),
    error: jsonb('error').$type<Record<string, unknown>>(),
    built_at: timestamptz('built_at'),
    published_at: timestamptz('published_at'),
  },
  (t) => [
    uniqueIndex('ui_catalog_build_revision_uq').on(
      t.platform_version,
      t.locale,
      t.namespace,
      t.revision,
    ),
    check('ui_catalog_build_revision_positive', sql`${t.revision} >= 1`),
    check('ui_catalog_build_status_valid', inList('status', CATALOG_BUILD_STATUSES)),
    check(
      'ui_catalog_build_counts',
      sql`${t.message_count} >= 0 AND ${t.translated_count} BETWEEN 0 AND ${t.message_count}`,
    ),
    check('ui_catalog_build_completeness_range', sql`${t.completeness} BETWEEN 0 AND 1`),
    index('ui_catalog_build_published_idx').on(t.platform_version, t.locale, t.status),
  ],
);
