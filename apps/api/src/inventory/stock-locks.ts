import { ApiError, decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import {
  backorderHeadroomOf,
  sellableOfRow,
  type ChannelRules,
  type RowFacts,
} from './availability-rules.js';

// F10 §8.4 concurrency rules shared by reservations (F10.6) and allocations (F10.7). Every path that
// raises `quantity_reserved` or `quantity_allocated` locks the stock rows it may touch `FOR UPDATE`
// in ascending id order, after the reservation rows it owns and before any allocation row, so two
// transactions never wait on each other in a cycle (§8.4 "deadlock-free"):
//
//   stock_reservation (own rows) → stock (ascending id) → stock_allocation
//
// The sweeper claims expired reservations with SKIP LOCKED and then locks stock in the same order.

export const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** Locks stock rows in ascending id order; returns them by id. */
export async function lockStock(ids: Iterable<string>): Promise<Map<string, schema.StockRow>> {
  const sorted = [...new Set(ids)].sort();
  if (sorted.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.stock)
    .where(sql`${schema.stock.id} in (${idList(sorted)})`)
    .orderBy(schema.stock.id)
    .for('update');
  return new Map(rows.map((row) => [row.id, row]));
}

/** The stock row of (variant, warehouse), created empty when missing. Not locked. */
export async function ensureStockRow(
  environmentId: string,
  variantId: string,
  warehouseId: string,
  actor: { type: schema.StockRow['created_by_type']; id: string | null },
): Promise<string> {
  const inserted = await db
    .insert(schema.stock)
    .values({
      environment_id: environmentId,
      variant_id: variantId,
      warehouse_id: warehouseId,
      created_by_type: actor.type,
      created_by_id: actor.id,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    })
    .onConflictDoNothing()
    .returning({ id: schema.stock.id });
  if (inserted[0]) return inserted[0].id;
  const found = await db.execute<{ id: string }>(sql`
    select id from stock where variant_id = ${variantId}::uuid and warehouse_id = ${warehouseId}::uuid`);
  const id = found.rows[0]?.id;
  if (!id) throw new ApiError({ code: 'INTERNAL' });
  return id;
}

/**
 * The working copy of a locked stock row: the quantities a plan may still give away. `reserved`
 * excludes what the plan itself re-syncs (the checkout's own reservations) and expired holds;
 * `backordered` is what others hold beyond stock on the row (§8.1).
 */
export class RowState {
  onHand: number;
  allocated: number;
  reserved: number;
  backordered: number;
  readonly facts: Omit<RowFacts, 'onHand' | 'allocated' | 'reserved'>;

  constructor(
    readonly row: schema.StockRow,
    options: { freedReserved?: number; backordered?: number } = {},
  ) {
    this.onHand = row.quantity_on_hand;
    this.allocated = row.quantity_allocated;
    this.reserved = Math.max(0, row.quantity_reserved - (options.freedReserved ?? 0));
    this.backordered = options.backordered ?? 0;
    this.facts = {
      safetyStock: row.safety_stock,
      lowStockThreshold: row.low_stock_threshold,
      allowBackorder: row.allow_backorder,
      backorderLimit: row.backorder_limit,
    };
  }

  get id() {
    return this.row.id;
  }
  get warehouseId() {
    return this.row.warehouse_id;
  }
  get variantId() {
    return this.row.variant_id;
  }

  private asFacts(): RowFacts {
    return {
      ...this.facts,
      onHand: this.onHand,
      allocated: this.allocated,
      reserved: this.reserved,
    };
  }

  /** `sellable(row)`, or `sellable_for_staff(row)` when safety stock may be consumed. */
  sellable(forStaff = false): number {
    return sellableOfRow(this.asFacts(), forStaff);
  }

  /** `on_hand − allocated − reserved`, may be negative. */
  available(): number {
    return this.onHand - this.allocated - this.reserved;
  }

  headroom(rules: ChannelRules): number {
    return backorderHeadroomOf(this.asFacts(), rules, this.backordered);
  }
}

/** §8.5 `order_rows`: the rows of the usable warehouses in strategy order. */
export function orderRows<T extends { warehouseId: string; sellable: (staff?: boolean) => number }>(
  rows: readonly T[],
  warehouseOrder: ReadonlyMap<string, number>,
  strategy: 'prioritize_sorting_order' | 'prioritize_high_stock',
  forStaff = false,
): T[] {
  const sort = (row: T) => warehouseOrder.get(row.warehouseId) ?? Number.MAX_SAFE_INTEGER;
  const usable = rows.filter((row) => warehouseOrder.has(row.warehouseId));
  if (strategy === 'prioritize_high_stock') {
    return usable.sort((a, b) => b.sellable(forStaff) - a.sellable(forStaff) || sort(a) - sort(b));
  }
  return usable.sort((a, b) => sort(a) - sort(b));
}

export type ChannelInventoryPolicy = {
  rules: ChannelRules;
  strategy: 'prioritize_sorting_order' | 'prioritize_high_stock';
  allocateOn: 'order_created' | 'payment';
  splitAllowed: boolean;
  preferSingleWarehouse: boolean;
  reservationGuests: boolean;
  reservationAuthenticated: boolean;
  ttlMinutes: number;
  ttlAuthenticatedMinutes: number | null;
};

/** The inventory settings of a channel; column defaults for a channel created before F10.2. */
export async function loadPolicy(channelId: string): Promise<ChannelInventoryPolicy> {
  const [row] = await db
    .select()
    .from(schema.channelInventorySettings)
    .where(sql`${schema.channelInventorySettings.channel_id} = ${channelId}`)
    .limit(1);
  return {
    rules: {
      backorderPolicy: row?.backorder_policy ?? 'disallow',
      backorderLimitDefault: row?.backorder_limit_default ?? null,
      lowStockThresholdDefault: row?.low_stock_threshold_default ?? 5,
    },
    strategy: row?.allocation_strategy ?? 'prioritize_sorting_order',
    allocateOn: row?.allocate_on ?? 'order_created',
    splitAllowed: row?.split_allocation_allowed ?? true,
    preferSingleWarehouse: row?.prefer_single_warehouse_per_order ?? true,
    reservationGuests: row?.reservation_enabled ?? false,
    reservationAuthenticated: row?.reservation_authenticated_enabled ?? false,
    ttlMinutes: row?.reservation_ttl_minutes ?? 20,
    ttlAuthenticatedMinutes: row?.reservation_ttl_authenticated_minutes ?? null,
  };
}

/** A public id of `prefix` (or a raw uuid) as a uuid; `INVALID` on the field otherwise. */
export function refId(prefix: string, ref: string, field: string): string {
  const decoded = decodePublicId(prefix, ref);
  if (decoded) return decoded;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) {
    return ref.toLowerCase();
  }
  throw new ApiError({ code: 'INVALID', field, details: { reason: 'invalid_id', prefix } });
}
