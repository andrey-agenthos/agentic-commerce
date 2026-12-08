import {
  decodePublicId,
  encodePublicId,
  type Customer,
  type CustomerAddress,
  type StorefrontCustomer,
} from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';

// F14 §9.1 representations of customers, addresses, notes and timeline entries.

export const cus = (id: string) => encodePublicId('cus', id);
export const adr = (id: string) => encodePublicId('adr', id);
export const cnt = (id: string) => encodePublicId('cnt', id);
export const iso = (date: Date | string | null): string | null =>
  date === null ? null : new Date(date).toISOString();

export function presentAddress(
  row: schema.CustomerAddressRow,
  defaults: { billing: string | null; shipping: string | null },
): CustomerAddress {
  return {
    id: adr(row.id),
    customer_id: cus(row.customer_id),
    label: row.label,
    first_name: row.first_name,
    last_name: row.last_name,
    company_name: row.company_name,
    street_address_1: row.street_address_1,
    street_address_2: row.street_address_2,
    city: row.city,
    city_area: row.city_area,
    postal_code: row.postal_code,
    country: row.country,
    country_area: row.country_area,
    phone: row.phone,
    vat_id: row.vat_id,
    validation_status: row.validation_status as CustomerAddress['validation_status'],
    is_default_billing: defaults.billing === row.id,
    is_default_shipping: defaults.shipping === row.id,
    last_used_at: iso(row.last_used_at),
    metadata: row.metadata,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

function spendByCurrency(stats: Record<string, unknown>): Record<string, unknown>[] {
  return Object.entries(stats).map(([currency, value]) => ({
    currency,
    ...(value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}),
  }));
}

type GroupRef = { id: string; name: string; slug: string };

/** The current groups of customers (F14.7 `groups`): memberships that have not expired. */
async function groupsOfCustomers(customerIds: readonly string[]): Promise<Map<string, GroupRef[]>> {
  const out = new Map<string, GroupRef[]>();
  if (customerIds.length === 0) return out;
  const found = await db.execute<{
    customer_id: string;
    id: string;
    name: string;
    slug: string;
  }>(sql`
    select m.customer_id, g.id, g.name, g.slug
      from customer_group_member m join customer_group g on g.id = m.customer_group_id
     where m.customer_id in (${sql.join(
       customerIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
       and (m.valid_until is null or m.valid_until > now())
     order by g.name`);
  for (const row of found.rows) {
    const list = out.get(row.customer_id) ?? [];
    list.push({ id: encodePublicId('cgr', row.id), name: row.name, slug: row.slug });
    out.set(row.customer_id, list);
  }
  return out;
}

export async function presentCustomers(rows: readonly schema.CustomerRow[]): Promise<Customer[]> {
  if (rows.length === 0) return [];
  const addressIds = [
    ...new Set(
      rows.flatMap((row) =>
        [row.default_billing_address_id, row.default_shipping_address_id].filter(
          (id): id is string => id !== null,
        ),
      ),
    ),
  ];
  const addresses =
    addressIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.customerAddress)
          .where(inArray(schema.customerAddress.id, addressIds));
  const byId = new Map(addresses.map((address) => [address.id, address]));
  const groups = await groupsOfCustomers(rows.map((row) => row.id));
  return rows.map((row) => {
    const defaults = {
      billing: row.default_billing_address_id,
      shipping: row.default_shipping_address_id,
    };
    const billing = row.default_billing_address_id
      ? byId.get(row.default_billing_address_id)
      : undefined;
    const shipping = row.default_shipping_address_id
      ? byId.get(row.default_shipping_address_id)
      : undefined;
    return {
      id: cus(row.id),
      email: row.email,
      is_email_confirmed: row.is_email_confirmed,
      first_name: row.first_name,
      last_name: row.last_name,
      phone: row.phone,
      is_phone_confirmed: row.is_phone_confirmed,
      locale: row.locale,
      birth_date: row.birth_date,
      gender: row.gender as Customer['gender'],
      status: row.status,
      disabled_reason: row.disabled_reason,
      is_guest_profile: row.is_guest_profile,
      source: row.source,
      signup_channel_id: row.signup_channel_id
        ? encodePublicId('chn', row.signup_channel_id)
        : null,
      customer_type_id: row.customer_type_id ? encodePublicId('cty', row.customer_type_id) : null,
      default_billing_address: billing ? presentAddress(billing, defaults) : null,
      default_shipping_address: shipping ? presentAddress(shipping, defaults) : null,
      company_name: row.company_name,
      vat_id: row.vat_id,
      vat_id_status: row.vat_id_status as Customer['vat_id_status'],
      note: row.note,
      tags: row.tags,
      groups: groups.get(row.id) ?? [],
      external_reference: row.external_reference,
      last_login_at: iso(row.last_login_at),
      stats: {
        orders_count: row.orders_count,
        ltv: { amount: row.ltv_amount, currency: row.ltv_currency },
        aov: { amount: row.aov_amount, currency: row.ltv_currency },
        spend_by_currency: spendByCurrency(row.spend_stats),
        first_order_at: iso(row.first_order_at),
        last_order_at: iso(row.last_order_at),
        returns_count: row.returns_count,
        refunded: { amount: row.refunded_amount, currency: row.ltv_currency },
        rfm: {
          recency: row.rfm_recency,
          frequency: row.rfm_frequency,
          monetary: row.rfm_monetary,
          segment: row.rfm_segment,
        },
        refreshed_at: iso(row.stats_refreshed_at),
      },
      merged_into: row.merged_into_customer_id ? cus(row.merged_into_customer_id) : null,
      deleted_at: iso(row.deleted_at),
      erasure_scheduled_for: iso(row.erasure_scheduled_for),
      metadata: row.metadata,
      private_metadata: row.private_metadata,
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  });
}

/** The payload of `customer.*` events: the admin shape without stats and private metadata. */
export async function customerSnapshot(row: schema.CustomerRow) {
  const [presented] = await presentCustomers([row]);
  if (!presented) throw new Error('customer snapshot');
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- stats, groups and private metadata stay out of events
  const { private_metadata: _private, stats: _stats, groups: _groups, ...rest } = presented;
  return rest;
}

/** F14 §9.1 storefront representation: no staff notes, tags, stats or private metadata. */
export async function presentStorefrontCustomer(
  row: schema.CustomerRow,
): Promise<StorefrontCustomer> {
  const [full] = await presentCustomers([row]);
  if (!full) throw new Error('storefront customer');
  return {
    id: full.id,
    email: full.email,
    is_email_confirmed: full.is_email_confirmed,
    first_name: full.first_name,
    last_name: full.last_name,
    phone: full.phone,
    is_phone_confirmed: full.is_phone_confirmed,
    locale: full.locale,
    birth_date: full.birth_date,
    gender: full.gender,
    is_guest_profile: full.is_guest_profile,
    company_name: full.company_name,
    vat_id: full.vat_id,
    default_billing_address: full.default_billing_address,
    default_shipping_address: full.default_shipping_address,
    orders_count: row.orders_count,
    last_login_at: full.last_login_at,
    metadata: full.metadata,
    created_at: full.created_at,
    updated_at: full.updated_at,
  };
}

export function presentNote(row: schema.CustomerNoteRow) {
  return {
    id: cnt(row.id),
    customer_id: cus(row.customer_id),
    body: row.body,
    is_pinned: row.is_pinned,
    order_id: row.order_id ? encodePublicId('ord', row.order_id) : null,
    author: { type: row.created_by_type, id: row.created_by_id },
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

export const decodeOrderId = (ref: string): string | undefined => decodePublicId('ord', ref);
