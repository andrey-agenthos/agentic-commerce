import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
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
import { country, countrySubdivision } from './reference-data.js';
import { environment } from './tenancy.js';

// F12 §5.1–5.3, slice F12.1: `tax_class`, `tax_class_country_rate`, `tax_configuration`.
// `channel_tax_config` (F12.2) and the other F12 tables are added by their slices in this file.

export const TAX_RATE_CATEGORIES = [
  'standard',
  'reduced',
  'reduced_alt',
  'super_reduced',
  'parking',
  'zero',
  'exempt',
  'not_taxable',
  'custom',
] as const;
export const TAX_RATE_SOURCES = ['manual', 'eu_reference', 'import'] as const;
export const SHIPPING_TAX_MODES = ['tax_class', 'weighted_by_lines'] as const;
export const EU_RATE_BASES = ['destination', 'origin'] as const;
export const VAT_VALIDATION_MODES = ['off', 'format_only', 'vies'] as const;
export const VAT_UNAVAILABLE_POLICIES = [
  'charge_tax',
  'accept_format_valid',
  'block_checkout',
] as const;
export const MISSING_RATE_POLICIES = ['zero', 'use_country_default', 'error'] as const;
export const TAX_APP_FAILURE_POLICIES = ['block', 'fallback_flat_rates'] as const;

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

export const taxClass = pgTable(
  'tax_class',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    description: text('description'),
    rate_category: text('rate_category', { enum: TAX_RATE_CATEGORIES }).notNull().default('custom'),
    is_default: boolean('is_default').notNull().default(false),
    tax_app_codes: jsonb('tax_app_codes').$type<Record<string, string>>().notNull().default({}),
    sort_order: integer('sort_order').notNull().default(0),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_tax_class_name').on(t.environment_id, sql`lower(${t.name})`),
    uniqueIndex('uq_tax_class_code').on(t.environment_id, t.code),
    uniqueIndex('uq_tax_class_default')
      .on(t.environment_id)
      .where(sql`${t.is_default}`),
    uniqueIndex('uq_tax_class_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} is not null`),
    oneOf('tax_class_rate_category_enum', t.rate_category, TAX_RATE_CATEGORIES),
    check('tax_class_name_length', sql`char_length(${t.name}) between 1 and 100`),
    check('tax_class_code_length', sql`char_length(${t.code}) between 1 and 64`),
    check('tax_class_description_length', sql`char_length(${t.description}) <= 500`),
  ],
);

export const taxClassCountryRate = pgTable(
  'tax_class_country_rate',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    /** NULL = the country default rate (F12 §5.2). */
    tax_class_id: uuid('tax_class_id').references(() => taxClass.id, { onDelete: 'cascade' }),
    country_code: char('country_code', { length: 2 })
      .notNull()
      .references(() => country.code),
    subdivision_code: text('subdivision_code').references(() => countrySubdivision.code),
    rate: numeric('rate', { precision: 7, scale: 4 }).notNull(),
    label: text('label'),
    jurisdiction_name: text('jurisdiction_name'),
    valid_from: date('valid_from', { mode: 'string' }),
    valid_until: date('valid_until', { mode: 'string' }),
    source: text('source', { enum: TAX_RATE_SOURCES }).notNull().default('manual'),
    reference_version: text('reference_version'),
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
    uniqueIndex('uq_tccr').on(
      t.environment_id,
      sql`coalesce(${t.tax_class_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.country_code,
      sql`coalesce(${t.subdivision_code}, '')`,
      sql`coalesce(${t.valid_from}, '-infinity'::date)`,
    ),
    index('ix_tccr_lookup').on(
      t.environment_id,
      t.country_code,
      t.tax_class_id,
      t.subdivision_code,
    ),
    check('tax_class_country_rate_range', sql`${t.rate} >= 0 and ${t.rate} <= 100`),
    check(
      'tax_class_country_rate_window',
      sql`${t.valid_until} is null or ${t.valid_from} is null or ${t.valid_until} > ${t.valid_from}`,
    ),
    oneOf('tax_class_country_rate_source_enum', t.source, TAX_RATE_SOURCES),
    check('tax_class_country_rate_label_length', sql`char_length(${t.label}) <= 64`),
    check(
      'tax_class_country_rate_jurisdiction_length',
      sql`char_length(${t.jurisdiction_name}) <= 128`,
    ),
  ],
);

// The singleton row is keyed by `environment_id`, so it has no `id`.
const taxConfigurationStandard = Object.fromEntries(
  Object.entries(standardColumns()).filter(([key]) => key !== 'id'),
) as Omit<ReturnType<typeof standardColumns>, 'id'>;

export const taxConfiguration = pgTable(
  'tax_configuration',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    default_tax_class_id: uuid('default_tax_class_id'),
    default_shipping_tax_class_id: uuid('default_shipping_tax_class_id'),
    gift_card_tax_class_id: uuid('gift_card_tax_class_id'),
    shipping_tax_mode: text('shipping_tax_mode', { enum: SHIPPING_TAX_MODES })
      .notNull()
      .default('tax_class'),
    origin_country: char('origin_country', { length: 2 }).references(() => country.code),
    origin_subdivision: text('origin_subdivision').references(() => countrySubdivision.code),
    eu_rate_basis: text('eu_rate_basis', { enum: EU_RATE_BASES }).notNull().default('destination'),
    oss_registered: boolean('oss_registered').notNull().default(false),
    oss_member_state: char('oss_member_state', { length: 2 }).references(() => country.code),
    ioss_registered: boolean('ioss_registered').notNull().default(false),
    eu_distance_sales_threshold_alert: boolean('eu_distance_sales_threshold_alert')
      .notNull()
      .default(true),
    vat_registrations: jsonb('vat_registrations')
      .$type<{ country: string; vat_id: string; since?: string | undefined }[]>()
      .notNull()
      .default([]),
    reverse_charge_enabled: boolean('reverse_charge_enabled').notNull().default(true),
    vat_validation_mode: text('vat_validation_mode', { enum: VAT_VALIDATION_MODES })
      .notNull()
      .default('vies'),
    vat_validation_unavailable_policy: text('vat_validation_unavailable_policy', {
      enum: VAT_UNAVAILABLE_POLICIES,
    })
      .notNull()
      .default('charge_tax'),
    vat_validation_cache_days: integer('vat_validation_cache_days').notNull().default(30),
    missing_rate_policy: text('missing_rate_policy', { enum: MISSING_RATE_POLICIES })
      .notNull()
      .default('zero'),
    tax_app_timeout_ms: integer('tax_app_timeout_ms').notNull().default(10000),
    tax_app_failure_policy: text('tax_app_failure_policy', { enum: TAX_APP_FAILURE_POLICIES })
      .notNull()
      .default('block'),
    exemption_requires_review: boolean('exemption_requires_review').notNull().default(true),
    ...taxConfigurationStandard,
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id] }),
    foreignKey({
      columns: [t.default_tax_class_id],
      foreignColumns: [taxClass.id],
      name: 'tax_configuration_default_class_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.default_shipping_tax_class_id],
      foreignColumns: [taxClass.id],
      name: 'tax_configuration_shipping_class_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.gift_card_tax_class_id],
      foreignColumns: [taxClass.id],
      name: 'tax_configuration_gift_card_class_fk',
    }).onDelete('restrict'),
    oneOf('tax_configuration_shipping_mode_enum', t.shipping_tax_mode, SHIPPING_TAX_MODES),
    oneOf('tax_configuration_eu_rate_basis_enum', t.eu_rate_basis, EU_RATE_BASES),
    oneOf('tax_configuration_vat_mode_enum', t.vat_validation_mode, VAT_VALIDATION_MODES),
    oneOf(
      'tax_configuration_vat_unavailable_enum',
      t.vat_validation_unavailable_policy,
      VAT_UNAVAILABLE_POLICIES,
    ),
    oneOf('tax_configuration_missing_rate_enum', t.missing_rate_policy, MISSING_RATE_POLICIES),
    oneOf(
      'tax_configuration_failure_policy_enum',
      t.tax_app_failure_policy,
      TAX_APP_FAILURE_POLICIES,
    ),
    check('tax_configuration_cache_days', sql`${t.vat_validation_cache_days} between 1 and 365`),
    check('tax_configuration_timeout', sql`${t.tax_app_timeout_ms} between 1000 and 20000`),
    check(
      'tax_configuration_oss_member_state',
      sql`not ${t.oss_registered} or ${t.oss_member_state} is not null`,
    ),
  ],
);
