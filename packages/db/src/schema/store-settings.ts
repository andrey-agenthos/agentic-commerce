import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  char,
  check,
  integer,
  jsonb,
  numeric,
  pgTable,
  pgPolicy,
  smallint,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, timestamptz, type ActorType } from '../columns.js';
import { country, currency } from './reference-data.js';
import { citext } from './identity.js';
import { environment } from './tenancy.js';

// F05 §5.1 `store_settings`, slice F05.2. One row per environment, keyed by `environment_id` (no
// `id`, no public prefix: the API addresses it as the singleton `store_settings`). It is created
// by environment provisioning (§8.1) and deleted only with its environment (ON DELETE CASCADE).
// Asset columns are plain uuids until F09 adds the foreign key to `asset`.
//
// The jsonb columns hold the shapes of §5.1.1–5.1.7. They are validated in the API (contracts),
// not in SQL; their defaults here are the same values the provisioning hook writes.

export const WEIGHT_UNITS = ['g', 'kg', 'lb', 'oz'] as const;
export const DIMENSION_UNITS = ['mm', 'cm', 'm', 'in', 'ft'] as const;
export const EMAIL_FONTS = ['system_sans', 'system_serif', 'inter', 'georgia', 'arial'] as const;
export const VAT_ID_VALIDATION_STATUSES = ['unvalidated', 'valid', 'invalid'] as const;

export type NumberFormatKind =
  'order' | 'draft_order' | 'invoice' | 'credit_note' | 'return' | 'fulfillment';
export type NumberFormatSpec = {
  format: string;
  start: number;
  reset: 'never' | 'yearly' | 'monthly' | 'per_order';
  scope: 'environment' | 'channel' | 'order';
};
export type NumberFormats = Record<NumberFormatKind, NumberFormatSpec>;

/** §5.1.2 defaults; the provisioning hook writes exactly these. */
export const DEFAULT_NUMBER_FORMATS: NumberFormats = {
  order: { format: '{seq}', start: 1, reset: 'never', scope: 'environment' },
  draft_order: { format: 'D-{seq}', start: 1, reset: 'never', scope: 'environment' },
  invoice: { format: 'FV/{seq}/{mm}/{yyyy}', start: 1, reset: 'monthly', scope: 'environment' },
  credit_note: {
    format: 'KOR/{seq}/{mm}/{yyyy}',
    start: 1,
    reset: 'monthly',
    scope: 'environment',
  },
  return: { format: 'R-{seq:4}', start: 1, reset: 'never', scope: 'environment' },
  fulfillment: {
    format: '{order_number}-{seq}',
    start: 1,
    reset: 'per_order',
    scope: 'order',
  },
};

export const DEFAULT_BRAND_COLORS = {
  primary: '#111827',
  accent: '#2563EB',
  background: '#FFFFFF',
  text: '#111827',
  button_text: '#FFFFFF',
} as const;

export type CatalogSettings = {
  sku_required: boolean;
  track_inventory_default: boolean;
  omnibus_mode: 'off' | 'eu';
  digital_max_downloads: number | null;
  digital_url_valid_days: number | null;
  digital_automatic_fulfillment: boolean;
};

/** §5.1.4 defaults; `omnibus_mode` follows the country of the store (see `defaultOmnibusMode`). */
export const DEFAULT_CATALOG_SETTINGS: CatalogSettings = {
  sku_required: false,
  track_inventory_default: true,
  omnibus_mode: 'eu',
  digital_max_downloads: 5,
  digital_url_valid_days: 30,
  digital_automatic_fulfillment: true,
};

export type AddressSettings = {
  validation_mode: 'off' | 'warn' | 'enforce';
  preserve_all_fields: boolean;
  autocomplete_connection_id: string | null;
};
export const DEFAULT_ADDRESS_SETTINGS: AddressSettings = {
  validation_mode: 'warn',
  preserve_all_fields: false,
  autocomplete_connection_id: null,
};

/** §5.1.5. `null` = the rule is off (or, for `exchange_rate_history_days`, history is kept). */
export type DataRetention = {
  abandoned_checkout_days: number;
  guest_profile_inactivity_days: number | null;
  customer_inactivity_anonymize_days: number | null;
  order_pii_anonymize_after_days: number | null;
  tracked_event_days: number;
  message_body_days: number;
  staff_notification_days: number;
  translation_job_item_days: number;
  exchange_rate_history_days: number | null;
};
export const DEFAULT_DATA_RETENTION: DataRetention = {
  abandoned_checkout_days: 90,
  guest_profile_inactivity_days: null,
  customer_inactivity_anonymize_days: null,
  order_pii_anonymize_after_days: null,
  tracked_event_days: 395,
  message_body_days: 90,
  staff_notification_days: 90,
  translation_job_item_days: 180,
  exchange_rate_history_days: null,
};

export const DEFAULT_EXCHANGE_RATE_SETTINGS = {
  provider: 'manual',
  connection_id: null,
  base_currency: null,
  sync_schedule: 'off',
  pairs: [],
} as const;

export const DEFAULT_TRANSLATION_SETTINGS = {
  default_provider: 'llm',
  mt_connection_id: null,
  auto_translate_new_content: false,
  auto_translate_locales: [],
  auto_publish_machine_translations: false,
  style_instructions: null,
  translate_slugs: false,
  max_monthly_characters: null,
} as const;

/**
 * `citext[]`: node-postgres has no parser for the array type of an extension, so it returns the
 * literal `{a,b}`. Email addresses cannot contain quotes, commas or braces (the API validates
 * them), so splitting is exact.
 */
const citextArray = customType<{ data: string[]; driverData: string | string[] }>({
  dataType: () => 'citext[]',
  toDriver: (value) => `{${value.join(',')}}`,
  fromDriver: (value) =>
    Array.isArray(value) ? value : value === '{}' ? [] : value.slice(1, -1).split(','),
});

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

const environmentKey = () =>
  uuid('environment_id')
    .primaryKey()
    .default(sql`current_setting('app.environment_id')::uuid`)
    .references(() => environment.id, { onDelete: 'cascade' });

const object = <T extends object>(name: string, fallback: T) =>
  jsonb(name)
    .$type<{ [K in keyof T]?: unknown } & Record<string, unknown>>()
    .notNull()
    .default(sql.raw(`'${JSON.stringify(fallback)}'::jsonb`));

export const storeSettings = pgTable(
  'store_settings',
  {
    environment_id: environmentKey(),
    store_name: text('store_name').notNull(),
    store_description: text('store_description'),
    header_text: text('header_text'),
    legal_name: text('legal_name'),
    legal_form: text('legal_form'),
    company_registration_number: text('company_registration_number'),
    registration_authority: text('registration_authority'),
    share_capital_amount: numeric('share_capital_amount', { precision: 19, scale: 4 }),
    share_capital_currency: char('share_capital_currency', { length: 3 }).references(
      () => currency.code,
    ),
    vat_id: text('vat_id'),
    vat_id_validation_status: text('vat_id_validation_status', {
      enum: VAT_ID_VALIDATION_STATUSES,
    })
      .notNull()
      .default('unvalidated'),
    company_identifiers: jsonb('company_identifiers')
      .$type<{ type: string; value: string; country?: string; scheme?: string; label?: string }[]>()
      .notNull()
      .default([]),
    legal_address: jsonb('legal_address').$type<Record<string, unknown>>(),
    support_email: citext('support_email'),
    support_phone: text('support_phone'),
    support_url: text('support_url'),
    support_hours: text('support_hours'),
    sender_name: text('sender_name'),
    reply_to_email: citext('reply_to_email'),
    staff_alert_extra_recipients: citextArray('staff_alert_extra_recipients')
      .notNull()
      .default(sql`'{}'::citext[]`),
    timezone: text('timezone').notNull().default('UTC'),
    default_country: char('default_country', { length: 2 })
      .notNull()
      .references(() => country.code),
    weight_unit: text('weight_unit', { enum: WEIGHT_UNITS }).notNull().default('kg'),
    dimension_unit: text('dimension_unit', { enum: DIMENSION_UNITS }).notNull().default('cm'),
    week_start: smallint('week_start').notNull().default(1),
    fiscal_year_start_month: smallint('fiscal_year_start_month').notNull().default(1),
    number_formats: jsonb('number_formats')
      .$type<NumberFormats>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(DEFAULT_NUMBER_FORMATS)}'::jsonb`)),
    non_production_number_prefix: text('non_production_number_prefix').notNull().default('TEST-'),
    logo_asset_id: uuid('logo_asset_id'),
    logo_dark_asset_id: uuid('logo_dark_asset_id'),
    icon_asset_id: uuid('icon_asset_id'),
    email_header_asset_id: uuid('email_header_asset_id'),
    brand_colors: object('brand_colors', DEFAULT_BRAND_COLORS),
    email_font: text('email_font', { enum: EMAIL_FONTS }).notNull().default('system_sans'),
    email_footer_text: text('email_footer_text'),
    social_links: object('social_links', {}),
    storefront_url: text('storefront_url'),
    default_url_templates: object('default_url_templates', {}),
    legal_links: object('legal_links', {}),
    catalog_settings: jsonb('catalog_settings')
      .$type<CatalogSettings>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(DEFAULT_CATALOG_SETTINGS)}'::jsonb`)),
    address_settings: jsonb('address_settings')
      .$type<AddressSettings>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(DEFAULT_ADDRESS_SETTINGS)}'::jsonb`)),
    data_retention: jsonb('data_retention')
      .$type<DataRetention>()
      .notNull()
      .default(sql.raw(`'${JSON.stringify(DEFAULT_DATA_RETENTION)}'::jsonb`)),
    storefront_api_enabled: boolean('storefront_api_enabled').notNull().default(true),
    maintenance_message: text('maintenance_message'),
    exchange_rate_settings: object('exchange_rate_settings', DEFAULT_EXCHANGE_RATE_SETTINGS),
    translation_settings: object('translation_settings', DEFAULT_TRANSLATION_SETTINGS),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    private_metadata: jsonb('private_metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
  },
  (t) => [
    // The standard `tenantIsolation('environment')` policy: the primary key is the tenant column.
    pgPolicy('tenant_isolation', {
      as: 'permissive',
      for: 'all',
      using: sql`environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)`,
      withCheck: sql`environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)`,
    }),
    check('store_settings_store_name_length', sql`char_length(${t.store_name}) between 1 and 100`),
    check(
      'store_settings_vat_id_format',
      sql`${t.vat_id} is null or ${t.vat_id} ~ '^[A-Z]{2}[A-Z0-9+*]{2,14}$'`,
    ),
    check(
      'store_settings_share_capital',
      sql`(${t.share_capital_amount} is null) = (${t.share_capital_currency} is null) and (${t.share_capital_amount} is null or ${t.share_capital_amount} >= 0)`,
    ),
    check('store_settings_week_start_range', sql`${t.week_start} between 1 and 7`),
    check('store_settings_fiscal_month_range', sql`${t.fiscal_year_start_month} between 1 and 12`),
    check(
      'store_settings_prefix_format',
      sql`char_length(${t.non_production_number_prefix}) <= 10 and ${t.non_production_number_prefix} ~ '^[A-Z0-9-]*$'`,
    ),
    check(
      'store_settings_extra_recipients_size',
      sql`cardinality(${t.staff_alert_extra_recipients}) <= 10`,
    ),
    oneOf('store_settings_weight_unit_enum', t.weight_unit, WEIGHT_UNITS),
    oneOf('store_settings_dimension_unit_enum', t.dimension_unit, DIMENSION_UNITS),
    oneOf('store_settings_email_font_enum', t.email_font, EMAIL_FONTS),
    oneOf('store_settings_vat_status_enum', t.vat_id_validation_status, VAT_ID_VALIDATION_STATUSES),
  ],
);
