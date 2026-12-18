import { db, eq, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { autoIssueInvoice } from './invoices.js';
import type { OrderDependencies } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { emitOrder, recordEvent, type OrderRow } from './support.js';

// F18 §8.4 status recomputation (slice F18.5). `status` is never set by hand (BR-F18-11): every
// change to quantities, confirmation or fulfillments ends in `recomputeStatus`, which derives the
// status and `shipment_status` from the lines and fulfillments. Only the explicit operations
// (cancel, expire) leave the computed statuses; draft, cancelled and expired orders stay as they are.

type LineRow = schema.OrderLineRow;

/** Lines that count for status: bundle parents mirror their children (§8.4 `L`). */
export function countedLines(lines: readonly LineRow[]): LineRow[] {
  const parents = new Set(lines.flatMap((line) => line.bundle_parent_line_id ?? []));
  return lines.filter((line) => !parents.has(line.id));
}

/** Units of shippable lines in shipped / delivered fulfillments (§8.4 shipment status). */
export type ShipmentUnits = { shipped: number; delivered: number };

/**
 * Σ fulfillment-line units of non-cancelled fulfillments with a shipping, pickup point, local
 * delivery or collection point delivery type, by fulfillment status (F18.6).
 */
export async function shipmentUnits(orderId: string): Promise<ShipmentUnits> {
  const found = await db.execute<{ shipped: number; delivered: number }>(sql`
    select
      coalesce(sum(fl.quantity) filter (where f.status in ('shipped', 'ready_for_pickup', 'delivered')), 0)::int as shipped,
      coalesce(sum(fl.quantity) filter (where f.status = 'delivered'), 0)::int as delivered
    from order_fulfillment f
    join order_fulfillment_line fl on fl.fulfillment_id = f.id
    join order_line l on l.id = fl.order_line_id
    where f.order_id = ${orderId}
      and f.status <> 'cancelled'
      and f.delivery_type in ('shipping', 'pickup_point', 'local_delivery', 'collection_point')
      and l.is_shipping_required`);
  const row = found.rows[0];
  return { shipped: row?.shipped ?? 0, delivered: row?.delivered ?? 0 };
}

export type ComputedStatus = {
  status: schema.OrderStatus;
  shipmentStatus: schema.ShipmentStatus;
};

/** §8.4 on the lines and shipment units (pure). */
export function computeStatus(
  order: Pick<OrderRow, 'status' | 'confirmed_at' | 'requires_shipping'>,
  lines: readonly LineRow[],
  shipment: ShipmentUnits,
): ComputedStatus {
  const counted = countedLines(lines);
  const open = (line: LineRow) => line.quantity - line.quantity_cancelled;
  const q = counted.reduce((sum, line) => sum + open(line), 0);
  const f = counted.reduce((sum, line) => sum + line.quantity_fulfilled, 0);
  const r = counted.reduce((sum, line) => sum + line.quantity_returned, 0);
  let status: schema.OrderStatus;
  if (q === 0) status = 'cancelled';
  else if (order.confirmed_at === null) status = 'unconfirmed';
  else if (r > 0) status = r === f && f === q ? 'returned' : 'partially_returned';
  else if (f === 0) status = 'unfulfilled';
  else if (f < q) status = 'partially_fulfilled';
  else status = 'fulfilled';

  let shipmentStatus: schema.ShipmentStatus;
  if (!order.requires_shipping) shipmentStatus = 'not_applicable';
  else {
    const shippable = counted
      .filter((line) => line.is_shipping_required)
      .reduce((sum, line) => sum + open(line), 0);
    if (shippable > 0 && shipment.delivered >= shippable) shipmentStatus = 'delivered';
    else if (shipment.delivered > 0) shipmentStatus = 'partially_delivered';
    else if (shippable > 0 && shipment.shipped >= shippable) shipmentStatus = 'shipped';
    else if (shipment.shipped > 0) shipmentStatus = 'partially_shipped';
    else shipmentStatus = 'none';
  }
  return { status, shipmentStatus };
}

const FIXED = new Set<schema.OrderStatus>(['draft', 'cancelled', 'expired']);

/**
 * §8.4 `recompute_status` on the locked order: writes the derived status and shipment status,
 * the `status_changed` timeline entry, and emits `order.updated` (changes.status /
 * shipment_status), `order.fulfilled` when it became fulfilled and `order.cancelled` when no unit
 * is left (`edit_removed_all`). Returns the current row (unchanged when nothing changed).
 */
export async function recomputeStatus(
  deps: Pick<OrderDependencies, 'now'>,
  context: EventContext,
  order: OrderRow,
): Promise<OrderRow> {
  if (FIXED.has(order.status)) return order;
  const lines = await db
    .select()
    .from(schema.orderLine)
    .where(eq(schema.orderLine.order_id, order.id));
  const next = computeStatus(order, lines, await shipmentUnits(order.id));
  const now = deps.now();
  const set: Partial<typeof schema.salesOrder.$inferInsert> = {};
  const changes: Record<string, [unknown, unknown]> = {};
  if (next.status !== order.status) {
    set.status = next.status;
    changes.status = [order.status, next.status];
  }
  if (next.shipmentStatus !== order.shipment_status) {
    set.shipment_status = next.shipmentStatus;
    changes.shipment_status = [order.shipment_status, next.shipmentStatus];
  }
  const removedAll = next.status === 'cancelled';
  if (removedAll) {
    set.cancelled_at = order.cancelled_at ?? now;
    set.cancel_reason = 'edit_removed_all';
  }
  if (next.status === 'fulfilled' && order.fulfilled_at === null) set.fulfilled_at = now;
  if (next.shipmentStatus === 'delivered' && order.delivered_at === null) set.delivered_at = now;
  if (Object.keys(changes).length === 0) return order;

  const [row] = await db
    .update(schema.salesOrder)
    .set({ ...set, version: sql`${schema.salesOrder.version} + 1`, updated_at: now })
    .where(eq(schema.salesOrder.id, order.id))
    .returning();
  const updated = row as OrderRow;
  if (changes.status) {
    await recordEvent(context, updated, 'status_changed', {
      data: { from: order.status, to: updated.status },
      is_customer_visible: true,
    });
    if (removedAll) {
      await recordEvent(context, updated, 'cancelled', { data: { reason: 'edit_removed_all' } });
    }
  }
  const view = eventData(await presentOrder(await loadView(updated), new Set()));
  const options = { channelId: updated.channel_id, isTest: updated.is_test };
  await emitOrder(context, 'order.updated', updated.id, view, { ...options, changes });
  if (changes.status && updated.status === 'fulfilled') {
    await emitOrder(context, 'order.fulfilled', updated.id, view, options);
    // §5.14 `auto_issue_invoice_on = order_fulfilled` (F18.13).
    await autoIssueInvoice(deps, updated, 'order_fulfilled', context);
  }
  if (changes.status && removedAll) {
    await emitOrder(context, 'order.cancelled', updated.id, view, options);
  }
  return updated;
}
