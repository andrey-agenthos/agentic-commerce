// F26 UI localization tables. One writer: the T0-E track.
// Both tables are global (G, 06 §2.2): no tenant column, no RLS. Only the platform writes them
// (the release pipeline through `ui_message.sync_from_source`, the platform console); tenants read
// compiled catalogs. `platform_release` belongs to F02.1 and does not exist yet, so the version
// columns are plain text and F02.1 adds the foreign keys.
import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, pgTable, smallint, text } from 'drizzle-orm/pg-core';
import { timestamptz } from '../columns.js';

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
