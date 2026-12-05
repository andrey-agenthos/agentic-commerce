import type { Country } from '@commerce/contracts';

export type AddressFieldCode = Country['required_fields'][number];

const TOKEN_FIELDS: Record<string, readonly AddressFieldCode[]> = {
  N: ['first_name', 'last_name'],
  O: ['company_name'],
  A: ['street_address_1', 'street_address_2'],
  D: ['city_area'],
  C: ['city'],
  S: ['country_area'],
  Z: ['postal_code'],
};

/**
 * The fields to show, in the order the country's `address_format` names them (F05 §9.4): the name,
 * company, street, district, city, subdivision and postal code that appear, then phone, and the
 * VAT ID for business addresses. A required field absent from the format is appended, so the
 * form can always satisfy the rules.
 */
export function addressFieldOrder(
  country: Pick<Country, 'address_format' | 'required_fields' | 'requires_subdivision'>,
  options: { b2b?: boolean } = {},
): AddressFieldCode[] {
  const order: AddressFieldCode[] = [];
  const add = (field: AddressFieldCode) => {
    if (!order.includes(field)) order.push(field);
  };
  for (const match of country.address_format.matchAll(/%([NOADCSZ])/g)) {
    for (const field of TOKEN_FIELDS[match[1] ?? ''] ?? []) add(field);
  }
  for (const field of country.required_fields)
    if (field !== 'phone' && field !== 'vat_id') add(field);
  if (country.requires_subdivision) add('country_area');
  add('phone');
  if (options.b2b === true) add('vat_id');
  return order;
}

/** The last field of the form, where `address.validate` runs on blur. */
export function lastAddressField(order: readonly AddressFieldCode[]): AddressFieldCode {
  return order[order.length - 1] ?? 'phone';
}

/** True when `value` matches the country's postal rule, or the country has none. */
export function postalCodeMatches(regex: string | null, value: string): boolean {
  if (regex === null || value === '') return true;
  try {
    return new RegExp(regex).test(value);
  } catch {
    // An unusable rule never blocks the user; the server validates anyway.
    return true;
  }
}
