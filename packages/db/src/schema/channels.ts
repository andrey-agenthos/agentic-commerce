import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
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
import { country, currency } from './reference-data.js';
import { environment } from './tenancy.js';

// F05 §5.2–5.5, slice F05.3: `channel`, `channel_country`, `channel_locale` and the minimal
// `environment_locale` (the default row; F05.7 adds the rest of the locale operations).
// `owner_app_id` and `integration_connection_id` are plain uuids until F04 `app` and F24
// `integration_connection` exist to reference.

export const CHANNEL_TYPES = [
  'online_store',
  'marketplace',
  'pos',
  'b2b',
  'mobile_app',
  'social',
  'other',
] as const;
export const CHANNEL_STATUSES = ['active', 'inactive', 'deleting'] as const;
export const TEXT_DIRECTIONS = ['ltr', 'rtl'] as const;

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

export const environmentLocale = pgTable(
  'environment_locale',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    is_default: boolean('is_default').notNull().default(false),
    display_name: text('display_name'),
    fallback_locale: text('fallback_locale'),
    is_active: boolean('is_active').notNull().default(true),
    text_direction: text('text_direction', { enum: TEXT_DIRECTIONS }).notNull().default('ltr'),
    sort_order: integer('sort_order').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.locale] }),
    foreignKey({
      columns: [t.environment_id, t.fallback_locale],
      foreignColumns: [t.environment_id, t.locale],
      name: 'environment_locale_fallback_fk',
    }),
    uniqueIndex('uq_env_locale_default')
      .on(t.environment_id)
      .where(sql`${t.is_default}`),
    check(
      'environment_locale_not_own_fallback',
      sql`${t.fallback_locale} is distinct from ${t.locale}`,
    ),
    check('environment_locale_default_active', sql`not ${t.is_default} or ${t.is_active}`),
    check('environment_locale_display_name_length', sql`char_length(${t.display_name}) <= 64`),
    oneOf('environment_locale_direction_enum', t.text_direction, TEXT_DIRECTIONS),
  ],
);

export const channel = pgTable(
  'channel',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    code: text('code').notNull(),
    channel_type: text('channel_type', { enum: CHANNEL_TYPES }).notNull().default('online_store'),
    description: text('description'),
    currency_code: char('currency_code', { length: 3 })
      .notNull()
      .references(() => currency.code),
    default_country: char('default_country', { length: 2 })
      .notNull()
      .references(() => country.code),
    default_locale: text('default_locale').notNull(),
    status: text('status', { enum: CHANNEL_STATUSES }).notNull().default('inactive'),
    status_reason: text('status_reason'),
    first_activated_at: timestamptz('first_activated_at'),
    activated_at: timestamptz('activated_at'),
    deactivated_at: timestamptz('deactivated_at'),
    is_default: boolean('is_default').notNull().default(false),
    timezone: text('timezone'),
    storefront_base_url: text('storefront_base_url'),
    url_templates: jsonb('url_templates').$type<Record<string, string>>().notNull().default({}),
    allowed_origins: text('allowed_origins')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    owner_app_id: uuid('owner_app_id'),
    integration_connection_id: uuid('integration_connection_id'),
    color: text('color'),
    sort_order: integer('sort_order').notNull().default(0),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_channel_slug').on(t.environment_id, t.slug),
    uniqueIndex('uq_channel_code').on(t.environment_id, t.code),
    uniqueIndex('uq_channel_name').on(t.environment_id, sql`lower(${t.name})`),
    uniqueIndex('uq_channel_default')
      .on(t.environment_id)
      .where(sql`${t.is_default}`),
    uniqueIndex('uq_channel_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} is not null`),
    index('ix_channel_status').on(t.environment_id, t.status, t.sort_order),
    foreignKey({
      columns: [t.environment_id, t.default_locale],
      foreignColumns: [environmentLocale.environment_id, environmentLocale.locale],
      name: 'channel_default_locale_fk',
    }),
    check('channel_name_length', sql`char_length(${t.name}) between 1 and 100`),
    check(
      'channel_slug_format',
      sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${t.slug}) <= 64`,
    ),
    check('channel_code_format', sql`${t.code} ~ '^[A-Z0-9]{1,10}$'`),
    check('channel_description_length', sql`char_length(${t.description}) <= 1000`),
    check('channel_color_format', sql`${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
    check(
      'channel_base_url_format',
      sql`${t.storefront_base_url} is null or (${t.storefront_base_url} ~ '^https?://' and ${t.storefront_base_url} !~ '/$' and char_length(${t.storefront_base_url}) <= 2048)`,
    ),
    check('channel_allowed_origins_size', sql`cardinality(${t.allowed_origins}) <= 20`),
    oneOf('channel_type_enum', t.channel_type, CHANNEL_TYPES),
    oneOf('channel_status_enum', t.status, CHANNEL_STATUSES),
  ],
);

export const channelCountry = pgTable(
  'channel_country',
  {
    environment_id: environmentId(),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    country_code: char('country_code', { length: 2 })
      .notNull()
      .references(() => country.code),
    sort_order: integer('sort_order').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.channel_id, t.country_code] }),
    index('ix_channel_country_country').on(t.environment_id, t.country_code),
  ],
);

export const channelLocale = pgTable(
  'channel_locale',
  {
    environment_id: environmentId(),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    sort_order: integer('sort_order').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.channel_id, t.locale] }),
    foreignKey({
      columns: [t.environment_id, t.locale],
      foreignColumns: [environmentLocale.environment_id, environmentLocale.locale],
      name: 'channel_locale_locale_fk',
    }),
  ],
);
