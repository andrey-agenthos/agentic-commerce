// F12 §5.1–5.3, §9.1–9.2 (slice F12.1): tax classes, country rates and the environment tax
// configuration. Handlers: apps/api/src/taxes. Channel tax config (F12.2) and the engine (F12.3)
// add their operations to this file.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema } from '../list.js';
import { registry } from './registry.js';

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
export const TaxRateCategorySchema = z.enum(TAX_RATE_CATEGORIES);
export type TaxRateCategory = z.infer<typeof TaxRateCategorySchema>;

export const TAX_RATE_SOURCES = ['manual', 'eu_reference', 'import'] as const;

const Country = z.string().regex(/^[A-Z]{2}$/);
const Subdivision = z.string().min(2).max(10);
const Percent = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/);
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/);
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const Id = z.string().min(1).max(100);

export const TaxClassUsageSchema = z.object({
  product_types: z.number().int(),
  products: z.number().int(),
  shipping_methods: z.number().int(),
});

export const TaxClassSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  description: z.string().nullable(),
  rate_category: TaxRateCategorySchema,
  is_default: z.boolean(),
  tax_app_codes: z.record(z.string(), z.string()),
  sort_order: z.number().int(),
  external_reference: z.string().nullable(),
  usage: TaxClassUsageSchema,
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type TaxClass = z.infer<typeof TaxClassSchema>;

export const TaxRateSchema = z.object({
  /** `txc_…`, or `null` for the country default rate. */
  tax_class_id: z.string().nullable(),
  country_code: z.string(),
  subdivision_code: z.string().nullable(),
  rate: z.string(),
  label: z.string().nullable(),
  jurisdiction_name: z.string().nullable(),
  valid_from: z.string().nullable(),
  valid_until: z.string().nullable(),
  source: z.enum(TAX_RATE_SOURCES),
  reference_version: z.string().nullable(),
});
export type TaxRate = z.infer<typeof TaxRateSchema>;

const TaxRateKey = z.object({
  /** `txc_…`, the class code, or `null` for the country default rate. */
  tax_class_id: Nullable(Id),
  country_code: Country,
  subdivision_code: Nullable(Subdivision),
  valid_from: Nullable(IsoDate),
});

const AppCodes = z
  .record(z.string().min(1).max(32), z.string().min(1).max(64))
  .refine((value) => Object.keys(value).length <= 10, 'at most 10 providers');

export const taxClassList = registry.define({
  name: 'tax_class.list',
  surface: 'admin',
  kind: 'get',
  title: 'List tax classes',
  summary:
    'Every tax class of the environment in manual order, with how many product types, products and shipping methods use it. Filter by `rate_category` or ids; `search` matches name and code.',
  input: z.object({
    rate_category: z.array(TaxRateCategorySchema).max(9).optional(),
    ids: z.array(Id).max(100).optional(),
    search: z.string().min(1).max(100).optional(),
  }),
  output: z.object({ items: z.array(TaxClassSchema) }),
  permissions: ['taxes:read'],
  http: { method: 'POST', path: '/tax-class/list' },
});

export const taxClassGet = registry.define({
  name: 'tax_class.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a tax class',
  summary: 'One tax class by id (`txc_…`) or code, with its country rates.',
  input: z.object({ id: Id }),
  output: TaxClassSchema.extend({ rates: z.array(TaxRateSchema) }),
  permissions: ['taxes:read'],
  http: { method: 'GET', path: '/tax-class/{id}' },
});

export const taxClassCreate = registry.define({
  name: 'tax_class.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a tax class',
  summary:
    'Creates a class that shares one tax treatment (Standard, Reduced, Books…). The code is derived from the name when omitted. `rate_category` drives the EU reference prefill; `not_taxable` classes never carry rates.',
  input: z.object({
    name: z.string().min(1).max(100),
    code: Slug.optional(),
    description: Nullable(z.string().max(500)),
    rate_category: TaxRateCategorySchema.optional(),
    tax_app_codes: AppCodes.optional(),
    sort_order: z.number().int().min(0).max(100000).optional(),
    external_reference: Nullable(z.string().min(1).max(128)),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  output: TaxClassSchema,
  permissions: ['taxes:write'],
  http: { path: '/tax-class' },
});

export const taxClassUpdate = registry.define({
  name: 'tax_class.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a tax class',
  summary:
    'Changes the writable fields of a class. Moving a class with rates to `not_taxable` needs `delete_rates: true`.',
  input: z.object({
    id: Id,
    name: z.string().min(1).max(100).optional(),
    code: Slug.optional(),
    description: Nullable(z.string().max(500)),
    rate_category: TaxRateCategorySchema.optional(),
    tax_app_codes: AppCodes.optional(),
    sort_order: z.number().int().min(0).max(100000).optional(),
    external_reference: Nullable(z.string().min(1).max(128)),
    metadata: z.record(z.string(), z.unknown()).optional(),
    delete_rates: z.boolean().optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: TaxClassSchema,
  permissions: ['taxes:write'],
  supportsExpectedVersion: true,
  http: { path: '/tax-class/{id}' },
});

export const taxClassSetDefault = registry.define({
  name: 'tax_class.set_default',
  surface: 'admin',
  kind: 'action',
  title: 'Make a tax class the default',
  summary:
    'The fallback class for products and product types that have none. Also sets `default_tax_class_id` of the tax configuration.',
  input: z.object({ id: Id }),
  output: TaxClassSchema,
  permissions: ['taxes:write'],
  idempotent: true,
  http: { path: '/tax-class/{id}/set-default' },
});

export const taxClassDelete = registry.define({
  name: 'tax_class.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a tax class',
  summary:
    'Deletes a class and its rates. A class that product types, products, shipping methods or the tax configuration still use is refused with `DEPENDENCY` and the counts, unless `reassign_to_tax_class_id` repoints them first. The default class cannot be deleted.',
  input: z.object({ id: Id, reassign_to_tax_class_id: Nullable(Id) }),
  output: z.object({
    ok: z.boolean(),
    reassigned: TaxClassUsageSchema,
  }),
  permissions: ['taxes:write'],
  destructive: true,
  http: { method: 'POST', path: '/tax-class/{id}/delete' },
});

export const taxRateList = registry.define({
  name: 'tax_rate.list',
  surface: 'admin',
  kind: 'get',
  title: 'List tax rates',
  summary:
    'Country rates, optionally of one class (`tax_class_id`, or `"default"` for the country default rows), some countries, one subdivision, a date (`valid_at`) or sources.',
  input: z.object({
    tax_class_id: Id.optional(),
    country_codes: z.array(Country).max(250).optional(),
    subdivision_code: Subdivision.optional(),
    valid_at: IsoDate.optional(),
    source: z.array(z.enum(TAX_RATE_SOURCES)).max(3).optional(),
  }),
  output: z.object({ items: z.array(TaxRateSchema) }),
  permissions: ['taxes:read'],
  http: { method: 'POST', path: '/tax-rate/list' },
});

export const taxRateUpsert = registry.define({
  name: 'tax_rate.upsert',
  surface: 'admin',
  kind: 'action',
  title: 'Set tax rates',
  summary:
    'Creates or replaces country rates, keyed by (class, country, subdivision, valid_from), up to 500 per request. Validity windows of one key must not overlap. Emits one `tax_rate.changed`.',
  input: z.object({
    items: z
      .array(
        z.object({
          tax_class_id: Nullable(Id),
          country_code: Country,
          subdivision_code: Nullable(Subdivision),
          rate: Percent,
          label: Nullable(z.string().max(64)),
          jurisdiction_name: Nullable(z.string().max(128)),
          valid_from: Nullable(IsoDate),
          valid_until: Nullable(IsoDate),
        }),
      )
      .min(1)
      .max(500),
  }),
  output: z.object({ written: z.number().int(), items: z.array(TaxRateSchema) }),
  permissions: ['taxes:write'],
  idempotent: true,
  http: { path: '/tax-rate/upsert' },
});

export const taxRateDelete = registry.define({
  name: 'tax_rate.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete tax rates',
  summary:
    'Removes rates by their natural key, up to 500 per request. Keys that do not exist are skipped.',
  input: z.object({ items: z.array(TaxRateKey).min(1).max(500) }),
  output: z.object({ deleted: z.number().int() }),
  permissions: ['taxes:write'],
  destructive: true,
  http: { method: 'POST', path: '/tax-rate/delete' },
});

export const taxRatePrefillEu = registry.define({
  name: 'tax_rate.prefill_eu',
  surface: 'admin',
  kind: 'action',
  title: 'Prefill the EU VAT rates',
  summary:
    'Writes the built-in reference rates for the classes whose `rate_category` has one (standard, reduced, reduced_alt, super_reduced, parking, zero) in every EU member state (or `countries`), plus the standard rate as the country default row. A category a country lacks falls back to the next higher one and is reported in `fallbacks`. Rows you set by hand are kept unless `overwrite` is true.',
  input: z.object({
    tax_class_ids: z.array(Id).max(100).optional(),
    countries: z.array(Country).max(250).optional(),
    overwrite: z.boolean().optional(),
    valid_from: Nullable(IsoDate),
  }),
  output: z.object({
    written: z.number().int(),
    skipped: z.number().int(),
    reference_version: z.string(),
    fallbacks: z.array(
      z.object({ country: z.string(), category: z.string(), used_category: z.string() }),
    ),
  }),
  permissions: ['taxes:write'],
  idempotent: true,
  http: { path: '/tax-rate/prefill-eu' },
});

export const taxRateEuReference = registry.define({
  name: 'tax_rate.eu_reference',
  surface: 'admin',
  kind: 'get',
  title: 'The built-in VAT reference rates',
  summary:
    'The reference table prefill uses: per country the rate of each category it has, and the VAT label.',
  input: z.object({ country: Country.optional() }),
  output: z.object({
    version: z.string(),
    items: z.array(
      z.object({
        country: z.string(),
        label: z.string(),
        rates: z.record(z.string(), z.string()),
      }),
    ),
  }),
  permissions: ['taxes:read'],
  http: { method: 'GET', path: '/tax-rate/eu-reference' },
});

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

const VatRegistration = z.object({
  country: Country,
  vat_id: z.string().min(2).max(32),
  since: IsoDate.optional(),
});

export const TaxConfigurationSchema = z.object({
  default_tax_class_id: z.string().nullable(),
  default_shipping_tax_class_id: z.string().nullable(),
  gift_card_tax_class_id: z.string().nullable(),
  shipping_tax_mode: z.enum(SHIPPING_TAX_MODES),
  origin_country: z.string().nullable(),
  origin_subdivision: z.string().nullable(),
  eu_rate_basis: z.enum(EU_RATE_BASES),
  oss_registered: z.boolean(),
  oss_member_state: z.string().nullable(),
  ioss_registered: z.boolean(),
  eu_distance_sales_threshold_alert: z.boolean(),
  vat_registrations: z.array(VatRegistration).max(100),
  reverse_charge_enabled: z.boolean(),
  vat_validation_mode: z.enum(VAT_VALIDATION_MODES),
  vat_validation_unavailable_policy: z.enum(VAT_UNAVAILABLE_POLICIES),
  vat_validation_cache_days: z.number().int(),
  missing_rate_policy: z.enum(MISSING_RATE_POLICIES),
  tax_app_timeout_ms: z.number().int(),
  tax_app_failure_policy: z.enum(TAX_APP_FAILURE_POLICIES),
  exemption_requires_review: z.boolean(),
  /** Net EU cross-border B2C sales of the calendar year in EUR; 0 until F12.12 counts them. */
  eu_distance_sales_ytd: z.string(),
  version: z.number().int(),
  updated_at: z.iso.datetime(),
});
export type TaxConfiguration = z.infer<typeof TaxConfigurationSchema>;

export const taxConfigurationGet = registry.define({
  name: 'tax_configuration.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get the tax configuration',
  summary:
    'Environment-wide tax settings: default classes, shipping tax mode, origin country, EU/OSS basis, VAT validation policy, missing-rate policy and tax app defaults.',
  input: z.object({}),
  output: TaxConfigurationSchema,
  permissions: ['taxes:read'],
  http: { method: 'GET', path: '/tax-configuration' },
});

export const taxConfigurationUpdate = registry.define({
  name: 'tax_configuration.update',
  surface: 'admin',
  kind: 'update',
  title: 'Change the tax configuration',
  summary:
    'Changes any subset of the settings. OSS registration needs an EU member state of identification and an EU origin country.',
  input: z.object({
    default_tax_class_id: Nullable(Id),
    default_shipping_tax_class_id: Nullable(Id),
    gift_card_tax_class_id: Nullable(Id),
    shipping_tax_mode: z.enum(SHIPPING_TAX_MODES).optional(),
    origin_country: Nullable(Country),
    origin_subdivision: Nullable(Subdivision),
    eu_rate_basis: z.enum(EU_RATE_BASES).optional(),
    oss_registered: z.boolean().optional(),
    oss_member_state: Nullable(Country),
    ioss_registered: z.boolean().optional(),
    eu_distance_sales_threshold_alert: z.boolean().optional(),
    vat_registrations: z.array(VatRegistration).max(100).optional(),
    reverse_charge_enabled: z.boolean().optional(),
    vat_validation_mode: z.enum(VAT_VALIDATION_MODES).optional(),
    vat_validation_unavailable_policy: z.enum(VAT_UNAVAILABLE_POLICIES).optional(),
    vat_validation_cache_days: z.number().int().min(1).max(365).optional(),
    missing_rate_policy: z.enum(MISSING_RATE_POLICIES).optional(),
    tax_app_timeout_ms: z.number().int().min(1000).max(20000).optional(),
    tax_app_failure_policy: z.enum(TAX_APP_FAILURE_POLICIES).optional(),
    exemption_requires_review: z.boolean().optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: TaxConfigurationSchema,
  permissions: ['taxes:write'],
  supportsExpectedVersion: true,
  http: { path: '/tax-configuration' },
});

const EVENT = {
  emitterModule: 'F12',
  requiredPermission: 'taxes:read',
};

const TaxClassEventData = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  rate_category: TaxRateCategorySchema,
  is_default: z.boolean(),
  reassigned_to: z.string().nullable(),
});
const taxClassSample = {
  id: 'txc_sample',
  name: 'Standard',
  code: 'standard',
  rate_category: 'standard' as const,
  is_default: true,
  reassigned_to: null,
};

export const taxClassCreated = eventRegistry.define({
  type: 'tax_class.created',
  ...EVENT,
  subjectType: 'tax_class',
  description: 'A tax class was created.',
  data: TaxClassEventData,
  sample: taxClassSample,
});
export const taxClassUpdated = eventRegistry.define({
  type: 'tax_class.updated',
  ...EVENT,
  subjectType: 'tax_class',
  description: 'A tax class was changed or made the default.',
  data: TaxClassEventData,
  sample: taxClassSample,
});
export const taxClassDeleted = eventRegistry.define({
  type: 'tax_class.deleted',
  ...EVENT,
  subjectType: 'tax_class',
  description: 'A tax class was deleted; `reassigned_to` is where its references went.',
  data: TaxClassEventData,
  sample: taxClassSample,
});

export const taxRateChanged = eventRegistry.define({
  type: 'tax_rate.changed',
  ...EVENT,
  subjectType: 'tax_rate',
  description:
    'Country rates were added, changed or removed by one request (upsert, delete or prefill). Open checkouts recompute their prices.',
  data: z.object({
    changes: z
      .array(
        z.object({
          tax_class_id: z.string().nullable(),
          country: z.string(),
          subdivision: z.string().nullable(),
          old_rate: z.string().nullable(),
          new_rate: z.string().nullable(),
          valid_from: z.string().nullable(),
        }),
      )
      .max(500),
    truncated: z.boolean(),
  }),
  sample: {
    changes: [
      {
        tax_class_id: 'txc_sample',
        country: 'DE',
        subdivision: null,
        old_rate: '19.0000',
        new_rate: '16.0000',
        valid_from: '2027-01-01',
      },
    ],
    truncated: false,
  },
});

export const taxConfigurationUpdated = eventRegistry.define({
  type: 'tax_configuration.updated',
  ...EVENT,
  subjectType: 'tax_configuration',
  description: 'The environment tax configuration changed; `changes` lists the fields.',
  data: z.object({ changes: z.array(z.string()) }),
  sample: { changes: ['eu_rate_basis'] },
});

// ---- F12.2 channel tax config (§5.4, §9.2) --------------------------------------------------

export const TAX_STRATEGIES = ['flat_rates', 'tax_app'] as const;
export const GROSS_PRICE_BASES = ['stable_gross', 'stable_net'] as const;
export const ZERO_RATED_GROSS_HANDLING = ['remove_reference_tax', 'keep_gross'] as const;
export const PRICE_CONVERSIONS = ['keep_amounts', 'convert_at_default_country_rate'] as const;

/** §5.4.1: the keys a country exception may override. */
export const CountryExceptionSchema = z.strictObject({
  country: Country,
  charge_taxes: z.boolean().optional(),
  strategy: z.enum(TAX_STRATEGIES).optional(),
  tax_app_id: z.string().min(1).max(100).nullable().optional(),
  tax_integration_connection_id: z.string().min(1).max(100).nullable().optional(),
  display_gross_prices: z.boolean().optional(),
  shipping_tax_mode: z.enum(SHIPPING_TAX_MODES).optional(),
  tax_app_failure_policy: z.enum(TAX_APP_FAILURE_POLICIES).optional(),
});
export type CountryExceptionInput = z.infer<typeof CountryExceptionSchema>;

export const EffectiveCountryConfigSchema = z.object({
  country: z.string(),
  charge_taxes: z.boolean(),
  strategy: z.enum(TAX_STRATEGIES),
  display_gross_prices: z.boolean(),
  shipping_tax_mode: z.enum(SHIPPING_TAX_MODES),
  tax_app_failure_policy: z.enum(TAX_APP_FAILURE_POLICIES),
  reverse_charge_enabled: z.boolean(),
  /** Rate of the default tax class at today's date; null when no rate is configured. */
  standard_rate: z.string().nullable(),
  has_exception: z.boolean(),
});

export const ChannelTaxConfigSchema = z.object({
  channel_id: z.string(),
  charge_taxes: z.boolean(),
  prices_entered_with_tax: z.boolean(),
  display_gross_prices: z.boolean(),
  gross_price_basis: z.enum(GROSS_PRICE_BASES),
  zero_rated_gross_handling: z.enum(ZERO_RATED_GROSS_HANDLING),
  strategy: z.enum(TAX_STRATEGIES),
  tax_app_id: z.string().nullable(),
  tax_integration_connection_id: z.string().nullable(),
  tax_app_failure_policy: z.enum(TAX_APP_FAILURE_POLICIES).nullable(),
  shipping_tax_mode: z.enum(SHIPPING_TAX_MODES).nullable(),
  reverse_charge_enabled: z.boolean().nullable(),
  country_exceptions: z.array(CountryExceptionSchema),
  version: z.number().int(),
  updated_at: z.iso.datetime(),
});
export type ChannelTaxConfig = z.infer<typeof ChannelTaxConfigSchema>;

export const channelTaxConfigGet = registry.define({
  name: 'channel_tax_config.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get the tax settings of a channel',
  summary:
    'The channel tax configuration (gross or net prices, display, strategy, exceptions) with the effective settings per country the channel sells to.',
  input: z.object({ channel_id: Id }),
  output: ChannelTaxConfigSchema.extend({
    effective_by_country: z.array(EffectiveCountryConfigSchema),
  }),
  permissions: ['taxes:read'],
  http: { method: 'GET', path: '/channel/{channel_id}/tax-config' },
});

export const channelTaxConfigUpdate = registry.define({
  name: 'channel_tax_config.update',
  surface: 'admin',
  kind: 'update',
  title: 'Change the tax settings of a channel',
  summary:
    'Changes any subset of the channel tax settings. Switching `prices_entered_with_tax` on a channel that has listings needs `price_conversion`: `keep_amounts` leaves the amounts (they change meaning), `convert_at_default_country_rate` recomputes them. Country exceptions are replaced as a whole.',
  input: z.object({
    channel_id: Id,
    charge_taxes: z.boolean().optional(),
    prices_entered_with_tax: z.boolean().optional(),
    display_gross_prices: z.boolean().optional(),
    gross_price_basis: z.enum(GROSS_PRICE_BASES).optional(),
    zero_rated_gross_handling: z.enum(ZERO_RATED_GROSS_HANDLING).optional(),
    strategy: z.enum(TAX_STRATEGIES).optional(),
    tax_app_id: Nullable(Id),
    tax_integration_connection_id: Nullable(Id),
    tax_app_failure_policy: z.enum(TAX_APP_FAILURE_POLICIES).nullable().optional(),
    shipping_tax_mode: z.enum(SHIPPING_TAX_MODES).nullable().optional(),
    reverse_charge_enabled: z.boolean().nullable().optional(),
    country_exceptions: z.array(CountryExceptionSchema).max(250).optional(),
    price_conversion: z.enum(PRICE_CONVERSIONS).optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: ChannelTaxConfigSchema.extend({ bulk_operation_id: z.string().nullable() }),
  permissions: ['taxes:write'],
  supportsExpectedVersion: true,
  destructive: true,
  http: { path: '/channel/{channel_id}/tax-config' },
});

export const taxAppListAvailable = registry.define({
  name: 'tax_app.list_available',
  surface: 'admin',
  kind: 'get',
  title: 'List tax apps and connections',
  summary:
    'Apps and integration connections that can calculate taxes for a channel. Empty until F04 apps and F24 connectors exist.',
  input: z.object({}),
  output: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.enum(['app', 'connection']),
        status: z.string(),
        provider_keys: z.array(z.string()),
      }),
    ),
  }),
  permissions: ['taxes:read'],
  http: { method: 'GET', path: '/tax-app/available' },
});

export const channelTaxConfigUpdated = eventRegistry.define({
  type: 'channel_tax_config.updated',
  ...EVENT,
  subjectType: 'channel_tax_config',
  channelScoped: true,
  description: 'The tax settings of a channel changed; `changes` lists the fields.',
  data: z.object({ channel_id: z.string(), changes: z.array(z.string()) }),
  sample: { channel_id: 'chn_sample', changes: ['prices_entered_with_tax'] },
});

// F12 §8.2–8.5, §8.10, §9.2 and §9.4 (slice F12.3): the flat-rate engine. The operations are the
// module-to-module surface F15 and F18 call (`tax.calculate`), the display estimate F07, F11 and
// F22 call, and the Simulator of the dashboard (`tax.simulate`, with a trace).
export const TAX_SCHEMES = [
  'domestic',
  'oss',
  'origin_distance',
  'reverse_charge',
  'export',
  'exempt',
  'not_taxable',
  'no_tax',
  'tax_app',
] as const;
export const TAX_RESULT_SOURCES = [
  'flat_rates',
  'tax_app',
  'fallback_flat_rates',
  'manual',
] as const;
export const TAX_PURPOSES = ['estimate', 'calculation'] as const;

const Amount = z.string().regex(/^-?\d{1,14}(\.\d{1,4})?$/);
const TaxAddress = z.strictObject({
  country: Country,
  country_area: Subdivision.nullable().optional(),
  postal_code: z.string().max(20).nullable().optional(),
});

export const TaxLineInputSchema = z.strictObject({
  id: z.string().min(1).max(100),
  /** Resolved by the caller (F07); else the default class, or the gift card class for `gift_card`. */
  tax_class_id: Nullable(Id),
  kind: z.enum(['standard', 'gift_card']).optional(),
  quantity: z.number().int().min(1).max(1_000_000).default(1),
  /** Post-discount line total in the channel's entry basis (01 §6.3 steps 2–4). */
  total: Amount,
  is_shipping_required: z.boolean().optional(),
});
export const TaxShippingInputSchema = z.strictObject({
  tax_class_id: Nullable(Id),
  total: Amount,
});

const TaxCalculationFields = {
  channel_id: Id,
  address: TaxAddress,
  lines: z.array(TaxLineInputSchema).min(1).max(500),
  shipping: TaxShippingInputSchema.optional(),
  tax_point_date: IsoDate.optional(),
  /** F12.5: the customer whose exemptions (own and their groups') apply (BR-F12-30). */
  customer_id: Id.optional(),
  /** F12.4: the buyer's VAT ID; a valid one for the destination allows reverse charge (BR-F12-21). */
  vat_id: z.string().min(3).max(32).optional(),
  purpose: z.enum(TAX_PURPOSES).default('calculation'),
  trace: z.boolean().optional(),
};

export const TaxJurisdictionSchema = z.object({
  name: z.string(),
  type: z.string(),
  rate: z.string(),
  amount: z.string(),
  label: z.string().nullable(),
});
export const TaxComponentSchema = z.object({
  rate: z.string(),
  taxable_amount: z.string(),
  tax_amount: z.string(),
  tax_class_id: z.string().nullable(),
});
/** The TaxBreakdown of §5.13 for one line or the shipping. */
export const TaxBreakdownSchema = z.object({
  source: z.enum(TAX_RESULT_SOURCES),
  provider: z.string().nullable(),
  scheme: z.enum(TAX_SCHEMES),
  country: z.string(),
  subdivision: z.string().nullable(),
  tax_class: z
    .object({ id: z.string().nullable(), name: z.string(), rate_category: z.string() })
    .nullable(),
  rate: z.string(),
  jurisdictions: z.array(TaxJurisdictionSchema),
  taxable_amount: z.string(),
  tax_amount: z.string(),
  currency: z.string(),
  exemption: z.record(z.string(), z.unknown()).nullable(),
  reverse_charge: z.record(z.string(), z.unknown()).nullable(),
  components: z.array(TaxComponentSchema).nullable(),
  calculated_at: z.string(),
});
export const TaxLineResultSchema = z.object({
  id: z.string(),
  total_net: z.string(),
  total_gross: z.string(),
  tax_amount: z.string(),
  tax_rate: z.string(),
  unit_net: z.string().nullable(),
  unit_gross: z.string().nullable(),
  tax_class_id: z.string().nullable(),
  tax_class_name: z.string(),
  tax_country: z.string(),
  tax_subdivision: z.string().nullable(),
  tax_scheme: z.enum(TAX_SCHEMES),
  tax_breakdown: TaxBreakdownSchema,
});
export const TaxSummaryRowSchema = z.object({
  scheme: z.enum(TAX_SCHEMES),
  country: z.string(),
  rate: z.string(),
  taxable: z.string(),
  tax: z.string(),
});
export const TaxResultSchema = z.object({
  status: z.enum(['ok', 'failed']),
  source: z.enum(TAX_RESULT_SOURCES),
  is_estimate: z.boolean(),
  currency: z.string(),
  lines: z.array(TaxLineResultSchema),
  shipping: TaxLineResultSchema.nullable(),
  totals: z.object({ net: z.string(), tax: z.string(), gross: z.string() }),
  summary: z.array(TaxSummaryRowSchema),
  warnings: z.array(z.object({ code: z.string(), details: z.record(z.string(), z.unknown()) })),
  trace: z
    .array(z.object({ step: z.string(), detail: z.record(z.string(), z.unknown()) }))
    .nullable(),
});
export type TaxResult = z.infer<typeof TaxResultSchema>;
export type TaxBreakdown = z.infer<typeof TaxBreakdownSchema>;

export const taxCalculate = registry.define({
  name: 'tax.calculate',
  surface: 'admin',
  kind: 'get',
  title: 'Calculate taxes',
  summary:
    'Taxes of a set of lines and the shipping with the flat rates of the channel: the scheme (domestic, OSS, origin, export, exempt…), rate, tax, net and gross per line, the totals and a summary per scheme, country and rate. Line totals are in the channel entry basis, after discounts. Module-to-module; exposed read-only for debugging.',
  input: z.object(TaxCalculationFields),
  output: TaxResultSchema,
  permissions: ['taxes:read'],
  http: { method: 'POST', path: '/tax/calculate' },
});

export const taxSimulate = registry.define({
  name: 'tax.simulate',
  surface: 'admin',
  kind: 'get',
  title: 'Simulate a tax calculation',
  summary:
    'The same calculation with a trace of the decisions: the configuration overlay, the scheme chosen per line and the rate row used. Lines name a variant or a tax class.',
  input: z.object({
    channel_id: Id,
    address: TaxAddress,
    lines: z
      .array(
        z.strictObject({
          variant_id: Nullable(Id),
          tax_class_id: Nullable(Id),
          kind: z.enum(['standard', 'gift_card']).optional(),
          quantity: z.number().int().min(1).max(1_000_000).default(1),
          total: Amount,
        }),
      )
      .min(1)
      .max(100),
    shipping: TaxShippingInputSchema.optional(),
    tax_point_date: IsoDate.optional(),
    use_tax_app: z.boolean().optional(),
  }),
  output: TaxResultSchema,
  permissions: ['taxes:read'],
  http: { method: 'POST', path: '/tax/simulate' },
});

export const taxEstimateDisplayPrice = registry.define({
  name: 'tax.estimate_display_price',
  surface: 'admin',
  kind: 'get',
  title: 'Estimate the display price',
  summary:
    'Gross, net and the displayed price of amounts in the channel entry basis, with the flat rate of the country (the channel default country when omitted). Tax apps are never called; the result is flagged as an estimate.',
  input: z.object({
    channel_id: Id,
    country: Country.optional(),
    items: z
      .array(z.strictObject({ amount: Amount, tax_class_id: Nullable(Id) }))
      .min(1)
      .max(500),
  }),
  output: z.object({
    items: z.array(
      z.object({
        gross: z.string(),
        net: z.string(),
        display: z.string(),
        tax_rate: z.string(),
        is_estimate: z.boolean(),
      }),
    ),
  }),
  permissions: ['taxes:read'],
  http: { method: 'POST', path: '/tax/estimate-display-price' },
});
