import { encodePublicId } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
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
