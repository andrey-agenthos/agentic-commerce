import {
  countryGet,
  countryList,
  taxClassList,
  TaxConfigurationSchema,
  TaxExemptionSchema,
  type TaxExemption,
} from '@commerce/contracts';

const country = (code: string, name: string, eu: boolean) => ({
  code,
  alpha3: `${code}X`,
  numeric_code: '000',
  name,
  continent: eu ? 'EU' : 'NA',
  is_eu_member: eu,
  is_eu_vat_territory: eu,
  vat_excluded_subdivisions: [],
  vat_prefix: eu ? code : null,
  default_currency: 'EUR',
  phone_prefix: null,
  address_format: '%N%n%A',
  address_latin_format: null,
  required_fields: [],
  uppercase_fields: [],
  postal_code_regex: null,
  postal_code_examples: [],
  postal_code_normalization: {},
  postal_code_label: 'postal',
  subdivision_label: 'state',
  city_label: 'city',
  requires_postal_code: false,
  requires_subdivision: false,
  is_active: true,
  data_version: '1',
});

export const COUNTRIES = countryList.output.parse({
  items: [
    country('HR', 'Croatia', true),
    country('SI', 'Slovenia', true),
    country('US', 'United States', false),
  ],
});

export function countryDetail(code: string) {
  return countryGet.output.parse({
    ...COUNTRIES.items.find((item) => item.code === code),
    subdivisions:
      code === 'US'
        ? [
            {
              code: 'US-TX',
              country_code: 'US',
              name: 'Texas',
              local_name: null,
              short_code: 'TX',
              postal_code_regex: null,
              type: 'state',
              parent_code: null,
              is_selectable: true,
              sort_order: 0,
            },
          ]
        : [],
  });
}

export const CLASSES = taxClassList.output.parse({
  items: [
    {
      id: 'txc_a',
      name: 'Standard',
      code: 'standard',
      rate_category: 'standard',
      is_default: true,
      description: null,
      tax_app_codes: {},
      sort_order: 0,
      external_reference: null,
      usage: { product_types: 0, products: 0, shipping_methods: 0 },
      version: 1,
      metadata: {},
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    },
  ],
});

export const CONFIGURATION = TaxConfigurationSchema.parse({
  default_tax_class_id: 'txc_a',
  default_shipping_tax_class_id: null,
  gift_card_tax_class_id: null,
  shipping_tax_mode: 'tax_class',
  origin_country: 'HR',
  origin_subdivision: null,
  eu_rate_basis: 'destination',
  oss_registered: false,
  oss_member_state: null,
  ioss_registered: false,
  eu_distance_sales_threshold_alert: true,
  vat_registrations: [],
  reverse_charge_enabled: true,
  vat_validation_mode: 'vies',
  vat_validation_unavailable_policy: 'charge_tax',
  vat_validation_cache_days: 30,
  missing_rate_policy: 'zero',
  tax_app_timeout_ms: 10000,
  tax_app_failure_policy: 'block',
  exemption_requires_review: true,
  eu_distance_sales_ytd: '0',
  version: 4,
  updated_at: '2026-12-01T00:00:00.000Z',
});

export const exemption = (extra: Partial<TaxExemption> = {}): TaxExemption =>
  TaxExemptionSchema.parse({
    id: 'txe_1',
    subject_type: 'customer',
    customer_id: 'cus_1',
    customer_group_id: null,
    kind: 'exempt',
    reason: 'resale',
    reason_note: null,
    certificate_number: 'TX-123',
    certificate_asset_id: null,
    issuing_country: 'US',
    issuing_subdivision: 'US-TX',
    countries: ['US'],
    subdivisions: ['US-TX'],
    tax_class_ids: [],
    applies_to_shipping: true,
    valid_from: '2026-01-01',
    valid_until: null,
    status: 'active',
    tax_app_exemption_code: null,
    reviewed_at: null,
    rejection_reason: null,
    version: 2,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...extra,
  });
