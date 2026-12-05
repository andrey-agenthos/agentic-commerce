import {
  ApiError,
  decodePublicId,
  type Country,
  type CountrySubdivision,
  type Currency,
  type addressFormat,
  type addressValidate,
  type countryGet,
  type countryList,
  type countrySubdivisionList,
  type currencyGet,
  type currencyList,
} from '@commerce/contracts';
import type { z } from 'zod';
import type { ChannelCountries } from './ports.js';
import type { ReferenceData } from './repository.js';
import {
  formatAddress,
  localizedName,
  validateAddress,
  type CountryRow,
  type SubdivisionRow,
} from './rules.js';
import type { schema } from '@commerce/db';

type CurrencyRow = typeof schema.currency.$inferSelect;
type Input<O extends { input: z.ZodType }> = z.output<O['input']>;

export function presentCountry(row: CountryRow, locale: string | undefined): Country {
  return {
    code: row.code,
    alpha3: row.alpha3,
    numeric_code: row.numeric_code,
    name: localizedName(row.localized_names, row.name, locale),
    continent: row.continent,
    is_eu_member: row.is_eu_member,
    is_eu_vat_territory: row.is_eu_vat_territory,
    vat_excluded_subdivisions: row.vat_excluded_subdivisions,
    vat_prefix: row.vat_prefix,
    default_currency: row.default_currency,
    phone_prefix: row.phone_prefix,
    address_format: row.address_format,
    address_latin_format: row.address_latin_format,
    required_fields: row.required_fields,
    uppercase_fields: row.uppercase_fields,
    postal_code_regex: row.postal_code_regex,
    postal_code_examples: row.postal_code_examples,
    postal_code_normalization: row.postal_code_normalization,
    postal_code_label: row.postal_code_label,
    subdivision_label: row.subdivision_label,
    city_label: row.city_label,
    requires_postal_code: row.requires_postal_code,
    requires_subdivision: row.requires_subdivision,
    is_active: row.is_active,
    data_version: row.data_version,
  };
}

export function presentSubdivision(
  row: SubdivisionRow,
  locale: string | undefined,
): CountrySubdivision {
  return {
    code: row.code,
    country_code: row.country_code,
    name: localizedName(row.localized_names, row.name, locale),
    local_name: row.local_name,
    short_code: row.short_code,
    type: row.type,
    parent_code: row.parent_code,
    postal_code_regex: row.postal_code_regex,
    is_selectable: row.is_selectable,
    sort_order: row.sort_order,
  };
}

export function presentCurrency(row: CurrencyRow, locale: string | undefined): Currency {
  return {
    code: row.code,
    numeric_code: row.numeric_code,
    name: localizedName(row.localized_names, row.name, locale),
    symbol: row.symbol,
    narrow_symbol: row.narrow_symbol,
    decimals: row.decimals,
    cash_rounding_increment:
      row.cash_rounding_increment === null ? null : String(Number(row.cash_rounding_increment)),
    format_pattern: row.format_pattern,
    is_active: row.is_active,
  };
}

function notFound(): ApiError {
  return new ApiError({ code: 'NOT_FOUND' });
}

function codes(value: readonly string[] | string | undefined): Set<string> | null {
  if (value === undefined) return null;
  const list = typeof value === 'string' ? value.split(',') : value;
  return new Set(list.map((code) => code.trim().toUpperCase()).filter(Boolean));
}

function channelNotFound(field: string): ApiError {
  return new ApiError(
    {
      code: 'CHANNEL_NOT_FOUND',
      field,
      message: 'The channel does not exist.',
      messageKey: 'errors.CHANNEL_NOT_FOUND',
    },
    { status: 404 },
  );
}

export type ReferenceDataDeps = { data: ReferenceData; channels: ChannelCountries };

/** One set of handlers serves the Admin operation and its Storefront twin (same input shapes). */
export function referenceDataHandlers({ data, channels }: ReferenceDataDeps) {
  const adminChannel = async (publicId: string | undefined) => {
    if (publicId === undefined) return null;
    if (!decodePublicId('chn', publicId)) {
      throw new ApiError({
        code: 'INVALID',
        field: 'channel_id',
        details: { reason: 'invalid_id' },
      });
    }
    const found = await channels.byId(publicId);
    if (!found) throw channelNotFound('channel_id');
    return found;
  };
  const storefrontChannel = async (slug: string | undefined) => {
    if (slug === undefined) return null;
    const found = await channels.bySlug(slug);
    if (!found) throw channelNotFound('channel');
    return found;
  };

  async function list(input: Input<typeof countryList> & { channel?: string | undefined }) {
    const wanted = codes(input.codes);
    const inChannel = await storefrontChannel(input.channel);
    const order = inChannel ? new Map(inChannel.map((code, index) => [code, index])) : null;
    const active = input.is_active ?? true;
    const rows = [...(await data.countries()).values()].filter(
      (row) =>
        row.is_active === active &&
        (input.is_eu_member === undefined || row.is_eu_member === input.is_eu_member) &&
        (wanted === null || wanted.has(row.code)) &&
        (order === null || order.has(row.code)),
    );
    const collator = new Intl.Collator(input.locale ?? 'en');
    const items = rows
      .map((row) => presentCountry(row, input.locale))
      .sort((a, b) =>
        order
          ? (order.get(a.code) ?? 0) - (order.get(b.code) ?? 0)
          : collator.compare(a.name, b.name),
      );
    return { items };
  }

  async function get(input: Input<typeof countryGet>) {
    const row = (await data.countries()).get(input.id.toUpperCase());
    if (!row) throw notFound();
    const subdivisions = (await data.subdivisions(row.code))
      .filter((sub) => sub.is_selectable)
      .map((sub) => presentSubdivision(sub, input.locale));
    return { ...presentCountry(row, input.locale), subdivisions };
  }

  async function subdivisions(input: Input<typeof countrySubdivisionList>) {
    const code = input.country_code.toUpperCase();
    if (!(await data.countries()).has(code)) throw notFound();
    const rows = (await data.subdivisions(code)).filter(
      (sub) => input.selectable === undefined || sub.is_selectable === input.selectable,
    );
    return { items: rows.map((sub) => presentSubdivision(sub, input.locale)) };
  }

  async function currencies(input: Input<typeof currencyList>) {
    const active = input.is_active ?? true;
    const items = [...(await data.currencies()).values()]
      .filter((row) => row.is_active === active)
      .map((row) => presentCurrency(row, input.locale));
    return { items };
  }

  async function currency(input: Input<typeof currencyGet>) {
    const row = (await data.currencies()).get(input.id.toUpperCase());
    if (!row) throw notFound();
    return presentCurrency(row, input.locale);
  }

  async function validate(
    input: Input<typeof addressValidate>,
    channelCountries: readonly string[] | null,
  ) {
    const code = input.address.country.toUpperCase();
    const country = (await data.countries()).get(code);
    const subs = country ? (await data.subdivisions(code)).filter((s) => s.is_selectable) : [];
    return validateAddress({
      address: input.address,
      country,
      subdivisions: subs,
      channelCountries: channelCountries ? new Set(channelCountries) : null,
    });
  }

  async function format(input: Input<typeof addressFormat>) {
    const country = (await data.countries()).get(input.address.country.toUpperCase());
    if (!country) {
      throw new ApiError({
        code: 'INVALID',
        field: 'address.country',
        details: { reason: 'unknown_country' },
      });
    }
    return {
      lines: formatAddress({
        address: input.address,
        country,
        subdivisions: await data.subdivisions(country.code),
        style: input.style,
        countryName: localizedName(country.localized_names, country.name, input.locale),
      }),
    };
  }

  return {
    countryList: (input: Input<typeof countryList>) => list(input),
    storefrontCountryList: list,
    countryGet: get,
    countrySubdivisionList: subdivisions,
    currencyList: currencies,
    currencyGet: currency,
    addressValidate: async (input: Input<typeof addressValidate>) =>
      validate(input, await adminChannel(input.channel_id)),
    storefrontAddressValidate: async (input: {
      address: Input<typeof addressValidate>['address'];
      channel?: string | undefined;
    }) => validate(input, await storefrontChannel(input.channel)),
    addressFormat: format,
  };
}
