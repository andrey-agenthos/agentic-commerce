import type { ApiError } from './api';

// F30 §9 (ADDRESS_INVALID, PHONE_REQUIRED): the address form shows each error next to its field.
// F15 answers ADDRESS_INVALID with `field` (`address.<name>`) and `details.field_errors`
// (`{ field, reason }`, F14 §8.2 reasons).

export const ADDRESS_FIELDS = [
  'first_name',
  'last_name',
  'street_address_1',
  'postal_code',
  'city',
  'country',
  'phone',
] as const;
export type AddressField = (typeof ADDRESS_FIELDS)[number];

/** What is wrong with a field; the form turns it into a message. */
export type FieldProblem =
  'required' | 'invalid_phone' | 'invalid_postal_code' | 'unknown_country' | 'invalid';

function fieldOf(path: string | undefined): AddressField | null {
  const name = path?.replace(/^(shipping_|billing_)?address\./, '');
  return (ADDRESS_FIELDS as readonly string[]).includes(name ?? '') ? (name as AddressField) : null;
}

function problemOf(reason: string): FieldProblem {
  if (reason === 'required') return 'required';
  if (reason === 'invalid_phone' || reason === 'INVALID_PHONE') return 'invalid_phone';
  if (reason === 'invalid_postal_code') return 'invalid_postal_code';
  if (reason === 'unknown_country' || reason === 'COUNTRY_NOT_SERVED') return 'unknown_country';
  return 'invalid';
}

/** The field errors of a failed address step, by field; errors of no known field are left out. */
export function addressFieldErrors(
  errors: readonly ApiError[],
): Partial<Record<AddressField, FieldProblem>> {
  const out: Partial<Record<AddressField, FieldProblem>> = {};
  for (const error of errors) {
    const items = (
      error.details as { field_errors?: { field?: string; reason?: string }[] } | undefined
    )?.field_errors;
    if (Array.isArray(items) && items.length > 0) {
      for (const item of items) {
        const field = fieldOf(item.field);
        if (field !== null && out[field] === undefined) out[field] = problemOf(item.reason ?? '');
      }
      continue;
    }
    const field = fieldOf(error.field);
    if (field !== null && out[field] === undefined) {
      const reason = (error.details as { reason?: string } | undefined)?.reason;
      out[field] = problemOf(reason ?? error.code);
    }
  }
  return out;
}
