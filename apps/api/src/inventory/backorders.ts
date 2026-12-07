import { encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';

// F10 §8.5.4 and §8.5.5 (slice F10.7): what a change of on hand means for the allocations of a
// row. Both run after the stock row is locked and updated (lock order: stock → stock_allocation).

type Row = Pick<
  schema.StockRow,
  | 'id'
  | 'variant_id'
  | 'warehouse_id'
  | 'quantity_on_hand'
  | 'quantity_allocated'
  | 'quantity_reserved'
  | 'safety_stock'
>;

/** `stock.oversold` / `stock.backorder_covered` payload of one allocation. */
function payload(allocation: schema.StockAllocationRow, quantity: number) {
  return {
    order_id: encodePublicId('ord', allocation.order_id),
    order_line_id: encodePublicId('orl', allocation.order_line_id),
    variant_id: encodePublicId('var', allocation.variant_id),
    warehouse_id: allocation.warehouse_id ? encodePublicId('wh', allocation.warehouse_id) : '',
    quantity,
  };
}

async function backorderedAllocations(stockId: string, order: 'asc' | 'desc') {
  return db
    .select()
    .from(schema.stockAllocation)
    .where(
      sql`${schema.stockAllocation.stock_id} = ${stockId} and ${schema.stockAllocation.quantity} > 0`,
    )
    .orderBy(
      order === 'asc'
        ? sql`${schema.stockAllocation.created_at} asc, ${schema.stockAllocation.id} asc`
        : sql`${schema.stockAllocation.created_at} desc, ${schema.stockAllocation.id} desc`,
    )
    .for('update');
}

/**
 * §8.5.4 BR-F10-46: units that arrived on a row cover its backordered allocations first come, first
 * served. `free = on_hand − safety − (allocated − Σ backordered) − reserved`.
 */
export async function coverBackorders(context: EventContext, row: Row): Promise<number> {
  const allocations = await backorderedAllocations(row.id, 'asc');
  const owed = allocations.reduce((sum, a) => sum + a.quantity_backordered, 0);
  if (owed === 0) return 0;
  let free = Math.max(
    0,
    row.quantity_on_hand -
      row.safety_stock -
      (row.quantity_allocated - owed) -
      row.quantity_reserved,
  );
  let covered = 0;
  for (const allocation of allocations) {
    if (free === 0) break;
    const take = Math.min(allocation.quantity_backordered, free);
    if (take === 0) continue;
    await db
      .update(schema.stockAllocation)
      .set({ quantity_backordered: allocation.quantity_backordered - take, updated_at: new Date() })
      .where(sql`${schema.stockAllocation.id} = ${allocation.id}`);
    await emit(context, 'stock.backorder_covered', row.id, payload(allocation, take));
    free -= take;
    covered += take;
  }
  return covered;
}

/**
 * §8.5.5: on hand fell below what is allocated without a backorder flag. The newest allocations of
 * the row take the deficit as `quantity_backordered` (LIFO) and each affected line is reported with
 * `stock.oversold`. Units are missing when `on_hand < allocated − Σ backordered`; safety stock is
 * not counted here, since staff may allocate into it (BR-F10-20).
 */
export async function flagOverAllocation(context: EventContext, row: Row): Promise<number> {
  const allocations = await backorderedAllocations(row.id, 'desc');
  const owed = allocations.reduce((sum, a) => sum + a.quantity_backordered, 0);
  let deficit = row.quantity_allocated - owed - Math.max(0, row.quantity_on_hand);
  if (deficit <= 0) return 0;
  let flagged = 0;
  for (const allocation of allocations) {
    if (deficit === 0) break;
    const take = Math.min(deficit, allocation.quantity - allocation.quantity_backordered);
    if (take === 0) continue;
    await db
      .update(schema.stockAllocation)
      .set({ quantity_backordered: allocation.quantity_backordered + take, updated_at: new Date() })
      .where(sql`${schema.stockAllocation.id} = ${allocation.id}`);
    await emit(context, 'stock.oversold', row.id, payload(allocation, take));
    deficit -= take;
    flagged += take;
  }
  return flagged;
}
