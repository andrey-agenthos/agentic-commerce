import { encodePublicId } from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { belongsTo, type DataSubject } from '../customers/privacy/personal-data.js';
import { recordEvent } from './support.js';

/**
 * The order (raw uuid) of a fulfillment (raw uuid), or null when there is none: for modules that
 * only hold a fulfillment id and then read the order through `order.get` (F17.10 labels).
 * Runs inside the caller's environment scope.
 */
export async function orderOfFulfillment(fulfillmentId: string): Promise<string | null> {
  const [row] = await db
    .select({ order_id: schema.orderFulfillment.order_id })
    .from(schema.orderFulfillment)
    .where(eq(schema.orderFulfillment.id, fulfillmentId))
    .limit(1);
  return row?.order_id ?? null;
}

/**
 * SQL relations with the F18 facts the F17 Shipments list pages over (F17 §12.10): the order's number
 * and channel, and the fulfillments sent to the customer. A list sorted and filtered across labels
 * and fulfillments cannot be put together from `order.get` calls. Row level security scopes both.
 */
export const shipmentOrders = sql`(select id, number, channel_id from sales_order)`;
export const shipmentFulfillments = sql`(
  select id, environment_id, order_id, number, status, carrier, tracking_number, tracking_url,
    shipping_method_name, shipped_at, delivered_at, created_at, updated_at
  from order_fulfillment
  where status <> 'cancelled' and delivery_type not in ('collection_point', 'digital', 'none'))`;

/** The order ids, and the order line ids, of a person, for the F14 §8.17 sections of F17 and F07. */
export const ordersOfPerson = (subject: DataSubject) => sql`(
  select id from sales_order where ${belongsTo(subject, sql`customer_id`, sql`customer_email`)})`;
export const orderLinesOfPerson = (subject: DataSubject) => sql`(
  select id from order_line where order_id in ${ordersOfPerson(subject)})`;

/**
 * F18 §5.10 order timeline entries that carrier tracking reports (F17.11 BR-F17-42):
 * `shipment_exception` {fulfillment_id, reason} and `shipment_returned_to_sender`. F18 has no
 * operation that only appends a timeline entry, so F17 records them through this function.
 * Runs inside the caller's environment scope; does nothing for an unknown fulfillment.
 */
export async function recordShipmentEvent(
  context: EventContext,
  fulfillmentId: string,
  type: 'shipment_exception' | 'shipment_returned_to_sender',
  data: Record<string, unknown> = {},
): Promise<void> {
  const [row] = await db
    .select({
      order_id: schema.orderFulfillment.order_id,
      environment_id: schema.orderFulfillment.environment_id,
    })
    .from(schema.orderFulfillment)
    .where(eq(schema.orderFulfillment.id, fulfillmentId))
    .limit(1);
  if (!row) return;
  await recordEvent(context, { id: row.order_id, environment_id: row.environment_id }, type, {
    fulfillment_id: fulfillmentId,
    is_customer_visible: false,
    data: { fulfillment_id: encodePublicId('ful', fulfillmentId), ...data },
  });
}
