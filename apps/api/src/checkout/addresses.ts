import { ApiError, checkoutError, type CheckoutAddressInput } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { cleanAddress } from '../customers/address-core.js';
import { DbCustomerReferences } from '../customers/ports.js';
import { normalizePhone, textOrNull } from '../customers/rules.js';
import type { CheckoutAccountAddress, CheckoutCustomers } from './ports.js';
import { makeProblem, type StoredProblem } from './problems.js';
import type { CheckoutSettings } from './settings.js';
import type { CheckoutRow } from './store.js';

// F15 §6.2 addresses: validation of a shipping or billing address (BR-F15-13, F14 §8.2 rules) per
// the channel's `address_validation_mode` and field settings (§5.6), and the address and identity
// problems of §8.6 that the pricing pipeline collects from the stored checkout.

export type CheckoutAddress = schema.CheckoutAddress;

const references = new DbCustomerReferences();

type FieldError = { field: string; reason: string };

function fieldErrorOf(error: ApiError, prefix: string): FieldError {
  const item = error.items[0];
  const reason = item?.details?.['reason'];
  return {
    field: item?.field ?? `${prefix}address`,
    reason: typeof reason === 'string' ? reason : (item?.code ?? 'invalid').toLowerCase(),
  };
}

/** The raw fields, trimmed, for an address kept although it failed validation (lenient). */
function rawAddress(input: CheckoutAddressInput): Omit<CheckoutAddress, 'validation_status'> {
  return {
    first_name: textOrNull(input.first_name),
    last_name: textOrNull(input.last_name),
    company_name: textOrNull(input.company_name),
    street_address_1: textOrNull(input.street_address_1),
    street_address_2: textOrNull(input.street_address_2),
    city: textOrNull(input.city),
    city_area: textOrNull(input.city_area),
    postal_code: textOrNull(input.postal_code),
    country: input.country.trim().toUpperCase(),
    country_area: textOrNull(input.country_area),
    phone: textOrNull(input.phone),
    vat_id: textOrNull(input.vat_id),
    is_partial: false,
  };
}

/**
 * BR-F15-13: validates an address. `strict` rejects it with ADDRESS_INVALID (field-scoped);
 * `lenient` (only when the channel's mode is lenient) keeps it with `validation_status = invalid`,
 * reported as the warning problem ADDRESS_INVALID. `external` falls back to strict until an F24
 * address-validation connector exists (fail-open to strict, §5.6). Hidden fields are dropped.
 */
export async function validateAddress(
  input: CheckoutAddressInput,
  settings: CheckoutSettings,
  options: { requested?: 'strict' | 'lenient' | undefined; field: string },
): Promise<CheckoutAddress> {
  const lenient = settings.address_validation_mode === 'lenient' && options.requested !== 'strict';
  const prefix = `${options.field}.`;
  const visible: CheckoutAddressInput = {
    ...input,
    ...(settings.require_phone === 'hidden' ? { phone: null } : {}),
    ...(settings.company_field === 'hidden' ? { company_name: null } : {}),
    ...(settings.vat_id_field === 'hidden' ? { vat_id: null } : {}),
  };
  let error: FieldError | null = null;
  let clean: CheckoutAddress | null = null;
  try {
    const cleaned = await cleanAddress(visible, references, prefix);
    clean = {
      first_name: cleaned.first_name ?? null,
      last_name: cleaned.last_name ?? null,
      company_name: cleaned.company_name ?? null,
      street_address_1: cleaned.street_address_1,
      street_address_2: cleaned.street_address_2 ?? null,
      city: cleaned.city,
      city_area: cleaned.city_area ?? null,
      postal_code: cleaned.postal_code ?? null,
      country: cleaned.country,
      country_area: cleaned.country_area ?? null,
      phone: cleaned.phone ?? null,
      vat_id: cleaned.vat_id ?? null,
      validation_status: 'valid',
      is_partial: false,
    };
    if (settings.company_field === 'required' && clean.company_name === null) {
      error = { field: `${prefix}company_name`, reason: 'required' };
    } else if (
      settings.vat_id_field === 'required_for_company' &&
      clean.company_name !== null &&
      clean.vat_id === null
    ) {
      error = { field: `${prefix}vat_id`, reason: 'required' };
    }
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    error = fieldErrorOf(caught, prefix);
  }
  if (error === null && clean !== null) return clean;
  const failure = error ?? { field: `${prefix}address`, reason: 'invalid' };
  if (!lenient) {
    throw checkoutError('ADDRESS_INVALID', failure.field, {
      reason: failure.reason,
      field_errors: [failure],
    });
  }
  return { ...rawAddress(visible), validation_status: 'invalid' };
}

/** An address of the customer's book as an address input (`checkout.address_from_account`). */
export function inputOfAccountAddress(address: CheckoutAccountAddress): CheckoutAddressInput {
  return {
    first_name: address.first_name,
    last_name: address.last_name,
    company_name: address.company_name,
    street_address_1: address.street_address_1,
    street_address_2: address.street_address_2,
    city: address.city,
    city_area: address.city_area,
    postal_code: address.postal_code,
    country: address.country,
    country_area: address.country_area,
    phone: address.phone,
    vat_id: address.vat_id,
  };
}

/**
 * F14 §8.1 `normalize_phone` for a phone outside an address (the delivery phone of
 * `checkout.set_delivery`): read in the shipping address country, else the channel's default
 * country, so `061 123 456` in BA is `+38761123456`. A number that does not normalize is kept as
 * given; the carrier only needs it present.
 */
export async function deliveryPhone(
  raw: string | undefined,
  row: { channel_id: string; shipping_address: CheckoutAddress | null },
): Promise<string | undefined> {
  const text = textOrNull(raw);
  if (text === null) return raw;
  let country = row.shipping_address?.country ?? null;
  if (country === null) {
    const [channel] = await db
      .select({ country: schema.channel.default_country })
      .from(schema.channel)
      .where(eq(schema.channel.id, row.channel_id))
      .limit(1);
    country = channel?.country ?? null;
  }
  try {
    return normalizePhone(
      text,
      'phone',
      country === null ? null : await references.phonePrefix(country),
    );
  } catch {
    return text;
  }
}

/** F05 `channel_country`: the countries a channel serves (BR-F15-13). */
export async function channelCountries(channelId: string): Promise<Set<string>> {
  const rows = await db
    .select({ code: schema.channelCountry.country_code })
    .from(schema.channelCountry)
    .where(eq(schema.channelCountry.channel_id, channelId));
  return new Set(rows.map((row) => row.code));
}

/**
 * §8.6 problems of addresses and identity: SHIPPING_ADDRESS_REQUIRED / _INCOMPLETE,
 * COUNTRY_NOT_SERVED, BILLING_ADDRESS_REQUIRED (`require_billing_address = always`; the F16 method
 * flag of `when_payment_requires` joins with F15.9), PHONE_REQUIRED, ADDRESS_INVALID (lenient) and
 * CUSTOMER_DISABLED. Click & collect (no shipping address needed, BR-F15-33) joins with F15.6.
 */
export function addressProblems(customers: CheckoutCustomers) {
  return async (
    row: CheckoutRow,
    settings: CheckoutSettings,
    facts: { requiresShipping: boolean; collect?: boolean },
    now: Date,
  ): Promise<StoredProblem[]> => {
    const problems: StoredProblem[] = [];
    const ship = row.shipping_address;
    const bill = row.billing_address;
    // BR-F15-33: click & collect needs no shipping address.
    if (facts.requiresShipping && !(facts.collect === true && ship === null)) {
      if (ship === null) {
        problems.push(makeProblem('SHIPPING_ADDRESS_REQUIRED', now));
      } else {
        if (ship.is_partial) problems.push(makeProblem('SHIPPING_ADDRESS_INCOMPLETE', now));
        const served = await channelCountries(row.channel_id);
        if (!served.has(ship.country)) {
          problems.push(
            makeProblem('COUNTRY_NOT_SERVED', now, { details: { country: ship.country } }),
          );
        }
        if (settings.require_phone === 'required' && ship.phone === null) {
          problems.push(makeProblem('PHONE_REQUIRED', now));
        }
      }
    } else if (settings.require_phone === 'required' && row.phone === null && !bill?.phone) {
      problems.push(makeProblem('PHONE_REQUIRED', now));
    }
    if (settings.require_billing_address === 'always' && bill === null) {
      problems.push(makeProblem('BILLING_ADDRESS_REQUIRED', now));
    }
    const invalid = [
      ...(ship?.validation_status === 'invalid' ? ['shipping'] : []),
      ...(bill?.validation_status === 'invalid' ? ['billing'] : []),
    ];
    if (invalid.length > 0) {
      problems.push(makeProblem('ADDRESS_INVALID', now, { details: { addresses: invalid } }));
    }
    if (row.customer_id !== null) {
      const customer = await customers.customer(row.customer_id);
      if (customer?.status === 'disabled') problems.push(makeProblem('CUSTOMER_DISABLED', now));
    }
    return problems;
  };
}
