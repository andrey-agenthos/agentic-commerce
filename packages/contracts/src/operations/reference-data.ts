// F05 §9.4 reference data (global, cached): countries, subdivisions, currencies and the address
// operations. Handlers: apps/api/src/reference-data.
//
// An operation has one surface, so each is defined twice: `<name>` on Admin (any authenticated
// principal) and `storefront_<name>` on the Storefront (publishable key). Both serve the same
// path under their own base path and share one handler.
import { z } from 'zod';
import { registry } from './registry.js';

export const ADDRESS_FIELD_CODES = [
  'first_name',
  'last_name',
  'company_name',
  'street_address_1',
  'street_address_2',
  'city',
  'city_area',
  'postal_code',
  'country_area',
  'phone',
  'vat_id',
] as const;

export const AddressFieldSchema = z.enum(ADDRESS_FIELD_CODES);
export const ContinentSchema = z.enum(['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA']);
export const AddressStyleSchema = z.enum(['multiline', 'single_line', 'label']);
export const AddressValidationStatusSchema = z.enum([
  'unvalidated',
  'valid',
  'invalid',
  'overridden',
]);

/** Error codes of `address.validate` (F05 §9.4). `INVALID` covers an unknown or inactive country. */
export const AddressErrorCodeSchema = z.enum([
  'REQUIRED',
  'INVALID',
  'POSTAL_CODE_INVALID',
  'SUBDIVISION_INVALID',
  'COUNTRY_NOT_IN_CHANNEL',
]);
export type AddressErrorCode = z.infer<typeof AddressErrorCodeSchema>;

const Text = (max: number) => z.string().max(max).nullish();

/** The Address value object (01 §5.1). */
export const AddressSchema = z.object({
  first_name: Text(256),
  last_name: Text(256),
  company_name: Text(256),
  street_address_1: Text(256),
  street_address_2: Text(256),
  city: Text(256),
  city_area: Text(128),
  postal_code: Text(20),
  /** ISO 3166-1 alpha-2. */
  country: z.string().length(2),
  /** ISO 3166-2 code, short code or name of a subdivision; normalized to the ISO 3166-2 code. */
  country_area: Text(128),
  phone: Text(32),
  vat_id: Text(32),
  validation_status: AddressValidationStatusSchema.nullish(),
});
export type Address = z.infer<typeof AddressSchema>;

const Localized = z.string().min(2).max(35).optional();
const Flag = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

export const CountrySubdivisionSchema = z.object({
  code: z.string(),
  country_code: z.string(),
  name: z.string(),
  local_name: z.string().nullable(),
  short_code: z.string().nullable(),
  type: z.string(),
  parent_code: z.string().nullable(),
  postal_code_regex: z.string().nullable(),
  is_selectable: z.boolean(),
  sort_order: z.number().int(),
});
export type CountrySubdivision = z.infer<typeof CountrySubdivisionSchema>;

/** A country with its address rules (F05 §5.10). `name` is in the requested `locale`. */
export const CountrySchema = z.object({
  code: z.string(),
  alpha3: z.string(),
  numeric_code: z.string(),
  name: z.string(),
  continent: ContinentSchema,
  is_eu_member: z.boolean(),
  is_eu_vat_territory: z.boolean(),
  vat_excluded_subdivisions: z.array(z.string()),
  vat_prefix: z.string().nullable(),
  default_currency: z.string().nullable(),
  phone_prefix: z.string().nullable(),
  address_format: z.string(),
  address_latin_format: z.string().nullable(),
  required_fields: z.array(AddressFieldSchema),
  uppercase_fields: z.array(AddressFieldSchema),
  postal_code_regex: z.string().nullable(),
  postal_code_examples: z.array(z.string()),
  postal_code_normalization: z.object({
    uppercase: z.boolean().optional(),
    strip: z.string().optional(),
    insert_space_at: z.number().int().optional(),
  }),
  postal_code_label: z.string(),
  subdivision_label: z.string(),
  city_label: z.string(),
  requires_postal_code: z.boolean(),
  requires_subdivision: z.boolean(),
  is_active: z.boolean(),
  data_version: z.string(),
});
export type Country = z.infer<typeof CountrySchema>;

export const CountryWithSubdivisionsSchema = CountrySchema.extend({
  /** The selectable subdivisions, in picker order. Empty when the country has no closed list. */
  subdivisions: z.array(CountrySubdivisionSchema),
});

export const CurrencySchema = z.object({
  code: z.string(),
  numeric_code: z.string(),
  name: z.string(),
  symbol: z.string(),
  narrow_symbol: z.string(),
  decimals: z.number().int().min(0).max(4),
  /** Decimal string, e.g. "0.05" for CHF; null when cash is not rounded further. */
  cash_rounding_increment: z.string().nullable(),
  format_pattern: z.string(),
  is_active: z.boolean(),
});
export type Currency = z.infer<typeof CurrencySchema>;

export const AddressValidationSchema = z.object({
  valid: z.boolean(),
  /** The address with normalized postal code, country area and country; null unless `valid`. */
  normalized: AddressSchema.nullable(),
  errors: z.array(z.object({ field: z.string(), code: AddressErrorCodeSchema })),
});
export type AddressValidation = z.infer<typeof AddressValidationSchema>;

const CountryListFilter = {
  is_eu_member: Flag.optional(),
  /** Defaults to active countries only; `false` lists the inactive ones. */
  is_active: Flag.optional(),
  /** Comma-separated in a query string, an array in a body. */
  codes: z.union([z.array(z.string().length(2)).max(250), z.string().max(750)]).optional(),
  locale: Localized,
};
const CountryList = z.object({ items: z.array(CountrySchema) });
const SubdivisionList = z.object({ items: z.array(CountrySubdivisionSchema) });
const CurrencyList = z.object({ items: z.array(CurrencySchema) });
const CurrencyListFilter = { is_active: Flag.optional(), locale: Localized };

const ValidateAddress = { address: AddressSchema };
const FormatAddress = {
  address: AddressSchema,
  style: AddressStyleSchema.default('multiline'),
  locale: Localized,
};
const FormattedAddress = z.object({ lines: z.array(z.string()) });

const READ = { access: 'authenticated' as const, permissions: [] as const };

// -- Admin -------------------------------------------------------------------------------------

export const countryList = registry.define({
  name: 'country.list',
  surface: 'admin',
  kind: 'list',
  title: 'List countries',
  summary: 'Lists countries with their address rules (global reference data).',
  input: z.object(CountryListFilter),
  output: CountryList,
  ...READ,
});

export const countryGet = registry.define({
  name: 'country.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a country',
  summary: 'Reads one country by ISO 3166-1 alpha-2 code, with its selectable subdivisions.',
  input: z.object({ id: z.string().length(2), locale: Localized }),
  output: CountryWithSubdivisionsSchema,
  ...READ,
});

export const countrySubdivisionList = registry.define({
  name: 'country_subdivision.list',
  surface: 'admin',
  kind: 'list',
  title: 'List country subdivisions',
  summary: 'Lists the ISO 3166-2 subdivisions of one country.',
  input: z.object({
    country_code: z.string().length(2),
    selectable: Flag.optional(),
    locale: Localized,
  }),
  output: SubdivisionList,
  ...READ,
});

export const currencyList = registry.define({
  name: 'currency.list',
  surface: 'admin',
  kind: 'list',
  title: 'List currencies',
  summary: 'Lists ISO 4217 currencies. Only active currencies can be used by channels.',
  input: z.object(CurrencyListFilter),
  output: CurrencyList,
  ...READ,
});

export const currencyGet = registry.define({
  name: 'currency.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a currency',
  summary: 'Reads one currency by ISO 4217 code.',
  input: z.object({ id: z.string().length(3), locale: Localized }),
  output: CurrencySchema,
  ...READ,
});

export const addressValidate = registry.define({
  name: 'address.validate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Validate an address',
  summary:
    'Checks an address against the country rules (required fields, postal code, subdivision) and returns it normalized. Does not store anything.',
  input: z.object({ ...ValidateAddress, channel_id: z.string().max(64).optional() }),
  output: AddressValidationSchema,
  ...READ,
});

export const addressFormat = registry.define({
  name: 'address.format',
  surface: 'admin',
  kind: 'read_action',
  title: 'Format an address',
  summary: 'Renders an address in the display order of its country.',
  input: z.object(FormatAddress),
  output: FormattedAddress,
  ...READ,
});

// -- Storefront --------------------------------------------------------------------------------

const StorefrontChannel = { channel: z.string().min(1).max(100).optional() };
const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };

export const storefrontCountryList = registry.define({
  name: 'storefront_country.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List countries',
  summary:
    'Lists countries with their address rules; limited to the channel countries with `channel`.',
  input: z.object({ ...CountryListFilter, ...StorefrontChannel }),
  output: CountryList,
  http: { path: '/country' },
  ...STOREFRONT,
});

export const storefrontCountryGet = registry.define({
  name: 'storefront_country.get',
  surface: 'storefront',
  kind: 'get',
  title: 'Get a country',
  summary: 'Reads one country by ISO 3166-1 alpha-2 code, with its selectable subdivisions.',
  input: z.object({ id: z.string().length(2), locale: Localized }),
  output: CountryWithSubdivisionsSchema,
  http: { path: '/country/{id}' },
  ...STOREFRONT,
});

export const storefrontCountrySubdivisionList = registry.define({
  name: 'storefront_country_subdivision.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List country subdivisions',
  summary: 'Lists the ISO 3166-2 subdivisions of one country.',
  input: z.object({
    country_code: z.string().length(2),
    selectable: Flag.optional(),
    locale: Localized,
  }),
  output: SubdivisionList,
  http: { path: '/country-subdivision' },
  ...STOREFRONT,
});

export const storefrontCurrencyList = registry.define({
  name: 'storefront_currency.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List currencies',
  summary: 'Lists ISO 4217 currencies.',
  input: z.object(CurrencyListFilter),
  output: CurrencyList,
  http: { path: '/currency' },
  ...STOREFRONT,
});

export const storefrontCurrencyGet = registry.define({
  name: 'storefront_currency.get',
  surface: 'storefront',
  kind: 'get',
  title: 'Get a currency',
  summary: 'Reads one currency by ISO 4217 code.',
  input: z.object({ id: z.string().length(3), locale: Localized }),
  output: CurrencySchema,
  http: { path: '/currency/{id}' },
  ...STOREFRONT,
});

export const storefrontAddressValidate = registry.define({
  name: 'storefront_address.validate',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Validate an address',
  summary:
    'Checks an address against the country rules and returns it normalized; with `channel` the country must be one the channel sells to.',
  input: z.object({ ...ValidateAddress, ...StorefrontChannel }),
  output: AddressValidationSchema,
  http: { path: '/address/validate' },
  ...STOREFRONT,
});

export const storefrontAddressFormat = registry.define({
  name: 'storefront_address.format',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Format an address',
  summary: 'Renders an address in the display order of its country.',
  input: z.object(FormatAddress),
  output: FormattedAddress,
  http: { path: '/address/format' },
  ...STOREFRONT,
});
