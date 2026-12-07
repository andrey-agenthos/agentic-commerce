// F27 §5.1–5.2, slice F27.2: `storefront_client` and `layout_definition_version`. The layout, revision
// and translation tables (F27.3–F27.5) join this file. One writer: the F27 track.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  pgTable,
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
      sql`${t.preview_url_template} is null or (${t.preview_url_template} ~ '^https://' and char_length(${t.preview_url_template}) <= 2048 and position('{path}' in ${t.preview_url_template}) > 0 and position('{token}' in ${t.preview_url_template}) > 0)`,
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
    definitions: jsonb('definitions').$type<Record<string, unknown>>().notNull(),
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
