import {
  ApiError,
  encodePublicId,
  inventoryError,
  type AvailabilityDestination,
} from '@commerce/contracts';
import { currentScope, db, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { INF } from './availability-rules.js';
import { availabilityEngine, type Purpose } from './availability.js';
import { enqueueForStock } from './availability-queue.js';
import { StockChangeSet, type AppliedMovement, type LedgerContext } from './ledger.js';
import type { InventoryDependencies } from './ports.js';
import { giveBack } from './reservations.js';
import {
  RowState,
  ensureStockRow,
  idList,
  loadPolicy,
  lockStock,
  orderRows,
} from './stock-locks.js';

// F10 §8.5–§8.8 order allocations, deallocation, reallocation, deduction on fulfillment and restock
// (slice F10.7). The functions take uuids and run inside the caller's transaction: F18 calls them
// in-process (§9.9, "must run in caller's transaction"); allocation.handlers.ts wraps them as Admin
// operations. Lock order as in stock-locks.ts: own reservations → stock (ascending id) → allocations.
// Plans are made on locked rows before anything is written, so a refusal changes nothing.

export type OrderOrigin = 'checkout' | 'draft' | 'reissue' | 'import' | 'api';
export type AllocationSource = schema.StockAllocationRow['source'];

export type OrderLine = {
  id: string;
  variantId: string;
  /** Units the line still needs (ordered − cancelled − fulfilled). */
  quantity: number;
  checkoutLineId?: string | undefined;
  parentLineId?: string | undefined;
};

export type OrderFacts = {
  id: string;
  number?: string | undefined;
  channelId: string;
  origin: OrderOrigin;
  checkoutId?: string | undefined;
  destination?: AvailabilityDestination | undefined;
  pickupWarehouseId?: string | undefined;
  lines: readonly OrderLine[];
};

export type AllocateOptions = {
  source: AllocationSource;
  allowOversell?: boolean | undefined;
  allowSafetyStock?: boolean | undefined;
  /** `allocate_lines`: allocate these extra units per line instead of topping lines up. */
  extra?: ReadonlyMap<string, number> | undefined;
  /** BR-F10-41: the restock warehouse is tried first. */
  preferWarehouseId?: string | undefined;
};

export type Oversold = { lineId: string; variantId: string; warehouseId: string; quantity: number };

export type AllocationOutcome = {
  allocations: schema.StockAllocationRow[];
  oversold: Oversold[];
};

export type FulfillmentLine = {
  lineId: string;
  variantId: string;
  quantity: number;
  /** `track_inventory` of the variant (BR-F10-18). */
  tracked: boolean;
};

export type RestockItem = {
  variantId: string;
  warehouseId: string;
  quantity: number;
  reason: 'fulfillment_cancel' | 'return_restock';
  reference: { type: 'fulfillment' | 'return'; id: string; number?: string | undefined };
  orderId?: string | undefined;
  unitCost?: { amount: string; currency?: string | undefined } | undefined;
};

/** BR-F10-54: bundle lines are not allocated; their component lines are. */
function leafLines(lines: readonly OrderLine[]): OrderLine[] {
  const parents = new Set(lines.flatMap((line) => (line.parentLineId ? [line.parentLineId] : [])));
  return lines.filter((line) => !parents.has(line.id));
}

/**
 * Working copies of locked rows for an allocation: the reservations of `checkoutId` (being converted
 * or dropped) and anyone's expired reservations are free; backordered units of others count.
 */
async function rowStates(
  locked: ReadonlyMap<string, schema.StockRow>,
  checkoutId?: string,
): Promise<Map<string, RowState>> {
  const ids = [...locked.keys()];
  const states = new Map<string, RowState>();
  if (ids.length === 0) return states;
  const reservations = await db.execute<{
    stock_id: string;
    freed: number;
    backordered: number;
  }>(sql`
    select stock_id,
      coalesce(sum(quantity) filter (
        where expires_at <= now() or checkout_id is not distinct from ${checkoutId ?? null}::uuid), 0)::int as freed,
      coalesce(sum(quantity_backordered) filter (
        where expires_at > now() and checkout_id is distinct from ${checkoutId ?? null}::uuid), 0)::int as backordered
    from stock_reservation where stock_id in (${idList(ids)}) group by stock_id`);
  const allocations = await db.execute<{ stock_id: string; n: number }>(sql`
    select stock_id, sum(quantity_backordered)::int as n from stock_allocation
    where stock_id in (${idList(ids)}) and quantity_backordered > 0 group by stock_id`);
  const reservedBy = new Map(reservations.rows.map((row) => [row.stock_id, row]));
  const allocatedBy = new Map(allocations.rows.map((row) => [row.stock_id, row.n]));
  for (const [id, row] of locked) {
    states.set(
      id,
      new RowState(row, {
        freedReserved: reservedBy.get(id)?.freed ?? 0,
        backordered: (reservedBy.get(id)?.backordered ?? 0) + (allocatedBy.get(id) ?? 0),
      }),
    );
  }
  return states;
}

async function allocationsOfLines(lineIds: readonly string[]) {
  if (lineIds.length === 0) return [];
  return db
    .select()
    .from(schema.stockAllocation)
    .where(sql`${schema.stockAllocation.order_line_id} in (${idList(lineIds)})`)
    .orderBy(schema.stockAllocation.created_at, schema.stockAllocation.id);
}

/** Adds units to the allocation of (line, row), creating it (§8.5 `alloc`). */
async function upsertAllocation(values: {
  orderId: string;
  lineId: string;
  variantId: string;
  channelId: string;
  stock: { id: string; warehouseId: string } | null;
  quantity: number;
  backordered: number;
  source: AllocationSource;
  actor: LedgerContext['principal']['actor'];
}): Promise<void> {
  const insert = db.insert(schema.stockAllocation).values({
    order_id: values.orderId,
    order_line_id: values.lineId,
    variant_id: values.variantId,
    channel_id: values.channelId,
    kind: values.stock ? 'stock' : 'preorder',
    stock_id: values.stock?.id ?? null,
    warehouse_id: values.stock?.warehouseId ?? null,
    quantity: values.quantity,
    quantity_backordered: values.backordered,
    source: values.source,
    created_by_type: values.actor.type,
    created_by_id: values.actor.id,
  });
  const set = {
    quantity: sql.raw('stock_allocation.quantity + excluded.quantity'),
    quantity_backordered: sql.raw(
      'stock_allocation.quantity_backordered + excluded.quantity_backordered',
    ),
    updated_at: sql`now()`,
  };
  if (values.stock) {
    await insert.onConflictDoUpdate({
      target: [
        schema.stockAllocation.environment_id,
        schema.stockAllocation.order_line_id,
        schema.stockAllocation.stock_id,
      ],
      targetWhere: sql`stock_id is not null`,
      set,
    });
  } else {
    await insert.onConflictDoUpdate({
      target: [schema.stockAllocation.environment_id, schema.stockAllocation.order_line_id],
      targetWhere: sql`kind = 'preorder'`,
      set,
    });
  }
}

const oversoldPayload = (order: { id: string }, oversold: Oversold) => ({
  order_id: encodePublicId('ord', order.id),
  order_line_id: encodePublicId('orl', oversold.lineId),
  variant_id: encodePublicId('var', oversold.variantId),
  warehouse_id: encodePublicId('wh', oversold.warehouseId),
  quantity: oversold.quantity,
});

export function allocationService(
  deps: Pick<InventoryDependencies, 'zones' | 'bundles' | 'commitments'>,
) {
  const engine = availabilityEngine(deps);

  /** §8.5 `allocate_order` (and `allocate_lines` with `options.extra`). */
  async function allocate(
    context: LedgerContext,
    order: OrderFacts,
    options: AllocateOptions,
  ): Promise<AllocationOutcome> {
    const policy = await loadPolicy(order.channelId);
    const lines = leafLines(order.lines);
    const forStaff = order.origin !== 'checkout' && options.allowSafetyStock === true;
    const mayOversell = order.origin === 'checkout' || options.allowOversell === true;

    // 1. Own reservations lock first; all of them go (converted, or dropped once the order exists).
    const reservations = order.checkoutId
      ? await db
          .select()
          .from(schema.stockReservation)
          .where(sql`${schema.stockReservation.checkout_id} = ${order.checkoutId}`)
          .orderBy(schema.stockReservation.id)
          .for('update')
      : [];

    const existing = await allocationsOfLines(lines.map((line) => line.id));
    const allocatedOf = new Map<string, number>();
    for (const row of existing) {
      allocatedOf.set(row.order_line_id, (allocatedOf.get(row.order_line_id) ?? 0) + row.quantity);
    }
    const need = new Map<string, number>();
    for (const line of lines) {
      const wanted = options.extra
        ? (options.extra.get(line.id) ?? 0)
        : line.quantity - (allocatedOf.get(line.id) ?? 0);
      need.set(line.id, Math.max(0, wanted));
    }

    const variantIds = [...new Set(lines.map((line) => line.variantId))];
    const purpose: Purpose = order.pickupWarehouseId
      ? { kind: 'pickup', warehouseId: order.pickupWarehouseId }
      : { kind: 'ship' };
    const { results, context: engineContext } = await engine.compute(variantIds, {
      channelId: order.channelId,
      destination: order.destination,
      purpose,
      forStaff,
    });
    const usable = engineContext.fulfillable.usable;
    const warehouseOrder = new Map(usable.map((warehouse, index) => [warehouse.id, index]));

    // 2. Lock every row the plan may touch, in id order.
    const candidates = new Set<string>(
      reservations.flatMap((row) => (row.stock_id ? [row.stock_id] : [])),
    );
    for (const line of lines) {
      for (const row of results.get(line.variantId)?.rows ?? []) {
        if (warehouseOrder.has(row.warehouseId)) candidates.add(row.stockId);
      }
    }
    const states = await rowStates(await lockStock(candidates), order.checkoutId);
    const rowsOf = (variantId: string) =>
      [...states.values()].filter(
        (state) => state.variantId === variantId && warehouseOrder.has(state.warehouseId),
      );

    // A row for a shortage where the variant has none yet (§8.5 "create missing rows lazily").
    const fallbackRow = async (variantId: string): Promise<RowState> => {
      const warehouse =
        usable[0] ??
        engineContext.channel.warehouses.find((candidate) => candidate.isActive) ??
        engineContext.channel.warehouses[0];
      if (!warehouse) throw inventoryError('NO_FULFILLABLE_WAREHOUSE', 'order');
      const found = [...states.values()].find(
        (state) => state.variantId === variantId && state.warehouseId === warehouse.id,
      );
      if (found) return found;
      const stockId = await ensureStockRow(
        environmentIdOfScope(),
        variantId,
        warehouse.id,
        context.principal.actor,
      );
      const locked = await lockStock([stockId]);
      const fresh = await rowStates(locked, order.checkoutId);
      for (const [id, state] of fresh) states.set(id, state);
      const state = states.get(stockId);
      if (!state) throw new ApiError({ code: 'INTERNAL' });
      return state;
    };

    // 3. Plan.
    type Placement = {
      line: OrderLine;
      state: RowState | null;
      quantity: number;
      backordered: number;
      source: AllocationSource;
    };
    const placements: Placement[] = [];
    const oversold: Oversold[] = [];
    const place = (
      line: OrderLine,
      state: RowState | null,
      quantity: number,
      backordered: number,
      source: AllocationSource = options.source,
    ) => {
      if (quantity <= 0) return;
      placements.push({ line, state, quantity, backordered, source });
      need.set(line.id, (need.get(line.id) ?? 0) - quantity);
      if (state) {
        state.allocated += quantity;
        state.backordered += backordered;
      }
    };
    const shortage = async (line: OrderLine, quantity: number, state: RowState | undefined) => {
      if (!mayOversell) {
        throw inventoryError('INSUFFICIENT_STOCK', 'order.lines', {
          order_line_id: encodePublicId('orl', line.id),
          variant_id: encodePublicId('var', line.variantId),
          required: line.quantity,
          available: Math.max(0, (need.get(line.id) ?? 0) - quantity),
        });
      }
      const target = state ?? (await fallbackRow(line.variantId));
      place(line, target, quantity, quantity);
      oversold.push({
        lineId: line.id,
        variantId: line.variantId,
        warehouseId: target.warehouseId,
        quantity,
      });
    };

    // 3a. BR-F10-30: reservations of the checkout convert on the same rows.
    const lineOfCheckoutLine = new Map(
      lines.flatMap((line) => (line.checkoutLineId ? [[line.checkoutLineId, line] as const] : [])),
    );
    const now = Date.now();
    for (const reservation of reservations) {
      if (reservation.kind !== 'stock' || !reservation.stock_id) continue;
      if (reservation.expires_at.getTime() <= now || !reservation.checkout_line_id) continue;
      const line = lineOfCheckoutLine.get(reservation.checkout_line_id);
      const state = states.get(reservation.stock_id);
      if (!line || !state) continue;
      const quantity = Math.min(reservation.quantity, need.get(line.id) ?? 0);
      place(
        line,
        state,
        quantity,
        Math.min(reservation.quantity_backordered, quantity),
        'reservation',
      );
    }

    // 3b. Preorder lines: no stock row, no movement (§8.5 step 2).
    const preorderUsed = new Map<string, number>();
    for (const line of lines) {
      const result = results.get(line.variantId);
      const quantity = need.get(line.id) ?? 0;
      if (result?.kind !== 'preorder' || quantity === 0) continue;
      const used = preorderUsed.get(line.variantId) ?? 0;
      const room = result.preorder?.room ?? INF;
      if (room !== INF && quantity > room - used && !mayOversell) {
        throw inventoryError('PREORDER_LIMIT_REACHED', 'order.lines', {
          order_line_id: encodePublicId('orl', line.id),
          variant_id: encodePublicId('var', line.variantId),
          required: quantity,
          available: Math.max(0, room - used),
        });
      }
      preorderUsed.set(line.variantId, used + quantity);
      place(line, null, quantity, 0);
    }

    // 3c. Stock lines by strategy.
    const stockLines = lines.filter(
      (line) => results.get(line.variantId)?.kind === 'stock' && (need.get(line.id) ?? 0) > 0,
    );
    if (stockLines.length > 0 && usable.length === 0) {
      if (!mayOversell) throw inventoryError('NO_FULFILLABLE_WAREHOUSE', 'order');
      for (const line of stockLines) await shortage(line, need.get(line.id) ?? 0, undefined);
    } else if (stockLines.length > 0) {
      let done = false;
      if (options.preferWarehouseId && warehouseOrder.has(options.preferWarehouseId)) {
        for (const line of stockLines) {
          const state = rowsOf(line.variantId).find(
            (row) => row.warehouseId === options.preferWarehouseId,
          );
          const quantity = need.get(line.id) ?? 0;
          if (state) place(line, state, Math.min(quantity, state.sellable(forStaff)), 0);
        }
      }
      if (policy.preferSingleWarehouse) {
        const order_ = usable
          .map((warehouse, index) => ({
            warehouse,
            index,
            total: stockLines.reduce(
              (sum, line) =>
                sum +
                (rowsOf(line.variantId)
                  .find((row) => row.warehouseId === warehouse.id)
                  ?.sellable(forStaff) ?? 0),
              0,
            ),
          }))
          .sort((a, b) =>
            policy.strategy === 'prioritize_high_stock'
              ? b.total - a.total || a.index - b.index
              : a.index - b.index,
          );
        for (const { warehouse } of order_) {
          const wanted = new Map<string, number>();
          for (const line of stockLines) {
            wanted.set(
              line.variantId,
              (wanted.get(line.variantId) ?? 0) + (need.get(line.id) ?? 0),
            );
          }
          const fits = [...wanted].every(([variantId, quantity]) => {
            const row = rowsOf(variantId).find((state) => state.warehouseId === warehouse.id);
            return quantity === 0 || (row !== undefined && row.sellable(forStaff) >= quantity);
          });
          if (!fits) continue;
          for (const line of stockLines) {
            const row = rowsOf(line.variantId).find((state) => state.warehouseId === warehouse.id);
            if (row) place(line, row, need.get(line.id) ?? 0, 0);
          }
          done = true;
          break;
        }
      }
      if (!done) {
        for (const line of stockLines) {
          let remaining = need.get(line.id) ?? 0;
          if (remaining === 0) continue;
          const rows = orderRows(rowsOf(line.variantId), warehouseOrder, policy.strategy, forStaff);
          if (!policy.splitAllowed) {
            const whole = rows.find((row) => row.sellable(forStaff) >= remaining);
            if (whole) {
              place(line, whole, remaining, 0);
              continue;
            }
            const withBackorder = rows.find(
              (row) => row.sellable(forStaff) + row.headroom(policy.rules) >= remaining,
            );
            if (withBackorder) {
              const sellable = withBackorder.sellable(forStaff);
              place(line, withBackorder, remaining, remaining - sellable);
              continue;
            }
            await shortage(line, remaining, rows[0]);
            continue;
          }
          for (const row of rows) {
            if (remaining === 0) break;
            const take = Math.min(remaining, row.sellable(forStaff));
            place(line, row, take, 0);
            remaining -= Math.max(0, take);
          }
          for (const row of rows) {
            if (remaining === 0) break;
            const take = Math.min(remaining, row.headroom(policy.rules));
            place(line, row, take, take);
            remaining -= Math.max(0, take);
          }
          if (remaining > 0) await shortage(line, remaining, rows[0]);
        }
      }
    }

    // 4. Write: reservations go, allocations and movements come, events.
    const changes = new StockChangeSet(context);
    if (reservations.length > 0) {
      const released = new Map<string, number>();
      for (const row of reservations) {
        if (row.stock_id)
          released.set(row.stock_id, (released.get(row.stock_id) ?? 0) + row.quantity);
      }
      await giveBack(released);
      await db
        .delete(schema.stockReservation)
        .where(
          sql`${schema.stockReservation.id} in (${idList(reservations.map((row) => row.id))})`,
        );
      await enqueueForStock([...released.keys()]);
    }
    for (const placement of placements) {
      await upsertAllocation({
        orderId: order.id,
        lineId: placement.line.id,
        variantId: placement.line.variantId,
        channelId: order.channelId,
        stock: placement.state
          ? { id: placement.state.id, warehouseId: placement.state.warehouseId }
          : null,
        quantity: placement.quantity,
        backordered: placement.backordered,
        source: placement.source,
        actor: context.principal.actor,
      });
      if (placement.state) {
        await changes.apply({
          stockId: placement.state.id,
          reason: 'allocation',
          allocatedDelta: placement.quantity,
          reference: { type: 'order_line', id: placement.line.id, number: order.number },
          orderId: order.id,
        });
      }
    }
    for (const entry of oversold) {
      const stockId = [...states.values()].find(
        (state) => state.variantId === entry.variantId && state.warehouseId === entry.warehouseId,
      )?.id;
      if (stockId) await emit(context, 'stock.oversold', stockId, oversoldPayload(order, entry));
    }
    await changes.finish();
    return { allocations: await allocationsOfLines(lines.map((line) => line.id)), oversold };
  }

  /** §8.5.1 BR-F10-31: the reservations of the checkout stay until the payment due time. */
  async function holdForPayment(checkoutId: string, until: Date) {
    const found = await db.execute<{ n: number }>(sql`
      with held as (
        update stock_reservation set expires_at = ${until.toISOString()}::timestamptz, updated_at = now()
        where checkout_id = ${checkoutId}::uuid and expires_at > now()
        returning id)
      select count(*)::int as n from held`);
    const held = found.rows[0]?.n ?? 0;
    return { held, expiresAt: held > 0 ? until : null };
  }

  /**
   * §8.5.2 BR-F10-35: releases `quantity` (or all) allocated units of a line, backordered units
   * first, then the lowest-priority warehouse first. Stock rows lock before the allocations.
   */
  async function deallocate(
    context: LedgerContext,
    lineId: string,
    quantity: number | 'all',
    shared?: StockChangeSet,
    only?: { stockId: string },
  ): Promise<number> {
    const changes = shared ?? new StockChangeSet(context);
    const current = await allocationsOfLines([lineId]);
    const scoped = only ? current.filter((row) => row.stock_id === only.stockId) : current;
    if (scoped.length === 0) return 0;
    await lockStock(scoped.flatMap((row) => (row.stock_id ? [row.stock_id] : [])));
    const allocations = await db.execute<
      schema.StockAllocationRow & { priority: number | null }
    >(sql`
      select a.*, cw.sort as priority from stock_allocation a
      left join channel_warehouse cw on cw.channel_id = a.channel_id and cw.warehouse_id = a.warehouse_id
      where a.id in (${idList(scoped.map((row) => row.id))})
      order by a.quantity_backordered desc, cw.sort desc nulls first, a.created_at desc, a.id
      for update of a`);
    let left =
      quantity === 'all' ? allocations.rows.reduce((sum, row) => sum + row.quantity, 0) : quantity;
    let released = 0;
    for (const allocation of allocations.rows) {
      if (left === 0) break;
      const take = Math.min(left, allocation.quantity);
      if (take === 0) continue;
      const remaining = allocation.quantity - take;
      const backordered = Math.max(0, allocation.quantity_backordered - take);
      if (remaining === 0) {
        await db
          .delete(schema.stockAllocation)
          .where(sql`${schema.stockAllocation.id} = ${allocation.id}`);
      } else {
        await db
          .update(schema.stockAllocation)
          .set({ quantity: remaining, quantity_backordered: backordered, updated_at: new Date() })
          .where(sql`${schema.stockAllocation.id} = ${allocation.id}`);
      }
      if (allocation.kind === 'stock' && allocation.stock_id) {
        await changes.apply({
          stockId: allocation.stock_id,
          reason: 'allocation_release',
          allocatedDelta: -take,
          reference: { type: 'order_line', id: lineId },
          orderId: allocation.order_id,
        });
      }
      left -= take;
      released += take;
    }
    if (!shared) await changes.finish();
    return released;
  }

  /** §8.5.3 BR-F10-36: moves allocated units of a line from one warehouse to another. */
  async function reallocate(
    context: LedgerContext,
    input: {
      lineId: string;
      fromWarehouseId: string;
      toWarehouseId: string;
      quantity: number;
      allowSafetyStock: boolean;
    },
  ): Promise<void> {
    const [from] = await db
      .select()
      .from(schema.stockAllocation)
      .where(
        sql`${schema.stockAllocation.order_line_id} = ${input.lineId}
          and ${schema.stockAllocation.warehouse_id} = ${input.fromWarehouseId}`,
      )
      .limit(1);
    if (!from?.stock_id || from.quantity < input.quantity) {
      throw new ApiError({
        code: 'INVALID',
        field: 'quantity',
        details: { reason: 'exceeds_allocated', allocated: from?.quantity ?? 0 },
      });
    }
    const served = await db.execute<{ ok: boolean }>(sql`
      select w.is_active as ok from channel_warehouse cw join warehouse w on w.id = cw.warehouse_id
      where cw.channel_id = ${from.channel_id}::uuid and cw.warehouse_id = ${input.toWarehouseId}::uuid`);
    if (served.rows[0]?.ok !== true) {
      throw inventoryError('NOT_FULFILLABLE_FROM_WAREHOUSE', 'to_warehouse_id');
    }
    const toStockId = await ensureStockRow(
      environmentIdOfScope(),
      from.variant_id,
      input.toWarehouseId,
      context.principal.actor,
    );
    const states = await rowStates(await lockStock([from.stock_id, toStockId]));
    const target = states.get(toStockId);
    if (!target) throw new ApiError({ code: 'INTERNAL' });
    const policy = await loadPolicy(from.channel_id);
    const sellable = target.sellable(input.allowSafetyStock);
    const short = Math.max(0, input.quantity - sellable);
    if (short > target.headroom(policy.rules)) {
      throw inventoryError('INSUFFICIENT_STOCK', 'quantity', {
        order_line_id: encodePublicId('orl', input.lineId),
        variant_id: encodePublicId('var', from.variant_id),
        required: input.quantity,
        available: sellable + target.headroom(policy.rules),
      });
    }
    const changes = new StockChangeSet(context);
    await deallocate(context, input.lineId, input.quantity, changes, { stockId: from.stock_id });
    await upsertAllocation({
      orderId: from.order_id,
      lineId: input.lineId,
      variantId: from.variant_id,
      channelId: from.channel_id,
      stock: { id: toStockId, warehouseId: input.toWarehouseId },
      quantity: input.quantity,
      backordered: short,
      source: 'reallocation',
      actor: context.principal.actor,
    });
    await changes.apply({
      stockId: toStockId,
      reason: 'allocation',
      allocatedDelta: input.quantity,
      reference: { type: 'order_line', id: input.lineId },
      orderId: from.order_id,
    });
    await changes.finish();
  }

  /**
   * §8.7 deduction when a fulfillment becomes `fulfilled`: consumes the line's allocation in the
   * fulfillment warehouse, releases units allocated elsewhere, lowers on hand.
   */
  async function deductForFulfillment(
    context: LedgerContext,
    fulfillment: {
      id: string;
      number?: string | undefined;
      orderId: string;
      warehouseId: string;
      lines: readonly FulfillmentLine[];
    },
    allowStockToBeExceeded: boolean,
  ): Promise<AppliedMovement[]> {
    const allocations = await allocationsOfLines(fulfillment.lines.map((line) => line.lineId));
    for (const line of fulfillment.lines) {
      if (allocations.some((row) => row.order_line_id === line.lineId && row.kind === 'preorder')) {
        throw inventoryError('PREORDER_NOT_RELEASED', 'fulfillment.lines', {
          order_line_id: encodePublicId('orl', line.lineId),
        });
      }
    }
    const environmentId = environmentIdOfScope();
    const rowOf = new Map<string, string>();
    for (const line of fulfillment.lines) {
      if (!line.tracked) {
        const found = await db.execute<{ id: string }>(sql`
          select id from stock where variant_id = ${line.variantId}::uuid
            and warehouse_id = ${fulfillment.warehouseId}::uuid`);
        if (found.rows[0]) rowOf.set(line.lineId, found.rows[0].id);
        continue;
      }
      rowOf.set(
        line.lineId,
        await ensureStockRow(
          environmentId,
          line.variantId,
          fulfillment.warehouseId,
          context.principal.actor,
        ),
      );
    }
    const states = await rowStates(
      await lockStock([
        ...rowOf.values(),
        ...allocations.flatMap((row) => (row.stock_id ? [row.stock_id] : [])),
      ]),
    );
    const allocationRows =
      allocations.length > 0
        ? await db
            .select()
            .from(schema.stockAllocation)
            .where(
              sql`${schema.stockAllocation.id} in (${idList(allocations.map((row) => row.id))})`,
            )
            .orderBy(schema.stockAllocation.id)
            .for('update')
        : [];

    // Plan first: a refusal leaves everything unchanged (AC-F10-11).
    type Step = {
      line: FulfillmentLine;
      stockId: string;
      own: schema.StockAllocationRow | undefined;
      fromAllocation: number;
      extra: number;
      deduct: number;
    };
    const steps: Step[] = [];
    for (const line of fulfillment.lines) {
      const stockId = rowOf.get(line.lineId);
      const state = stockId ? states.get(stockId) : undefined;
      if (!stockId || !state) continue;
      if (!line.tracked) {
        // BR-F10-18: untracked stock only goes down while there is some, never below zero.
        const deduct = Math.min(line.quantity, Math.max(0, state.onHand));
        if (deduct > 0) {
          steps.push({ line, stockId, own: undefined, fromAllocation: 0, extra: 0, deduct });
        }
        state.onHand -= deduct;
        continue;
      }
      const own = allocationRows.find(
        (row) => row.order_line_id === line.lineId && row.stock_id === stockId,
      );
      const fromAllocation = Math.min(line.quantity, own?.quantity ?? 0);
      const extra = line.quantity - fromAllocation;
      if (extra > 0 && !allowStockToBeExceeded && state.available() < extra) {
        throw inventoryError('INSUFFICIENT_STOCK', 'fulfillment.lines', {
          order_line_id: encodePublicId('orl', line.lineId),
          variant_id: encodePublicId('var', line.variantId),
          warehouse_id: encodePublicId('wh', fulfillment.warehouseId),
          required: extra,
          available: Math.max(0, state.available()),
        });
      }
      state.onHand -= line.quantity;
      state.allocated -= fromAllocation;
      steps.push({ line, stockId, own, fromAllocation, extra, deduct: line.quantity });
    }

    const changes = new StockChangeSet(context);
    const movements: AppliedMovement[] = [];
    for (const step of steps) {
      if (step.extra > 0) {
        // Units of this line allocated in other warehouses are not needed there any more.
        let left = step.extra;
        for (const row of allocationRows) {
          if (left === 0) break;
          if (row.order_line_id !== step.line.lineId || !row.stock_id) continue;
          if (row.stock_id === step.stockId) continue;
          left -= await deallocate(
            context,
            step.line.lineId,
            Math.min(left, row.quantity),
            changes,
            { stockId: row.stock_id },
          );
        }
      }
      if (step.own && step.fromAllocation > 0) {
        const remaining = step.own.quantity - step.fromAllocation;
        if (remaining === 0) {
          await db
            .delete(schema.stockAllocation)
            .where(sql`${schema.stockAllocation.id} = ${step.own.id}`);
        } else {
          await db
            .update(schema.stockAllocation)
            .set({
              quantity: remaining,
              quantity_backordered: Math.min(step.own.quantity_backordered, remaining),
              updated_at: new Date(),
            })
            .where(sql`${schema.stockAllocation.id} = ${step.own.id}`);
        }
      }
      movements.push(
        await changes.apply({
          stockId: step.stockId,
          reason: 'fulfillment',
          onHandDelta: -step.deduct,
          allocatedDelta: -step.fromAllocation,
          reference: { type: 'fulfillment', id: fulfillment.id, number: fulfillment.number },
          orderId: fulfillment.orderId,
        }),
      );
    }
    await changes.finish();
    return movements;
  }

  /** §8.8: units back on hand; the weighted average moves, backorders are covered (ledger). */
  async function restock(
    context: LedgerContext,
    items: readonly RestockItem[],
  ): Promise<AppliedMovement[]> {
    const environmentId = environmentIdOfScope();
    const withRows: { item: RestockItem; stockId: string }[] = [];
    for (const item of items) {
      withRows.push({
        item,
        stockId: await ensureStockRow(
          environmentId,
          item.variantId,
          item.warehouseId,
          context.principal.actor,
        ),
      });
    }
    const locked = await lockStock(withRows.map((entry) => entry.stockId));
    withRows.sort((a, b) => a.stockId.localeCompare(b.stockId));
    const changes = new StockChangeSet(context);
    const movements: AppliedMovement[] = [];
    for (const { item, stockId } of withRows) {
      const row = locked.get(stockId);
      const currency = item.unitCost?.currency ?? row?.cost_currency ?? null;
      const amount = item.unitCost?.amount ?? row?.unit_cost_amount ?? null;
      movements.push(
        await changes.apply({
          stockId,
          reason: item.reason,
          onHandDelta: item.quantity,
          reference: item.reference,
          orderId: item.orderId,
          ...(amount !== null && currency !== null ? { unitCost: { amount, currency } } : {}),
        }),
      );
    }
    await changes.finish();
    return movements;
  }

  /** The allocations of an order, or of a variant in a warehouse, oldest first. */
  async function list(filter: { orderId?: string; variantId?: string; warehouseId?: string }) {
    const where = filter.orderId
      ? sql`${schema.stockAllocation.order_id} = ${filter.orderId}`
      : sql`${schema.stockAllocation.variant_id} = ${filter.variantId ?? null}
          and ${schema.stockAllocation.warehouse_id} = ${filter.warehouseId ?? null}`;
    return db
      .select()
      .from(schema.stockAllocation)
      .where(where)
      .orderBy(schema.stockAllocation.created_at, schema.stockAllocation.id)
      .limit(1000);
  }

  return {
    allocate,
    holdForPayment,
    deallocate,
    reallocate,
    deductForFulfillment,
    restock,
    list,
    allocationsOfLines,
  };
}

export function environmentIdOfScope(): string {
  const scope = currentScope();
  if (scope?.kind !== 'environment') throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return scope.environmentId;
}

export type AllocationService = ReturnType<typeof allocationService>;
export type { AppliedMovement };
