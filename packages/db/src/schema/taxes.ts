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
import { channel } from './channels.js';
import { customerGroup } from './customer-groups.js';
import { customer } from './customers.js';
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

export const TAX_STRATEGIES = ['flat_rates', 'tax_app'] as const;
export const GROSS_PRICE_BASES = ['stable_gross', 'stable_net'] as const;
export const ZERO_RATED_GROSS_HANDLING = ['remove_reference_tax', 'keep_gross'] as const;

/** `country_exceptions` of F12 §5.4.1. */
export type CountryException = {
  country: string;
  charge_taxes?: boolean | undefined;
  strategy?: (typeof TAX_STRATEGIES)[number] | undefined;
  tax_app_id?: string | null | undefined;
  tax_integration_connection_id?: string | null | undefined;
  display_gross_prices?: boolean | undefined;
  shipping_tax_mode?: (typeof SHIPPING_TAX_MODES)[number] | undefined;
  tax_app_failure_policy?: (typeof TAX_APP_FAILURE_POLICIES)[number] | undefined;
};

// F12 §5.4, slice F12.2. `tax_app_id` and `tax_integration_connection_id` are plain uuids until
// F04 `app` and F24 `integration_connection` exist to reference.
export const channelTaxConfig = pgTable(
  'channel_tax_config',
  {
    channel_id: uuid('channel_id')
      .primaryKey()
      .references(() => channel.id, { onDelete: 'cascade' }),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    charge_taxes: boolean('charge_taxes').notNull().default(true),
    prices_entered_with_tax: boolean('prices_entered_with_tax').notNull(),
    display_gross_prices: boolean('display_gross_prices').notNull(),
    gross_price_basis: text('gross_price_basis', { enum: GROSS_PRICE_BASES })
      .notNull()
      .default('stable_gross'),
    zero_rated_gross_handling: text('zero_rated_gross_handling', {
      enum: ZERO_RATED_GROSS_HANDLING,
    })
      .notNull()
      .default('remove_reference_tax'),
    strategy: text('strategy', { enum: TAX_STRATEGIES }).notNull().default('flat_rates'),
    tax_app_id: uuid('tax_app_id'),
    tax_integration_connection_id: uuid('tax_integration_connection_id'),
    tax_app_failure_policy: text('tax_app_failure_policy', { enum: TAX_APP_FAILURE_POLICIES }),
    shipping_tax_mode: text('shipping_tax_mode', { enum: SHIPPING_TAX_MODES }),
    reverse_charge_enabled: boolean('reverse_charge_enabled'),
    country_exceptions: jsonb('country_exceptions')
      .$type<CountryException[]>()
      .notNull()
      .default([]),
    ...taxConfigurationStandard,
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_ctc_env').on(t.environment_id),
    oneOf('channel_tax_config_strategy_enum', t.strategy, TAX_STRATEGIES),
    oneOf('channel_tax_config_gross_basis_enum', t.gross_price_basis, GROSS_PRICE_BASES),
    oneOf(
      'channel_tax_config_zero_rated_enum',
      t.zero_rated_gross_handling,
      ZERO_RATED_GROSS_HANDLING,
    ),
    check(
      'channel_tax_config_failure_policy_enum',
      sql`${t.tax_app_failure_policy} is null or ${t.tax_app_failure_policy} in ('block', 'fallback_flat_rates')`,
    ),
    check(
      'channel_tax_config_shipping_mode_enum',
      sql`${t.shipping_tax_mode} is null or ${t.shipping_tax_mode} in ('tax_class', 'weighted_by_lines')`,
    ),
    check(
      'channel_tax_config_one_provider',
      sql`${t.tax_app_id} is null or ${t.tax_integration_connection_id} is null`,
    ),
    check(
      'channel_tax_config_exceptions_array',
      sql`jsonb_typeof(${t.country_exceptions}) = 'array'`,
    ),
  ],
);

// F12 §5.5, slice F12.5: customer and customer-group tax exemptions (BR-F12-30..33).
export const TAX_EXEMPTION_SUBJECTS = ['customer', 'customer_group'] as const;
export const TAX_EXEMPTION_KINDS = ['exempt', 'reverse_charge'] as const;
export const TAX_EXEMPTION_REASONS = [
  'resale',
  'nonprofit',
  'government',
  'diplomatic',
  'education',
  'medical',
  'agricultural',
  'manufacturing',
  'export',
  'b2b_verified',
  'other',
] as const;
export const TAX_EXEMPTION_STATUSES = [
  'pending_review',
  'active',
  'rejected',
  'revoked',
  'expired',
] as const;

export const taxExemption = pgTable(
  'tax_exemption',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    subject_type: text('subject_type', { enum: TAX_EXEMPTION_SUBJECTS }).notNull(),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'cascade' }),
    customer_group_id: uuid('customer_group_id').references(() => customerGroup.id, {
      onDelete: 'restrict',
    }),
    kind: text('kind', { enum: TAX_EXEMPTION_KINDS }).notNull().default('exempt'),
    reason: text('reason', { enum: TAX_EXEMPTION_REASONS }).notNull(),
    reason_note: text('reason_note'),
    certificate_number: text('certificate_number'),
    // F09 private asset; validated by F09 once its asset ops land (91 rule 3).
    certificate_asset_id: uuid('certificate_asset_id'),
    issuing_country: char('issuing_country', { length: 2 }).references(() => country.code),
    issuing_subdivision: text('issuing_subdivision'),
    countries: char('countries', { length: 2 })
      .array()
      .notNull()
      .default(sql`'{}'`),
    subdivisions: text('subdivisions')
      .array()
      .notNull()
      .default(sql`'{}'`),
    tax_class_ids: uuid('tax_class_ids')
      .array()
      .notNull()
      .default(sql`'{}'`),
    applies_to_shipping: boolean('applies_to_shipping').notNull().default(true),
    valid_from: date('valid_from')
      .notNull()
      .default(sql`current_date`),
    valid_until: date('valid_until'),
    status: text('status', { enum: TAX_EXEMPTION_STATUSES }).notNull().default('active'),
    tax_app_exemption_code: text('tax_app_exemption_code'),
    reviewed_by_type: text('reviewed_by_type').$type<ActorType>(),
    reviewed_by_id: uuid('reviewed_by_id'),
    reviewed_at: timestamptz('reviewed_at'),
    rejection_reason: text('rejection_reason'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_txe_customer').on(t.environment_id, t.customer_id, t.status),
    index('ix_txe_group').on(t.environment_id, t.customer_group_id, t.status),
    index('ix_txe_expiry').on(t.environment_id, t.status, t.valid_until),
    oneOf('tax_exemption_subject_enum', t.subject_type, TAX_EXEMPTION_SUBJECTS),
    oneOf('tax_exemption_kind_enum', t.kind, TAX_EXEMPTION_KINDS),
    oneOf('tax_exemption_reason_enum', t.reason, TAX_EXEMPTION_REASONS),
    oneOf('tax_exemption_status_enum', t.status, TAX_EXEMPTION_STATUSES),
    check(
      'tax_exemption_subject',
      sql`(${t.subject_type} = 'customer' and ${t.customer_id} is not null and ${t.customer_group_id} is null)
        or (${t.subject_type} = 'customer_group' and ${t.customer_group_id} is not null and ${t.customer_id} is null)`,
    ),
    check('tax_exemption_reason_note', sql`${t.reason} <> 'other' or ${t.reason_note} is not null`),
    check('tax_exemption_reason_note_length', sql`char_length(${t.reason_note}) <= 500`),
    check('tax_exemption_certificate_length', sql`char_length(${t.certificate_number}) <= 64`),
    check('tax_exemption_app_code_length', sql`char_length(${t.tax_app_exemption_code}) <= 32`),
    check('tax_exemption_rejection_length', sql`char_length(${t.rejection_reason}) <= 500`),
    check(
      'tax_exemption_validity',
      sql`${t.valid_until} is null or ${t.valid_until} >= ${t.valid_from}`,
    ),
  ],
);

// F12 §5.6, slice F12.4: VAT ID checks — the reuse cache and the legal evidence of reverse charge.
export const VAT_VALIDATION_STATUSES = [
  'valid',
  'invalid',
  'format_invalid',
  'unavailable',
  'error',
] as const;
export const VAT_VALIDATION_SOURCES = [
  'vies',
  'hmrc',
  'ch_uid',
  'tax_app',
  'format_only',
  'manual',
] as const;

export const vatNumberValidation = pgTable(
  'vat_number_validation',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    vat_id: text('vat_id').notNull(),
    country_prefix: char('country_prefix', { length: 2 }).notNull(),
    status: text('status', { enum: VAT_VALIDATION_STATUSES }).notNull(),
    registered_name: text('registered_name'),
    registered_address: text('registered_address'),
    consultation_number: text('consultation_number'),
    requester_vat_id: text('requester_vat_id'),
    source: text('source', { enum: VAT_VALIDATION_SOURCES }).notNull().default('vies'),
    checked_at: timestamptz('checked_at').notNull().defaultNow(),
    expires_at: timestamptz('expires_at').notNull(),
    note: text('note'),
    checked_by_type: text('checked_by_type').$type<ActorType>(),
    checked_by_id: uuid('checked_by_id'),
    context: jsonb('context').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_vnv_lookup').on(t.environment_id, t.vat_id, sql`${t.checked_at} desc`),
    oneOf('vat_number_validation_status_enum', t.status, VAT_VALIDATION_STATUSES),
    oneOf('vat_number_validation_source_enum', t.source, VAT_VALIDATION_SOURCES),
    check('vat_number_validation_note_length', sql`char_length(${t.note}) <= 500`),
    check('vat_number_validation_vat_id_length', sql`char_length(${t.vat_id}) between 3 and 20`),
  ],
);
