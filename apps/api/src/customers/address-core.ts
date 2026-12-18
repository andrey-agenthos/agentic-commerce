import { ApiError, MAX_CUSTOMER_ADDRESSES, customerError } from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { invalid } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { CustomerReferences } from './ports.js';
import {
  addressHash,
  normalizePhone,
  normalizeVatId,
  textOrNull,
  type AddressFields,
} from './rules.js';

type AddressRow = schema.CustomerAddressRow;
type Insert = typeof schema.customerAddress.$inferInsert;

export type AddressInput = AddressFields & {
  label?: string | null | undefined;
  phone?: string | null | undefined;
  vat_id?: string | null | undefined;
};

/** Cleans and validates the fields of an address value object (F14 §8.2); field-scoped errors. */
export async function cleanAddress(
  input: AddressInput,
  references: CustomerReferences,
  prefix = '',
): Promise<Omit<Insert, 'environment_id' | 'customer_id' | 'address_hash'>> {
  const field = (name: string) => `${prefix}${name}`;
  const required = (name: 'street_address_1' | 'city', value: string): string => {
    const text = value.trim();
    if (text.length === 0)
      throw customerError('INVALID_ADDRESS', field(name), { reason: 'required' });
    return text;
  };
  const country = input.country.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country) || !(await references.countryExists(country))) {
    throw customerError('INVALID_ADDRESS', field('country'), { reason: 'unknown_country' });
  }
  const postal = textOrNull(input.postal_code);
  if (postal !== null && !/^[A-Za-z0-9][A-Za-z0-9 -]{0,19}$/.test(postal)) {
    throw customerError('INVALID_ADDRESS', field('postal_code'), { reason: 'invalid_postal_code' });
  }
  const phone = textOrNull(input.phone);
  return {
    label: textOrNull(input.label),
    first_name: textOrNull(input.first_name),
    last_name: textOrNull(input.last_name),
    company_name: textOrNull(input.company_name),
    street_address_1: required('street_address_1', input.street_address_1),
    street_address_2: textOrNull(input.street_address_2),
    city: required('city', input.city),
    city_area: textOrNull(input.city_area),
    postal_code: postal,
    country,
    country_area: textOrNull(input.country_area),
    phone:
      phone === null
        ? null
        : normalizePhone(phone, field('phone'), await references.phonePrefix(country)),
    vat_id:
      textOrNull(input.vat_id) === null
        ? null
        : normalizeVatId(textOrNull(input.vat_id) as string, field('vat_id')),
  };
}

export async function countAddresses(environmentId: string, customerId: string): Promise<number> {
  const counted = await db.execute<{ n: string }>(
    sql`select count(*)::text as n from customer_address
        where environment_id = ${environmentId} and customer_id = ${customerId}`,
  );
  return Number(counted.rows[0]?.n ?? 0);
}

/** Adds an address; an equal one (same hash) is returned instead (F14 §9.3 DUPLICATE_ADDRESS). */
export async function insertAddress(
  environmentId: string,
  customerId: string,
  clean: Awaited<ReturnType<typeof cleanAddress>>,
  context: OperationContext,
): Promise<{ row: AddressRow; duplicate: boolean }> {
  const hash = addressHash(clean);
  const [existing] = await db
    .select()
    .from(schema.customerAddress)
    .where(
      and(
        eq(schema.customerAddress.environment_id, environmentId),
        eq(schema.customerAddress.customer_id, customerId),
        eq(schema.customerAddress.address_hash, hash),
      ),
    )
    .limit(1);
  if (existing) return { row: existing, duplicate: true };
  if ((await countAddresses(environmentId, customerId)) >= MAX_CUSTOMER_ADDRESSES) {
    throw customerError('ADDRESS_LIMIT_REACHED', undefined, { limit: MAX_CUSTOMER_ADDRESSES });
  }
  const [row] = await db
    .insert(schema.customerAddress)
    .values({
      ...clean,
      id: newId(),
      environment_id: environmentId,
      customer_id: customerId,
      address_hash: hash,
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    })
    .returning();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  return { row, duplicate: false };
}

export const requireField = (field: string) => invalid(field, 'required');
