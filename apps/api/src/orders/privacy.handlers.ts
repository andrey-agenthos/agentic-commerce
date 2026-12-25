import { createHash } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  orderAnonymized,
  orderUpdated,
  type orderAnonymize,
  type orderReassignCustomer,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import { DbCheckoutCustomers } from '../customers/checkout-customers.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { OrderDependencies } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import {
  actorColumns,
  cusId,
  emitOrder,
  findOrder,
  ordId,
  recordEvent,
  type OrderRow,
} from './support.js';

// F18 §8.19 (slice F18.17): moving orders to a customer (guest claim, customer merge) and
// removing the personal data of an order (F14 erasure, retention).

/** The address parts an anonymized order keeps (§8.19); every other field becomes '—'. */
// `vat_id` stays for the legal record of a business order (§8.19).
const KEPT_ADDRESS_FIELDS = new Set(['country', 'country_area', 'city', 'vat_id']);
const REDACTED = '—';

/** §8.19: country, region and city stay, the postal code keeps two characters. */
export function anonymizeAddress(address: unknown): schema.OrderAddress | null {
  if (address === null || typeof address !== 'object') return null;
  return Object.fromEntries(
    Object.entries(address as Record<string, unknown>).map(([key, value]) => {
      if (value === null || value === undefined || value === '') return [key, value];
      if (KEPT_ADDRESS_FIELDS.has(key)) return [key, value];
      if (key === 'postal_code') {
        return [key, typeof value === 'string' ? value.slice(0, 2) : REDACTED];
      }
      return [key, REDACTED];
    }),
  ) as schema.OrderAddress;
}

export const anonymizedEmail = (email: string | null, orderId: string) =>
  `anon-${createHash('sha256')
    .update(email ?? orderId)
    .digest('hex')
    .slice(0, 8)}@anonymized.invalid`;

/** Removes the personal data of one order; an anonymized order is returned unchanged. */
export async function anonymizeOrder(
  deps: Pick<OrderDependencies, 'audit' | 'now'>,
  context: OperationContext,
  order: OrderRow,
): Promise<OrderRow> {
  if (order.anonymized_at) return order;
  const now = deps.now();
  const [row] = await db
    .update(schema.salesOrder)
    .set({
      customer_email: anonymizedEmail(order.customer_email, order.id),
      customer_phone: null,
      // Free text of the shopper; the gift message names its recipient.
      customer_note: null,
      gift_message: null,
      client_ip: null,
      client_user_agent: null,
      billing_address: anonymizeAddress(order.billing_address),
      shipping_address: anonymizeAddress(order.shipping_address),
      anonymized_at: now,
      version: sql`${schema.salesOrder.version} + 1`,
      updated_at: now,
      ...actorColumns(context),
    })
    .where(eq(schema.salesOrder.id, order.id))
    .returning();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  // Notes may hold personal data the order cannot parse: their text is redacted.
  await db
    .update(schema.orderEvent)
    .set({ message: '[redacted]' })
    .where(and(eq(schema.orderEvent.order_id, order.id), eq(schema.orderEvent.type, 'note_added')));
  // §8.19 records the anonymization as a metadata change of `anonymized_at`.
  await recordEvent(context, row, 'metadata_updated', {
    data: { keys: ['anonymized_at'] },
    occurred_at: now,
  });
  await writeAudit(deps.audit, context, {
    operation: 'order.anonymize',
    action: 'update',
    resource: { type: 'order', id: order.id, display: order.number ?? order.id },
    before: { anonymized_at: null },
    after: { anonymized_at: now.toISOString() },
  });
  await emitOrder(
    context,
    orderAnonymized.type,
    order.id,
    { id: ordId(order.id) },
    {
      channelId: order.channel_id,
      isTest: order.is_test,
    },
  );
  return row;
}

export function privacyHandlers(deps: OrderDependencies) {
  return {
    reassignCustomer: (async (input, context) => {
      const environment = environmentOf(context);
      const customerId = decodePublicId('cus', input.customer_id);
      const customer = customerId ? await new DbCheckoutCustomers().customer(customerId) : null;
      if (!customer) throw new ApiError({ code: 'NOT_FOUND', field: 'customer_id' });
      const results: { id: string; ok: boolean; error_code: string | null }[] = [];
      for (const reference of input.order_ids) {
        let order: OrderRow;
        try {
          order = await findOrder(deps, context, environment.id, reference, { lock: true });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          results.push({
            id: reference,
            ok: false,
            error_code: error.items[0]?.code ?? 'INTERNAL',
          });
          continue;
        }
        const id = ordId(order.id);
        if (order.customer_id === customer.id) {
          results.push({ id, ok: true, error_code: null });
          continue;
        }
        const [row] = await db
          .update(schema.salesOrder)
          .set({
            customer_id: customer.id,
            version: sql`${schema.salesOrder.version} + 1`,
            updated_at: deps.now(),
            ...actorColumns(context),
          })
          .where(eq(schema.salesOrder.id, order.id))
          .returning();
        if (!row) throw new ApiError({ code: 'INTERNAL' });
        const before = order.customer_id ? cusId(order.customer_id) : null;
        const after = cusId(customer.id);
        await recordEvent(context, row, 'customer_changed', { data: { from: before, to: after } });
        await writeAudit(deps.audit, context, {
          operation: 'order.reassign_customer',
          action: 'update',
          resource: { type: 'order', id: order.id, display: order.number ?? order.id },
          before: { customer_id: order.customer_id },
          after: { customer_id: customer.id },
        });
        const snapshot = eventData(await presentOrder(await loadView(row), new Set()));
        await emitOrder(context, orderUpdated.type, order.id, snapshot, {
          channelId: row.channel_id,
          isTest: row.is_test,
          changes: { customer_id: [before, after] },
        });
        results.push({ id, ok: true, error_code: null });
      }
      return { results };
    }) satisfies OperationHandler<typeof orderReassignCustomer>,

    anonymize: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.id, { lock: true });
      const row = await anonymizeOrder(deps, context, order);
      return presentOrder(await loadView(row), context.principal.permissions);
    }) satisfies OperationHandler<typeof orderAnonymize>,
  };
}
