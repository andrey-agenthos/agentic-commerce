import { productError, slugify } from '@commerce/contracts';
import { createHash } from 'node:crypto';
import type { schema } from '@commerce/db';

// F07 §6 and §8: identifiers, units and limits. Pure functions; handlers throw what they return.

export const SLUG_FORMAT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SLUG_LENGTH = 255;
/** A generated slug is cut at a word boundary to this many characters (§8.13). */
const GENERATED_SLUG_LENGTH = 200;
export const SKU_FORMAT = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;

/** §8.13: the slug of a name, `product` when nothing is left. */
export function slugOf(name: string): string {
  let slug = slugify(name);
  if (slug.length > GENERATED_SLUG_LENGTH) {
    slug = slug.slice(0, GENERATED_SLUG_LENGTH);
    const cut = slug.lastIndexOf('-');
    if (cut > 0) slug = slug.slice(0, cut);
  }
  return slug === '' ? 'product' : slug;
}

/** The first `<base>-<n>` (n ≥ 2) that is free, or `base` itself (§8.13 `unique_slug`). */
export async function freeSlug(
  base: string,
  taken: (candidate: string) => Promise<boolean>,
  suffix = '',
): Promise<string> {
  const first = `${base}${suffix}`;
  if (!(await taken(first))) return first;
  for (let n = 2; n < 10_000; n += 1) {
    const candidate = `${base}${suffix}-${String(n)}`;
    if (!(await taken(candidate))) return candidate;
  }
  throw new Error(`No free slug for "${base}"`);
}

export const normalizeText = (text: string): string => text.normalize('NFC').trim();

// ---------------------------------------------------------------------------------------------
// GTIN and ISBN (§8.12)

export const GTIN_FORMATS: Record<number, schema.GtinFormat> = {
  8: 'gtin_8',
  12: 'upc_a',
  13: 'ean_13',
  14: 'gtin_14',
};

/** The check digit of the digits before it (rightmost body digit has weight 3). */
export function gtinCheckDigit(body: string): number {
  let sum = 0;
  const digits = body.split('').reverse();
  for (const [index, digit] of digits.entries()) {
    sum += Number(digit) * (index % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/** A GTIN without spaces and hyphens, its format; throws `INVALID_GTIN`. */
export function normalizeGtin(
  raw: string,
  field: string,
): { gtin: string; format: schema.GtinFormat } {
  const digits = raw.replaceAll(/[\s-]/g, '');
  if (!/^\d+$/.test(digits)) throw productError('INVALID_GTIN', field, { reason: 'not_digits' });
  const format = GTIN_FORMATS[digits.length];
  if (!format)
    throw productError('INVALID_GTIN', field, { reason: 'length', length: digits.length });
  const expected = gtinCheckDigit(digits.slice(0, -1));
  if (expected !== Number(digits.slice(-1))) {
    throw productError('INVALID_GTIN', field, {
      reason: 'check_digit',
      expected_check_digit: expected,
    });
  }
  return { gtin: digits, format };
}

function validIsbn10(isbn: string): boolean {
  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += (10 - i) * Number(isbn[i]);
  sum += isbn[9] === 'X' ? 10 : Number(isbn[9]);
  return sum % 11 === 0;
}

export function isbn10To13(isbn: string): string {
  const body = `978${isbn.slice(0, 9)}`;
  return `${body}${String(gtinCheckDigit(body))}`;
}

/** An ISBN-10 or ISBN-13 without separators; throws `INVALID_ISBN`. */
export function normalizeIsbn(raw: string, field: string): string {
  const isbn = raw.replaceAll(/[\s-]/g, '').toUpperCase();
  const valid10 = /^\d{9}[\dX]$/.test(isbn) && validIsbn10(isbn);
  const valid13 =
    /^\d{13}$/.test(isbn) &&
    (isbn.startsWith('978') || isbn.startsWith('979')) &&
    gtinCheckDigit(isbn.slice(0, 12)) === Number(isbn[12]);
  if (!valid10 && !valid13) throw productError('INVALID_ISBN', field);
  return isbn;
}

/** The ISBN-13 of a stored ISBN. */
export const isbn13Of = (isbn: string): string => (isbn.length === 10 ? isbn10To13(isbn) : isbn);

// ---------------------------------------------------------------------------------------------
// Units (BR-F07-25): stored as grams and millimetres

const GRAMS_PER_UNIT: Record<string, number> = { g: 1, kg: 1000, lb: 453.59237, oz: 28.349523125 };
const MM_PER_UNIT: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

const round = (value: number, scale: number): string => {
  const factor = 10 ** scale;
  return (Math.round((value + Number.EPSILON * Math.abs(value)) * factor) / factor).toFixed(scale);
};

export const toGrams = (value: string, unit: string): string =>
  round(Number(value) * (GRAMS_PER_UNIT[unit] ?? 1), 3);
export const toMillimetres = (value: string, unit: string): string =>
  round(Number(value) * (MM_PER_UNIT[unit] ?? 1), 2);

/** `1200.000` g in kg → `1.2`: trailing zeros are dropped. */
export function fromGrams(grams: string, unit: string): string {
  const value = Number(grams) / (GRAMS_PER_UNIT[unit] ?? 1);
  return Number(value.toFixed(3)).toString();
}

export const MAX_WEIGHT_GRAMS = 10_000_000;

// ---------------------------------------------------------------------------------------------
// Quantity limits (BR-F07-26)

export type QuantityLimits = {
  min: number;
  max: number | null;
  increment: number;
  perCustomer: number | null;
};

/** The reason the limits are inconsistent, or undefined. */
export function quantityLimitProblem(limits: QuantityLimits): string | undefined {
  if (limits.min < 1) return 'min_below_one';
  if (limits.increment < 1) return 'increment_below_one';
  if (limits.max !== null && limits.max < limits.min) return 'max_below_min';
  if (limits.min % limits.increment !== 0) return 'min_not_multiple_of_increment';
  if (limits.max !== null && limits.max % limits.increment !== 0) {
    return 'max_not_multiple_of_increment';
  }
  if (limits.perCustomer !== null && limits.perCustomer < 1) return 'per_customer_below_one';
  return undefined;
}

/** `sha1` of the sorted `attribute=key` pairs (§8.2); null when the type has no selection attribute. */
export function selectionSignature(
  pairs: readonly { attributeId: string; key: string }[],
): string | null {
  if (pairs.length === 0) return null;
  const parts = pairs.map((pair) => `${pair.attributeId}=${pair.key}`).sort();
  return createHash('sha1').update(parts.join('|')).digest('hex');
}
