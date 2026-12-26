// F27 §5.1–5.4: `storefront_client`, `layout_definition_version` (F27.2), `storefront_layout`
// (F27.3), `storefront_layout_revision` (F27.4) and `storefront_layout_translation` (F27.5).
// One writer: the F27 track.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  integer,
  json,
  jsonb,
  pgTable,
  primaryKey,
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
import { newId } from '../id.js';
import { channel } from './channels.js';
import { environment } from './tenancy.js';

export const storefrontClient = pgTable(
  'storefront_client',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    /** Channel ids this client renders; empty = all channels. Validated by the operations (no array FK). */
    channel_ids: uuid('channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    preview_url_template: text('preview_url_template'),
    active_definition_version_id: uuid('active_definition_version_id').references(
      (): AnyPgColumn => layoutDefinitionVersion.id,
      { onDelete: 'set null' },
    ),
    last_pushed_at: timestamptz('last_pushed_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_storefront_client_key').on(t.environment_id, t.key),
    index('ix_storefront_client_channels').using('gin', t.channel_ids),
    check('storefront_client_key_format', sql`${t.key} ~ '^[a-z][a-z0-9_-]{1,47}$'`),
    check('storefront_client_name_length', sql`char_length(${t.name}) between 1 and 128`),
    check(
      'storefront_client_preview_url',
      sql`${t.preview_url_template} is null or (${t.preview_url_template} ~ '^(https://|http://([a-z0-9-]+[.])*localhost(:[0-9]+)?/)' and char_length(${t.preview_url_template}) <= 2048 and position('{path}' in ${t.preview_url_template}) > 0 and position('{token}' in ${t.preview_url_template}) > 0)`,
    ),
  ],
);

export const layoutDefinitionVersion = pgTable(
  'layout_definition_version',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    storefront_client_id: uuid('storefront_client_id')
      .notNull()
      .references(() => storefrontClient.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    // `json`, not `jsonb`: the order of the fields is the order of the form in the dashboard.
    definitions: json('definitions').$type<Record<string, unknown>>().notNull(),
    definitions_hash: char('definitions_hash', { length: 64 }).notNull(),
    sdk_name: text('sdk_name').notNull(),
    sdk_version: text('sdk_version').notNull(),
    source: jsonb('source').$type<Record<string, unknown>>().notNull().default({}),
    compatibility_report: jsonb('compatibility_report').$type<Record<string, unknown>>().notNull(),
    applied_with_breaking: boolean('applied_with_breaking').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_layout_definition_version_number').on(
      t.environment_id,
      t.storefront_client_id,
      t.number,
    ),
    index('ix_layout_definition_version_hash').on(
      t.environment_id,
      t.storefront_client_id,
      t.definitions_hash,
    ),
    check('layout_definition_version_number_positive', sql`${t.number} >= 1`),
    check(
      'layout_definition_version_sdk_length',
      sql`char_length(${t.sdk_name}) <= 64 and char_length(${t.sdk_version}) <= 64`,
    ),
    check('layout_definition_version_source_size', sql`pg_column_size(${t.source}) <= 4096`),
  ],
);

export const LAYOUT_TARGET_TYPES = [
  'home',
  'custom',
  'product',
  'category',
  'collection',
  'brand',
  'page',
] as const;
export type LayoutTargetType = (typeof LAYOUT_TARGET_TYPES)[number];
export const LAYOUT_ATTENTION_STATES = ['ok', 'needs_attention'] as const;

/** One attention reason (BR-F27-05), rendered through F26 at read time. */
export type LayoutAttentionReason = {
  code: string;
  path: string;
  message_key: string;
  params: Record<string, unknown>;
};

/** F27 §5.3: the draft layout of one (client, target, channel). */
export const storefrontLayout = pgTable(
  'storefront_layout',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    storefront_client_id: uuid('storefront_client_id')
      .notNull()
      .references(() => storefrontClient.id, { onDelete: 'cascade' }),
    target_type: text('target_type', { enum: LAYOUT_TARGET_TYPES }).notNull(),
    /** The entity of `target_type` (per-entity override); validated by the operations. */
    target_id: uuid('target_id'),
    /** `custom`: placement key; `product`/`page`: type slug of a group default. */
    target_key: text('target_key'),
    /** NULL = every channel the client serves. */
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'cascade' }),
    template_key: text('template_key').notNull(),
    draft_document: jsonb('draft_document').$type<Record<string, unknown>>().notNull(),
    draft_definition_version_id: uuid('draft_definition_version_id')
      .notNull()
      .references(() => layoutDefinitionVersion.id),
    has_unpublished_changes: boolean('has_unpublished_changes').notNull().default(true),
    /** The current revision (F27.4); NULL = never published. */
    published_revision_id: uuid('published_revision_id').references(
      (): AnyPgColumn => storefrontLayoutRevision.id,
    ),
    /** Set by `restore_revision`; the next publish records it as `restored_from_revision_id`. */
    draft_restored_from_revision_id: uuid('draft_restored_from_revision_id').references(
      (): AnyPgColumn => storefrontLayoutRevision.id,
      { onDelete: 'set null' },
    ),
    attention_state: text('attention_state', { enum: LAYOUT_ATTENTION_STATES })
      .notNull()
      .default('ok'),
    attention_reasons: jsonb('attention_reasons')
      .$type<LayoutAttentionReason[]>()
      .notNull()
      .default([]),
    /** Part of the preview-token HMAC (F27.4); rotating it revokes links. */
    preview_secret: text('preview_secret').notNull(),
    /** When `storefront_layout.updated` was last emitted: draft writes coalesce it to one per 10 s (§10.1). */
    updated_event_at: timestamptz('updated_event_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_storefront_layout_target').on(
      t.environment_id,
      t.storefront_client_id,
      t.target_type,
      sql`coalesce(${t.target_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`coalesce(${t.target_key}, '')`,
      sql`coalesce(${t.channel_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index('ix_storefront_layout_entity')
      .on(t.environment_id, t.target_type, t.target_id)
      .where(sql`${t.target_id} IS NOT NULL`),
    index('ix_storefront_layout_attention')
      .on(t.environment_id, t.attention_state)
      .where(sql`${t.attention_state} = 'needs_attention'`),
    index('ix_storefront_layout_client').on(t.environment_id, t.storefront_client_id),
    check(
      'storefront_layout_target_shape',
      sql`case ${t.target_type}
        when 'home' then ${t.target_id} is null and ${t.target_key} is null
        when 'custom' then ${t.target_id} is null and ${t.target_key} is not null
        when 'product' then ${t.target_id} is null or ${t.target_key} is null
        when 'page' then ${t.target_id} is null or ${t.target_key} is null
        else ${t.target_key} is null end`,
    ),
    check(
      'storefront_layout_target_key_length',
      sql`${t.target_key} is null or char_length(${t.target_key}) between 1 and 64`,
    ),
    check(
      'storefront_layout_attention_reasons_size',
      sql`jsonb_array_length(${t.attention_reasons}) <= 100`,
    ),
  ],
);

/** F27 §5.4: an immutable published revision of a layout (prefix `lrv`). */
export const storefrontLayoutRevision = pgTable(
  'storefront_layout_revision',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    storefront_layout_id: uuid('storefront_layout_id')
      .notNull()
      .references((): AnyPgColumn => storefrontLayout.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    /** §8.3 without `unplaced`: the published default-locale document. */
    document: jsonb('document').$type<Record<string, unknown>>().notNull(),
    /** `{locale: {node_id: {path: value}}}`, the published translations at publish time (F27.5). */
    translations: jsonb('translations').$type<Record<string, unknown>>().notNull().default({}),
    definition_version_id: uuid('definition_version_id')
      .notNull()
      .references(() => layoutDefinitionVersion.id),
    restored_from_revision_id: uuid('restored_from_revision_id').references(
      (): AnyPgColumn => storefrontLayoutRevision.id,
      { onDelete: 'set null' },
    ),
    published_at: timestamptz('published_at').notNull().defaultNow(),
    published_by_type: text('published_by_type').$type<ActorType>().notNull(),
    published_by_id: uuid('published_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_storefront_layout_revision_number').on(
      t.environment_id,
      t.storefront_layout_id,
      t.number,
    ),
    index('ix_storefront_layout_revision_published_at').on(t.environment_id, t.published_at),
    check('storefront_layout_revision_number_positive', sql`${t.number} >= 1`),
  ],
);

export const LAYOUT_TRANSLATION_STATUSES = ['draft', 'published'] as const;

/** One translated value: the hash of the default-locale value it translated marks it outdated. */
export type LayoutTranslationValue = {
  value: unknown;
  source_hash: string;
  translated_by: 'human' | 'machine';
};

/**
 * F27 §5.5: one locale's translations of a layout. Deviation from 01 §12 (documented there): the
 * translatable fields are defined by storefront code, so values are a map
 * `{node_id: {path: LayoutTranslationValue}}` instead of one column per field.
 */
export const storefrontLayoutTranslation = pgTable(
  'storefront_layout_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    storefront_layout_id: uuid('storefront_layout_id')
      .notNull()
      .references(() => storefrontLayout.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    values: jsonb('values')
      .$type<Record<string, Record<string, LayoutTranslationValue>>>()
      .notNull()
      .default({}),
    status: text('status', { enum: LAYOUT_TRANSLATION_STATUSES }).notNull().default('draft'),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.storefront_layout_id, t.locale] }),
    index('ix_storefront_layout_translation_status').on(t.environment_id, t.locale, t.status),
    check('storefront_layout_translation_size', sql`pg_column_size(${t.values}) <= 524288`),
  ],
);
