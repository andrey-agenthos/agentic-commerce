// Address rules of F05 §5.10 as pure functions over the country and subdivision rows, so the
// validation and formatting need no database and are tested on their own.
import type { Address, AddressErrorCode } from '@commerce/contracts';
import type { schema } from '@commerce/db';

type AddressRuleField = (typeof schema.ADDRESS_RULE_FIELDS)[number];

export type CountryRow = typeof schema.country.$inferSelect;
export type SubdivisionRow = typeof schema.countrySubdivision.$inferSelect;
export type AddressStyle = 'multiline' | 'single_line' | 'label';

const patterns = new Map<string, RegExp>();
function pattern(source: string): RegExp {
  let regex = patterns.get(source);
  if (!regex) {
    regex = new RegExp(source);
    patterns.set(source, regex);
  }
  return regex;
}

const clean = (value: string | null | undefined): string => (value ?? '').trim();

/** Lower case without accents, so "Zürich", "zurich" and "ZÜRICH" are one key. */
export function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/** The name in `locale`, the language of `locale`, or the English one (CLDR names, F05 §5.10). */
export function localizedName(
  names: Readonly<Record<string, string>>,
  english: string,
  locale: string | undefined,
): string {
  if (locale === undefined) return english;
  const exact = names[locale];
  if (exact !== undefined) return exact;
  const language = locale.split('-')[0] ?? locale;
  return names[language] ?? english;
}

/** Applies the country's normalizer (01 §5.1) to a postal code. It never invents characters. */
export function normalizePostalCode(country: CountryRow, raw: string): string {
  const rule = country.postal_code_normalization;
  let value = raw.trim();
  if (rule.strip) value = value.replace(new RegExp(rule.strip, 'g'), '');
  if (rule.uppercase === true) value = value.toUpperCase();
  const at = rule.insert_space_at;
  if (at !== undefined && at !== 0) {
    const index = at > 0 ? at : value.length + at;
    if (index > 0 && index < value.length) value = `${value.slice(0, index)} ${value.slice(index)}`;
  }
  return value;
}

/** The selectable subdivision a free value names: ISO code, short code, name or local name. */
export function findSubdivision(
  subdivisions: readonly SubdivisionRow[],
  value: string,
): SubdivisionRow | undefined {
  const key = fold(value);
  if (key === '') return undefined;
  return subdivisions.find(
    (row) =>
      fold(row.code) === key ||
      fold(row.code.slice(row.country_code.length + 1)) === key ||
      (row.short_code !== null && fold(row.short_code) === key) ||
      fold(row.name) === key ||
      (row.local_name !== null && fold(row.local_name) === key),
  );
}

export type ValidationError = { field: string; code: AddressErrorCode };
export type ValidationResult = {
  valid: boolean;
  normalized: Address | null;
  errors: ValidationError[];
};

const TEXT_FIELDS = [
  'first_name',
  'last_name',
  'company_name',
  'street_address_1',
  'street_address_2',
  'city',
  'city_area',
  'phone',
  'vat_id',
] as const;

/**
 * Checks an address against its country (F05 §9.4): required fields, postal code, subdivision.
 * `channelCountries` is the set the channel sells to, or null when no channel was asked for.
 * `normalized` is returned only for a valid address.
 */
export function validateAddress(input: {
  address: Address;
  country: CountryRow | undefined;
  /** The selectable subdivisions of the country. */
  subdivisions: readonly SubdivisionRow[];
  channelCountries: ReadonlySet<string> | null;
}): ValidationResult {
  const { address, country, subdivisions, channelCountries } = input;
  if (!country?.is_active) {
    return { valid: false, normalized: null, errors: [{ field: 'country', code: 'INVALID' }] };
  }
  const errors: ValidationError[] = [];
  if (channelCountries && !channelCountries.has(country.code)) {
    errors.push({ field: 'country', code: 'COUNTRY_NOT_IN_CHANNEL' });
  }

  const missing = new Set(country.required_fields.filter((field) => clean(address[field]) === ''));
  for (const field of country.required_fields) {
    if (missing.has(field)) errors.push({ field, code: 'REQUIRED' });
  }

  const normalized: Address = { country: country.code };
  for (const field of TEXT_FIELDS) {
    const value = clean(address[field]);
    if (value !== '') normalized[field] = value;
  }

  // Subdivision first: it can also constrain the postal code.
  let subdivision: SubdivisionRow | undefined;
  const area = clean(address.country_area);
  if (area !== '') {
    if (subdivisions.length > 0) {
      subdivision = findSubdivision(subdivisions, area);
      if (subdivision) normalized.country_area = subdivision.code;
      else errors.push({ field: 'country_area', code: 'SUBDIVISION_INVALID' });
    } else {
      normalized.country_area = area;
    }
  }

  const postal = clean(address.postal_code);
  if (postal !== '') {
    const candidate = normalizePostalCode(country, postal);
    const matches =
      country.postal_code_regex === null ||
      pattern(`^(?:${country.postal_code_regex})$`).test(candidate);
    const inSubdivision =
      subdivision?.postal_code_regex === undefined ||
      subdivision.postal_code_regex === null ||
      pattern(subdivision.postal_code_regex).test(candidate.toUpperCase());
    if (matches && inSubdivision) normalized.postal_code = candidate;
    else errors.push({ field: 'postal_code', code: 'POSTAL_CODE_INVALID' });
  }

  if (address.validation_status) normalized.validation_status = address.validation_status;
  return errors.length === 0
    ? { valid: true, normalized, errors }
    : { valid: false, normalized: null, errors };
}

const LATIN = /^[\p{Script=Latin}\p{N}\p{P}\p{S}\p{Z}]*$/u;
const TOKEN_FIELD = {
  O: 'company_name',
  D: 'city_area',
  C: 'city',
  S: 'country_area',
  Z: 'postal_code',
} as const;

/**
 * Renders an address in the order of its country's Google i18n format (`%N %O %A %D %C %S %Z`,
 * `%n` = new line). Empty parts and the separators next to them disappear. `label` is upper case
 * and ends with the country name; the other styles leave the country out.
 */
export function formatAddress(input: {
  address: Address;
  country: CountryRow;
  /** Subdivisions of the country, to show the short code (`CA`) instead of the ISO code. */
  subdivisions: readonly SubdivisionRow[];
  style: AddressStyle;
  countryName: string;
}): string[] {
  const { address, country, subdivisions, style, countryName } = input;
  const texts = Object.values(address).filter(
    (value): value is string => typeof value === 'string',
  );
  const latin = texts.every((text) => LATIN.test(text));
  const format =
    latin && country.address_latin_format !== null
      ? country.address_latin_format
      : country.address_format;

  const upper = new Set(country.uppercase_fields);
  const value = (field: AddressRuleField): string => {
    const text = clean(address[field]);
    return upper.has(field) ? text.toUpperCase() : text;
  };
  const subdivision = findSubdivision(subdivisions, clean(address.country_area));
  const area = subdivision
    ? (subdivision.short_code ??
      (latin ? subdivision.name : (subdivision.local_name ?? subdivision.name)))
    : clean(address.country_area);
  const values: Record<string, string> = {
    N: [clean(address.first_name), clean(address.last_name)].filter(Boolean).join(' '),
    O: value(TOKEN_FIELD.O),
    D: value(TOKEN_FIELD.D),
    C: value(TOKEN_FIELD.C),
    S: upper.has('country_area') ? area.toUpperCase() : area,
    Z: value(TOKEN_FIELD.Z),
    X: '',
  };
  const street = [value('street_address_1'), value('street_address_2')].filter(Boolean);

  const lines: string[] = [];
  for (const template of format.split('%n')) {
    const textOf = (token: string): string =>
      token === 'A' ? (street[0] ?? '') : (values[token] ?? '');
    const hasValue = [...template.matchAll(/%([NOADCSZX])/g)].some(
      (match) => textOf(match[1] ?? '') !== '',
    );
    if (!hasValue) continue;
    const rendered = template.replace(/%([NOADCSZX])/g, (_, token: string) => textOf(token));
    lines.push(tidy(rendered));
    if (template.includes('%A')) lines.push(...street.slice(1));
  }

  if (style === 'single_line') return [lines.join(', ')];
  if (style === 'label') return [...lines, countryName].map((line) => line.toUpperCase());
  return lines;
}

/** Removes the separators left next to an empty part: "Springfield, " or "- 62704". */
function tidy(line: string): string {
  return line
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,;])/g, '$1')
    .replace(/([,;])(\s*[,;])+/g, '$1')
    .replace(/^[\s,;\-–]+|[\s,;\-–]+$/g, '')
    .trim();
}
