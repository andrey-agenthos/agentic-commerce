// F05 §9.1 store settings (slice F05.2): `store_settings.get`, `.update` and `.preview_number`.
// Handlers: apps/api/src/store-settings. `validate_vat_id` (needs F12's VIES service), `render_url`
// (F05.3 URL templates) and `translate` (F05.9) arrive with their slices.
//
// The singleton has no id: it is the settings of the request's environment, served at
// `/store-settings`.
import { z } from 'zod';
import { defineEvent, eventRegistry } from '../events.js';
import { ExpectedVersionSchema } from '../list.js';
import { NUMBER_FORMAT_KINDS, NUMBER_RESETS, NUMBER_SCOPES } from '../number-format.js';
import { AddressSchema } from './reference-data.js';
import { registry } from './registry.js';

const HexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const HttpsUrl = z
  .url()
  .max(2048)
  .refine((value) => value.startsWith('https://'), { message: 'must be an https URL' });
const Email = z.email().max(254);
const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);
const PageRef = z.string().regex(/^pag_[0-9A-Za-z]{22}$/);

export const WeightUnitSchema = z.enum(['g', 'kg', 'lb', 'oz']);
export const DimensionUnitSchema = z.enum(['mm', 'cm', 'm', 'in', 'ft']);
export const EmailFontSchema = z.enum(['system_sans', 'system_serif', 'inter', 'georgia', 'arial']);

export const NumberFormatSchema = z.object({
  format: z.string().min(1).max(64),
  start: z.number().int().min(1).max(2_147_483_647),
  reset: z.enum(NUMBER_RESETS),
  scope: z.enum(NUMBER_SCOPES),
});
const NumberFormatsShape = Object.fromEntries(
  NUMBER_FORMAT_KINDS.map((kind) => [kind, NumberFormatSchema]),
) as Record<(typeof NUMBER_FORMAT_KINDS)[number], typeof NumberFormatSchema>;
export const NumberFormatsSchema = z.object(NumberFormatsShape);
const NumberFormatsPatch = z.object(NumberFormatsShape).partial().strict();

export const COMPANY_IDENTIFIER_TYPES = [
  'nip',
  'regon',
  'krs',
  'eori',
  'oss',
  'ioss',
  'us_ein',
  'uk_crn',
  'uk_vat',
  'ch_uid',
  'abn',
  'gst',
  'other',
] as const;

export const CompanyIdentifierSchema = z
  .object({
    type: z.enum(COMPANY_IDENTIFIER_TYPES),
    value: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9 .\-/]+$/),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    scheme: z.string().max(16).optional(),
    label: z.string().min(1).max(64).optional(),
  })
  .refine((identifier) => identifier.type !== 'other' || identifier.label !== undefined, {
    message: 'label is required for type other',
    path: ['label'],
  });
export const CompanyIdentifiersSchema = z
  .array(CompanyIdentifierSchema)
  .max(10)
  .refine(
    (items) =>
      new Set(items.map((item) => `${item.type}:${item.country ?? ''}`)).size === items.length,
    { message: 'a (type, country) pair appears twice' },
  );

const LegalLinkSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('page'), page_id: PageRef }),
  z.object({ type: z.literal('url'), url: HttpsUrl }),
  z.object({ type: z.literal('asset'), asset_id: AssetRef }),
]);
export const LEGAL_LINK_KEYS = [
  'terms',
  'privacy',
  'returns',
  'shipping',
  'imprint',
  'cookies',
  'withdrawal_form',
  'accessibility',
] as const;
const LegalLinksShape = Object.fromEntries(
  LEGAL_LINK_KEYS.map((key) => [key, LegalLinkSchema.nullable().optional()]),
);
export const LegalLinksSchema = z.object(LegalLinksShape).strict();

export const SOCIAL_NETWORKS = [
  'facebook',
  'instagram',
  'x',
  'tiktok',
  'youtube',
  'linkedin',
  'pinterest',
  'threads',
] as const;
export const SocialLinksSchema = z
  .object(Object.fromEntries(SOCIAL_NETWORKS.map((key) => [key, HttpsUrl.optional()])))
  .strict();

export const BrandColorsSchema = z.object({
  primary: HexColor,
  accent: HexColor,
  background: HexColor,
  text: HexColor,
  button_text: HexColor,
});

export const CatalogSettingsSchema = z.object({
  sku_required: z.boolean(),
  track_inventory_default: z.boolean(),
  omnibus_mode: z.enum(['off', 'eu']),
  digital_max_downloads: z.number().int().min(1).max(1000).nullable(),
  digital_url_valid_days: z.number().int().min(1).max(3650).nullable(),
  digital_automatic_fulfillment: z.boolean(),
});

export const AddressSettingsSchema = z.object({
  validation_mode: z.enum(['off', 'warn', 'enforce']),
  preserve_all_fields: z.boolean(),
  autocomplete_connection_id: z.string().max(64).nullable(),
});

const days = (min: number, max: number) => z.number().int().min(min).max(max);
export const DataRetentionSchema = z.object({
  abandoned_checkout_days: days(7, 730),
  guest_profile_inactivity_days: days(180, 3650).nullable(),
  customer_inactivity_anonymize_days: days(365, 3650).nullable(),
  order_pii_anonymize_after_days: days(1825, 7300).nullable(),
  tracked_event_days: days(30, 3650),
  message_body_days: days(7, 730),
  staff_notification_days: days(30, 365),
  translation_job_item_days: days(30, 730),
  exchange_rate_history_days: days(365, 3650).nullable(),
});

/** Read-only here: F05.8 and F05.11 own the screens and rules of these two objects. */
const FreeObject = z.record(z.string(), z.unknown());

export const StoreSettingsSchema = z.object({
  /** `env_…`: the settings belong to exactly one environment. */
  environment_id: z.string(),
  store_name: z.string(),
  store_description: z.string().nullable(),
  header_text: z.string().nullable(),
  legal_name: z.string().nullable(),
  legal_form: z.string().nullable(),
  company_registration_number: z.string().nullable(),
  registration_authority: z.string().nullable(),
  /** Decimal string (numeric(19,4)). */
  share_capital_amount: z.string().nullable(),
  share_capital_currency: z.string().nullable(),
  vat_id: z.string().nullable(),
  vat_id_validation_status: z.enum(['unvalidated', 'valid', 'invalid']),
  company_identifiers: z.array(CompanyIdentifierSchema),
  legal_address: AddressSchema.nullable(),
  support_email: z.string().nullable(),
  support_phone: z.string().nullable(),
  support_url: z.string().nullable(),
  support_hours: z.string().nullable(),
  sender_name: z.string().nullable(),
  reply_to_email: z.string().nullable(),
  staff_alert_extra_recipients: z.array(z.string()),
  timezone: z.string(),
  default_country: z.string(),
  /** The environment's default (source) locale, from `environment_locale` (F05.3). */
  default_locale: z.string().nullable(),
  weight_unit: WeightUnitSchema,
  dimension_unit: DimensionUnitSchema,
  week_start: z.number().int(),
  fiscal_year_start_month: z.number().int(),
  number_formats: NumberFormatsSchema,
  non_production_number_prefix: z.string(),
  logo_asset_id: z.string().nullable(),
  logo_dark_asset_id: z.string().nullable(),
  icon_asset_id: z.string().nullable(),
  email_header_asset_id: z.string().nullable(),
  brand_colors: BrandColorsSchema,
  email_font: EmailFontSchema,
  email_footer_text: z.string().nullable(),
  social_links: SocialLinksSchema,
  storefront_url: z.string().nullable(),
  default_url_templates: FreeObject,
  legal_links: LegalLinksSchema,
  catalog_settings: CatalogSettingsSchema,
  address_settings: AddressSettingsSchema,
  data_retention: DataRetentionSchema,
  storefront_api_enabled: z.boolean(),
  maintenance_message: z.string().nullable(),
  exchange_rate_settings: FreeObject,
  translation_settings: FreeObject,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
});
export type StoreSettings = z.infer<typeof StoreSettingsSchema>;

export const storeSettingsGet = registry.define({
  name: 'store_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get store settings',
  summary:
    'Reads the store settings of the environment: identity, legal entity, units, number formats, branding, legal links, catalog defaults, address handling and data retention.',
  input: z.object({
    /** Translated [T] fields arrive with F05.9; until then the source locale is returned. */
    locale: z.string().min(2).max(35).optional(),
  }),
  output: StoreSettingsSchema,
  permissions: ['settings:read'],
  http: { path: '/store-settings' },
});

const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

export const storeSettingsUpdate = registry.define({
  name: 'store_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update store settings',
  summary:
    'Changes any subset of the store settings. Object settings (number_formats, brand_colors, legal_links, catalog_settings, address_settings, data_retention) merge by key; `company_identifiers`, `social_links` and `legal_address` are replaced. Send null to clear an optional value.',
  input: z.object({
    store_name: z.string().min(1).max(100).optional(),
    store_description: Nullable(z.string().max(500)),
    header_text: Nullable(z.string().max(200)),
    legal_name: Nullable(z.string().max(256)),
    legal_form: Nullable(z.string().max(64)),
    company_registration_number: Nullable(z.string().max(64)),
    registration_authority: Nullable(z.string().max(256)),
    share_capital_amount: Nullable(z.string().regex(/^\d{1,15}(\.\d{1,4})?$/)),
    share_capital_currency: Nullable(z.string().regex(/^[A-Z]{3}$/)),
    /** Format is checked by the handler (`VAT_ID_FORMAT_INVALID`). */
    vat_id: Nullable(z.string().max(32)),
    company_identifiers: CompanyIdentifiersSchema.optional(),
    legal_address: Nullable(AddressSchema),
    support_email: Nullable(Email),
    support_phone: Nullable(z.string().regex(/^\+[1-9]\d{1,14}$/)),
    support_url: Nullable(HttpsUrl),
    support_hours: Nullable(z.string().max(200)),
    sender_name: Nullable(
      z
        .string()
        .max(100)
        .regex(/^[^<>"]*$/),
    ),
    reply_to_email: Nullable(Email),
    staff_alert_extra_recipients: z.array(Email).max(10).optional(),
    timezone: z.string().min(1).max(64).optional(),
    default_country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    weight_unit: WeightUnitSchema.optional(),
    dimension_unit: DimensionUnitSchema.optional(),
    week_start: z.number().int().min(1).max(7).optional(),
    fiscal_year_start_month: z.number().int().min(1).max(12).optional(),
    number_formats: NumberFormatsPatch.optional(),
    non_production_number_prefix: z
      .string()
      .max(10)
      .regex(/^[A-Z0-9-]*$/)
      .optional(),
    logo_asset_id: Nullable(AssetRef),
    logo_dark_asset_id: Nullable(AssetRef),
    icon_asset_id: Nullable(AssetRef),
    email_header_asset_id: Nullable(AssetRef),
    brand_colors: BrandColorsSchema.partial().strict().optional(),
    email_font: EmailFontSchema.optional(),
    email_footer_text: Nullable(z.string().max(1000)),
    social_links: SocialLinksSchema.optional(),
    storefront_url: Nullable(
      HttpsUrl.refine((value) => !value.endsWith('/'), { message: 'no trailing slash' }),
    ),
    legal_links: LegalLinksSchema.optional(),
    catalog_settings: CatalogSettingsSchema.partial().strict().optional(),
    address_settings: AddressSettingsSchema.partial().strict().optional(),
    data_retention: DataRetentionSchema.partial().strict().optional(),
    storefront_api_enabled: z.boolean().optional(),
    maintenance_message: Nullable(z.string().max(500)),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: StoreSettingsSchema,
  permissions: ['settings:write'],
  http: { path: '/store-settings' },
});

export const storeSettingsPreviewNumber = registry.define({
  name: 'store_settings.preview_number',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview a number',
  summary:
    'Shows the next number of a kind (order, invoice, …) for a format, the stored one unless `format` is given, and the value the sequence would draw.',
  input: z.object({
    kind: z.enum(NUMBER_FORMAT_KINDS),
    format: z.string().min(1).max(64).optional(),
    channel_id: z.string().optional(),
    /** The moment the number is allocated; defaults to now. */
    at: z.iso.datetime().optional(),
  }),
  output: z.object({ example: z.string(), next_value: z.number().int() }),
  permissions: ['settings:read'],
  http: { method: 'GET', path: '/store-settings/preview-number' },
});

/** F05 §10.1. The payload is the settings snapshot; `changes` carries `{ field: [old, new] }`. */
export const storeSettingsUpdated = eventRegistry.define({
  type: 'store_settings.updated',
  emitterModule: 'F05',
  subjectType: 'store_settings',
  description: 'The store settings of the environment changed.',
  data: StoreSettingsSchema,
  sample: {
    environment_id: 'env_0000000000000000000000',
    store_name: 'Example',
    store_description: null,
    header_text: null,
    legal_name: null,
    legal_form: null,
    company_registration_number: null,
    registration_authority: null,
    share_capital_amount: null,
    share_capital_currency: null,
    vat_id: null,
    vat_id_validation_status: 'unvalidated',
    company_identifiers: [],
    legal_address: null,
    support_email: null,
    support_phone: null,
    support_url: null,
    support_hours: null,
    sender_name: null,
    reply_to_email: null,
    staff_alert_extra_recipients: [],
    timezone: 'UTC',
    default_country: 'DE',
    default_locale: 'en',
    weight_unit: 'kg',
    dimension_unit: 'cm',
    week_start: 1,
    fiscal_year_start_month: 1,
    number_formats: {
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
    },
    non_production_number_prefix: 'TEST-',
    logo_asset_id: null,
    logo_dark_asset_id: null,
    icon_asset_id: null,
    email_header_asset_id: null,
    brand_colors: {
      primary: '#111827',
      accent: '#2563EB',
      background: '#FFFFFF',
      text: '#111827',
      button_text: '#FFFFFF',
    },
    email_font: 'system_sans',
    email_footer_text: null,
    social_links: {},
    storefront_url: null,
    default_url_templates: {},
    legal_links: {},
    catalog_settings: {
      sku_required: false,
      track_inventory_default: true,
      omnibus_mode: 'eu',
      digital_max_downloads: 5,
      digital_url_valid_days: 30,
      digital_automatic_fulfillment: true,
    },
    address_settings: {
      validation_mode: 'warn',
      preserve_all_fields: false,
      autocomplete_connection_id: null,
    },
    data_retention: {
      abandoned_checkout_days: 90,
      guest_profile_inactivity_days: null,
      customer_inactivity_anonymize_days: null,
      order_pii_anonymize_after_days: null,
      tracked_event_days: 395,
      message_body_days: 90,
      staff_notification_days: 90,
      translation_job_item_days: 180,
      exchange_rate_history_days: null,
    },
    storefront_api_enabled: true,
    maintenance_message: null,
    exchange_rate_settings: {},
    translation_settings: {},
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    version: 1,
    metadata: {},
  },
  requiredPermission: 'settings:read',
});
