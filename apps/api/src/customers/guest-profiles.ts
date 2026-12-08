import { decodePublicId } from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { loadAccountSettings } from './account-settings.js';
import { cleanAddress, insertAddress, type AddressInput } from './address-core.js';
import { refreshMemberships } from './groups.js';
import { recordTimeline } from './lookup.js';
import type { CustomerDependencies } from './ports.js';
import { customerSnapshot } from './present.js';
import { normalizeEmail, normalizePhone, textOrNull } from './rules.js';
import { liveCustomerByEmail } from './shopper-accounts.js';

// F14 §8.9 / 03 §2.3 `customer.resolve_for_order` (slice F14.6): the in-process contract F15
// checkout completion and F18 draft orders call to attach an order to a customer.

/** BR-F14-03: a guest profile keeps its last 5 distinct addresses. */
export const GUEST_ADDRESS_LIMIT = 5;

export type ResolveForOrderInput = {
  email: string;
  /** `cus_…` or a raw uuid of a signed-in shopper; wins over the email. */
  customerId?: string | null;
  /** Raw uuid of the channel the order is placed in. */
  channelId: string | null;
  billing?: AddressInput | null;
  shipping?: AddressInput | null;
};

/**
 * Returns the customer an order belongs to: the given customer, else the live customer with that
 * email (registered or guest), else a new guest profile when `create_guest_profiles` is on; null
 * when the store keeps no guest profiles. Runs in the caller's environment transaction.
 */
export async function resolveForOrder(
  deps: CustomerDependencies,
  context: OperationContext,
  input: ResolveForOrderInput,
): Promise<string | null> {
  const environment = environmentOf(context);
  if (input.customerId) {
    const id = decodePublicId('cus', input.customerId) ?? input.customerId;
    const [row] = await db
      .select({ id: schema.customer.id })
      .from(schema.customer)
      .where(
        and(eq(schema.customer.id, id), sql`${schema.customer.status} IN ('active','disabled')`),
      )
      .limit(1);
    if (!row) throw notFound('customer_id');
    return row.id;
  }
  const email = normalizeEmail(input.email);
  const existing = await liveCustomerByEmail(email, false);
  if (existing) return existing.id;
  const settings = await loadAccountSettings(environment.id);
  if (!settings.create_guest_profiles) return null;

  const billingPhone = textOrNull(input.billing?.phone ?? null);
  let phone: string | null = null;
  if (billingPhone !== null) {
    try {
      phone = normalizePhone(billingPhone);
    } catch {
      phone = null;
    }
  }
  const id = newId();
  const [inserted] = await db
    .insert(schema.customer)
    .values({
      id,
      environment_id: environment.id,
      email,
      is_guest_profile: true,
      source: 'checkout_guest',
      signup_channel_id: input.channelId,
      first_name: textOrNull(input.billing?.first_name ?? null),
      last_name: textOrNull(input.billing?.last_name ?? null),
      phone,
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    })
    .onConflictDoNothing()
    .returning();
  if (!inserted) {
    // A concurrent order created the profile first.
    const winner = await liveCustomerByEmail(email, false);
    if (!winner) throw notFound('email');
    return winner.id;
  }
  await addOrderAddresses(deps, context, id, input);
  const [created] = await db.select().from(schema.customer).where(eq(schema.customer.id, id));
  if (!created) throw notFound('email');
  await recordTimeline(environment.id, id, 'guest_profile_created', context, {
    data: { source: 'checkout_guest' },
  });
  await writeAudit(deps.audit, context, {
    operation: 'customer.resolve_for_order',
    action: 'create',
    resource: { type: 'customer', id, display: email },
    after: created,
  });
  await emit(context, 'customer.created', id, await customerSnapshot(created));
  await refreshMemberships(context, [id], deps.now());
  return id;
}

/**
 * Adds the billing and shipping addresses of an order to a guest profile's book (deduplicated by
 * hash) and keeps only the 5 most recently used, making them the defaults.
 */
async function addOrderAddresses(
  deps: CustomerDependencies,
  context: OperationContext,
  customerId: string,
  input: ResolveForOrderInput,
): Promise<void> {
  const environment = environmentOf(context);
  const defaults: { billing?: string; shipping?: string } = {};
  for (const [kind, address] of [
    ['billing', input.billing],
    ['shipping', input.shipping],
  ] as const) {
    if (!address) continue;
    let clean;
    try {
      clean = await cleanAddress(address, deps.references);
    } catch {
      // An order address F15 accepted but our book rejects is left out, not the order.
      continue;
    }
    const { row } = await insertAddress(environment.id, customerId, clean, context);
    await db
      .update(schema.customerAddress)
      .set({ last_used_at: deps.now() })
      .where(eq(schema.customerAddress.id, row.id));
    defaults[kind] = row.id;
  }
  if (defaults.billing ?? defaults.shipping) {
    await db
      .update(schema.customer)
      .set({
        ...(defaults.billing ? { default_billing_address_id: defaults.billing } : {}),
        ...(defaults.shipping ? { default_shipping_address_id: defaults.shipping } : {}),
      })
      .where(eq(schema.customer.id, customerId));
  }
  await db.execute(sql`
    delete from customer_address where id in (
      select id from customer_address
       where environment_id = ${environment.id} and customer_id = ${customerId}
       order by last_used_at desc nulls last, created_at desc
       offset ${GUEST_ADDRESS_LIMIT})`);
}
