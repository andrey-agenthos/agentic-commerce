import { db, eq, schema } from '@commerce/db';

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
