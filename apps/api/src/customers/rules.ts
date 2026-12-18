import { createHash } from 'node:crypto';
import { domainToASCII } from 'node:url';
import {
  ApiError,
  CUSTOMER_TAG_PATTERN,
  MAX_CUSTOMER_TAGS,
  customerError,
} from '@commerce/contracts';
import { invalid } from '../attributes/support.js';

// F14 §8.1 email and phone normalization, §8.2 address hash, tags (BR-F14-08), VAT id and birth
// date checks. Pure functions; the handlers add the database-backed checks.

const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const HOSTNAME_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** `normalize_email` (F14 §8.1): trims, IDNA-encodes the domain, checks the syntax. */
export function normalizeEmail(raw: string, field = 'email'): string {
  const text = raw.trim();
  if (text.length === 0 || text.length > 254) throw customerError('INVALID_EMAIL', field);
  const at = text.lastIndexOf('@');
  if (at <= 0 || at === text.length - 1) throw customerError('INVALID_EMAIL', field);
  const local = text.slice(0, at);
  const domain = domainToASCII(text.slice(at + 1).toLowerCase());
  if (local.length > 64 || !LOCAL_PART.test(local)) throw customerError('INVALID_EMAIL', field);
  const labels = domain.split('.');
  if (
    domain.length === 0 ||
    labels.length < 2 ||
    !labels.every((label) => HOSTNAME_LABEL.test(label))
  ) {
    throw customerError('INVALID_EMAIL', field);
  }
  return `${local}@${domain}`;
}

/**
 * `normalize_phone(raw, default_country)` (F14 §8.1) without a number library: spaces, dots,
 * dashes and brackets are removed and `00` becomes `+`. A number without `+` is read in the
 * default country: its national trunk `0` is dropped and the country's calling code
 * (`country.phone_prefix`, F05) put in front, so `061 123 456` in BA is `+38761123456`. The result
 * must be E.164 (`+`, 7–15 digits). Country-specific validity (libphonenumber) is not checked; a
 * new dependency needs a `04-tech-stack.md` §9 entry first.
 */
export function normalizePhone(
  raw: string,
  field = 'phone',
  defaultPrefix: string | null = null,
): string {
  let text = raw.replaceAll(/[\s.\-()]/g, '');
  if (text.startsWith('00')) text = `+${text.slice(2)}`;
  else if (!text.startsWith('+') && defaultPrefix !== null && /^\d+$/.test(text)) {
    text = `${defaultPrefix}${text.startsWith('0') ? text.slice(1) : text}`;
  }
  if (!/^\+[1-9]\d{6,14}$/.test(text)) throw customerError('INVALID_PHONE', field);
  return text;
}

/** BR-F14-08: lowercased, trimmed, deduplicated, at most 50, each `[a-z0-9][a-z0-9 _:-]{0,63}`. */
export function normalizeTags(raw: readonly string[], field = 'tags'): string[] {
  const out: string[] = [];
  for (const [index, tag] of raw.entries()) {
    const value = tag.trim().toLowerCase();
    if (!CUSTOMER_TAG_PATTERN.test(value))
      throw invalid(`${field}[${String(index)}]`, 'invalid_tag');
    if (!out.includes(value)) out.push(value);
  }
  if (out.length > MAX_CUSTOMER_TAGS) {
    throw new ApiError({ code: 'TOO_MANY_ITEMS', field, details: { max: MAX_CUSTOMER_TAGS } });
  }
  return out;
}

/** BR-F14-07: uppercase, no spaces; format only (validation status is set by F12/F24). */
export function normalizeVatId(raw: string, field = 'vat_id'): string {
  const value = raw.replaceAll(/[\s.-]/g, '').toUpperCase();
  if (!/^[A-Z0-9]{4,32}$/.test(value)) throw invalid(field, 'invalid_vat_id');
  return value;
}

/** `1900-01-01 <= date <= today - 13 years` (F14 §5.1). */
export function checkBirthDate(raw: string, field = 'birth_date', now = new Date()): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw invalid(field, 'invalid_date');
  const date = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw invalid(field, 'invalid_date');
  }
  const latest = new Date(now);
  latest.setUTCFullYear(latest.getUTCFullYear() - 13);
  if (raw < '1900-01-01' || date > latest) throw invalid(field, 'out_of_range');
  return raw;
}

export type AddressFields = {
  first_name?: string | null | undefined;
  last_name?: string | null | undefined;
  company_name?: string | null | undefined;
  street_address_1: string;
  street_address_2?: string | null | undefined;
  city: string;
  city_area?: string | null | undefined;
  postal_code?: string | null | undefined;
  country: string;
  country_area?: string | null | undefined;
};

const fold = (value: string | null | undefined) =>
  (value ?? '')
    .normalize('NFD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .trim();

/** `address_hash` (F14 §8.2): sha256 over the folded fields; the postal code loses spaces and dashes. */
export function addressHash(address: AddressFields): string {
  const norm = [
    address.first_name,
    address.last_name,
    address.company_name,
    address.street_address_1,
    address.street_address_2,
    address.city,
    address.city_area,
    address.postal_code,
    address.country,
    address.country_area,
  ].map(fold);
  norm[7] = (norm[7] ?? '').replaceAll(/[\s-]/g, '');
  return createHash('sha256').update(norm.join('|')).digest('hex');
}

/** Trims a text field; blank becomes null. */
export function textOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
