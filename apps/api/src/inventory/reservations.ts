import {
  encodePublicId,
  newRequestId,
  type AvailabilityDestination,
  type StockProblem,
} from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql, type SQL } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import { INF } from './availability-rules.js';
import { availabilityEngine, type Purpose, type VariantResult } from './availability.js';
import { enqueueForStock } from './availability-queue.js';
import { sellableOf } from './ledger.js';
import type { InventoryDependencies } from './ports.js';
import { RowState, idList, loadPolicy, lockStock, orderRows } from './stock-locks.js';

// F10 §6.4, §8.4, §8.6, §8.17 checkout reservations (slice F10.6). The functions take uuids and run
// inside the caller's transaction (F15 calls them in-process from its recalculation, §9.9); the
// Admin operations in reservation.handlers.ts wrap them.

export type CheckoutLine = {
  lineId: string;
  variantId: string;
  quantity: number;
  parentLineId?: string | undefined;
};

export type CheckoutFacts = {
  checkoutId?: string | undefined;
  channelId: string;
  destination?: AvailabilityDestination | undefined;
  pickupWarehouseId?: string | undefined;
  /** A signed-in customer owns the checkout. */
  authenticated: boolean;
  hasEmail: boolean;
  lines: readonly CheckoutLine[];
};

export type Problem = {
  code: StockProblem['code'];
  variantId: string;
  required: number;
  available: number;
  lineIds: string[];
};

export type ReservationOutcome = {
  problems: Problem[];
  expiresAt: Date | null;
  reservations: schema.StockReservationRow[];
};

/** BR-F10-54: a line other lines name as their parent is a bundle line; its children are reserved. */
function leafLines(lines: readonly CheckoutLine[]): CheckoutLine[] {
  const parents = new Set(lines.flatMap((line) => (line.parentLineId ? [line.parentLineId] : [])));
  return lines.filter((line) => !parents.has(line.lineId));
}

function demandOf(lines: readonly CheckoutLine[]) {
  const demand = new Map<string, { quantity: number; lineIds: string[] }>();
  for (const line of lines) {
    const entry = demand.get(line.variantId) ?? { quantity: 0, lineIds: [] };
    entry.quantity += line.quantity;
    entry.lineIds.push(line.lineId);
    demand.set(line.variantId, entry);
  }
  return demand;
}

const purposeOf = (facts: Pick<CheckoutFacts, 'pickupWarehouseId'>): Purpose =>
  facts.pickupWarehouseId
    ? { kind: 'pickup', warehouseId: facts.pickupWarehouseId }
    : { kind: 'ship' };

/** What the engine says of a variant that F10.6 does not hold on stock rows (preorder, bundle). */
function problemFrom(
  result: VariantResult | undefined,
  variantId: string,
  demand: { quantity: number; lineIds: string[] },
  noWarehouse: boolean,
): Problem | null {
  if (!result || result.kind === 'not_tracked') return null;
  const max = result.computed.maxPurchasable;
  if (max === INF || max >= demand.quantity) return null;
  const code =
    result.kind === 'preorder'
      ? 'PREORDER_LIMIT_REACHED'
      : noWarehouse && result.kind === 'stock'
        ? 'NOT_DELIVERABLE'
        : 'INSUFFICIENT_STOCK';
  return {
    code,
    variantId,
    required: demand.quantity,
    available: Math.max(0, max),
    lineIds: demand.lineIds,
  };
}

/** Deletes reservations and gives their units back (§8.6). Reservation rows lock first. */
export async function releaseReservationsWhere(
  where: SQL,
): Promise<{ released: number; stockIds: string[] }> {
  const rows = await db
    .select({
      id: schema.stockReservation.id,
      stock_id: schema.stockReservation.stock_id,
      quantity: schema.stockReservation.quantity,
    })
    .from(schema.stockReservation)
    .where(where)
    .orderBy(schema.stockReservation.id)
    .for('update');
  if (rows.length === 0) return { released: 0, stockIds: [] };
  const byStock = new Map<string, number>();
  for (const row of rows) {
    if (row.stock_id) byStock.set(row.stock_id, (byStock.get(row.stock_id) ?? 0) + row.quantity);
  }
  await lockStock(byStock.keys());
  await giveBack(byStock);
  await db
    .delete(schema.stockReservation)
    .where(sql`${schema.stockReservation.id} in (${idList(rows.map((row) => row.id))})`);
  const stockIds = [...byStock.keys()];
  await enqueueForStock(stockIds);
  return { released: rows.length, stockIds };
}

/** `quantity_reserved −= n` per (already locked) row, never below 0 (drift is the reconciler's). */
export async function giveBack(byStock: ReadonlyMap<string, number>): Promise<void> {
  for (const [stockId, quantity] of [...byStock].sort(([a], [b]) => a.localeCompare(b))) {
    await db.execute(sql`
      update stock set quantity_reserved = greatest(0, quantity_reserved - ${quantity}),
        updated_at = now(), version = version + 1
      where id = ${stockId}::uuid`);
  }
}

/** BR-F10-04 (b): a deactivated warehouse holds no reservation. */
export async function releaseWarehouseReservations(warehouseId: string): Promise<number> {
  const { released } = await releaseReservationsWhere(
    sql`${schema.stockReservation.warehouse_id} = ${warehouseId}`,
  );
  return released;
}

export function reservationService(
  deps: Pick<InventoryDependencies, 'zones' | 'bundles' | 'commitments'>,
) {
  const engine = availabilityEngine(deps);

  /** §8.4 `check_lines`: read-only; the checkout's own reservations do not count against it. */
  async function checkLines(facts: CheckoutFacts): Promise<Problem[]> {
    const demand = demandOf(leafLines(facts.lines));
    if (demand.size === 0) return [];
    const { results, context } = await engine.compute([...demand.keys()], {
      channelId: facts.channelId,
      destination: facts.destination,
      purpose: purposeOf(facts),
      excludeCheckoutId: facts.checkoutId,
    });
    const noWarehouse = context.fulfillable.usable.length === 0;
    const problems: Problem[] = [];
    for (const [variantId, wanted] of demand) {
      const problem = problemFrom(results.get(variantId), variantId, wanted, noWarehouse);
      if (problem) problems.push(problem);
    }
    return problems;
  }

  async function releaseCheckout(checkoutId: string): Promise<number> {
    const { released } = await releaseReservationsWhere(
      sql`${schema.stockReservation.checkout_id} = ${checkoutId}`,
    );
    return released;
  }

  /** BR-F10-10: a warehouse left a channel. */
  async function releaseChannelWarehouses(channelId: string, warehouseIds: readonly string[]) {
    if (warehouseIds.length === 0) return 0;
    const { released } = await releaseReservationsWhere(
      sql`${schema.stockReservation.channel_id} = ${channelId}
        and ${schema.stockReservation.warehouse_id} in (${idList(warehouseIds)})`,
    );
    return released;
  }

  /** BR-F10-12: a reservation toggle of the channel was turned off. */
  async function releaseChannel(channelId: string) {
    // Until F15 stores who owns a checkout, either toggle releases every reservation of the channel.
    const { released } = await releaseReservationsWhere(
      sql`${schema.stockReservation.channel_id} = ${channelId}`,
    );
    return released;
  }

  /** BR-F10-22: extends the active reservations of a checkout by their TTL. */
  async function refreshReservations(checkoutId: string): Promise<Date | null> {
    // A reservation keeps its TTL as `expires_at − updated_at` (both set by the last re-sync).
    const found = await db.execute<{ expires_at: Date | string | null }>(sql`
      with refreshed as (
        update stock_reservation
           set expires_at = now() + (expires_at - updated_at), updated_at = now()
         where checkout_id = ${checkoutId}::uuid and expires_at > now()
        returning expires_at)
      select max(expires_at) as expires_at from refreshed`);
    const value = found.rows[0]?.expires_at ?? null;
    return value === null ? null : new Date(value);
  }

  /**
   * §8.4 `reserve_checkout`: an idempotent re-sync of the checkout's reservations with its lines.
   * Returns the lines that could not be (fully) reserved as problems (BR-F10-24).
   */
  async function reserveCheckout(
    facts: CheckoutFacts & { checkoutId: string },
  ): Promise<ReservationOutcome> {
    const policy = await loadPolicy(facts.channelId);
    const enabled = facts.authenticated
      ? policy.reservationAuthenticated
      : policy.reservationGuests;
    // Own reservation rows lock first (lock order, stock-locks.ts).
    const existing = await db
      .select()
      .from(schema.stockReservation)
      .where(sql`${schema.stockReservation.checkout_id} = ${facts.checkoutId}`)
      .orderBy(schema.stockReservation.id)
      .for('update');

    if (!enabled || (!facts.authenticated && !facts.hasEmail)) {
      if (existing.length > 0) await releaseCheckout(facts.checkoutId);
      return { problems: await checkLines(facts), expiresAt: null, reservations: [] };
    }

    const ttl = facts.authenticated
      ? (policy.ttlAuthenticatedMinutes ?? policy.ttlMinutes)
      : policy.ttlMinutes;
    const lines = leafLines(facts.lines);
    const demand = demandOf(lines);
    const { results, context } = await engine.compute([...demand.keys()], {
      channelId: facts.channelId,
      destination: facts.destination,
      purpose: purposeOf(facts),
      excludeCheckoutId: facts.checkoutId,
    });
    const usable = context.fulfillable.usable;
    const warehouseOrder = new Map(usable.map((warehouse, index) => [warehouse.id, index]));
    const problems: Problem[] = [];
    const stockLines = lines.filter((line) => results.get(line.variantId)?.kind === 'stock');
    // Preorders (F10.8) and bundles without component lines are checked, not held.
    for (const [variantId, wanted] of demand) {
      const result = results.get(variantId);
      if (result && result.kind !== 'stock') {
        const problem = problemFrom(result, variantId, wanted, usable.length === 0);
        if (problem) problems.push(problem);
      }
    }

    const expiresAt = new Date(Date.now() + ttl * 60_000);
    const now = new Date();

    // §8.4 atomic path, the common case: a fresh hold that one row satisfies takes no explicit
    // lock, only the guarded UPDATE. 0 rows (someone was faster, or expired holds still count in
    // the cache) falls back to the locking path below.
    const single = stockLines.length === 1 ? stockLines[0] : undefined;
    if (existing.length === 0 && single && problems.length === 0) {
      const candidatesOf = (results.get(single.variantId)?.rows ?? []).map((row) => ({
        stockId: row.stockId,
        warehouseId: row.warehouseId,
        sellable: () => row.sellable,
      }));
      const first = orderRows(candidatesOf, warehouseOrder, policy.strategy)[0];
      if (first && first.sellable() >= single.quantity) {
        const updated = await db.execute<{
          id: string;
          variant_id: string;
          warehouse_id: string;
        }>(sql`
          update stock set quantity_reserved = quantity_reserved + ${single.quantity},
            updated_at = now(), version = version + 1
          where id = ${first.stockId}::uuid
            and quantity_on_hand - quantity_allocated - quantity_reserved - safety_stock >= ${single.quantity}
          returning id, variant_id, warehouse_id`);
        const row = updated.rows[0];
        if (row) {
          const [reservation] = await db
            .insert(schema.stockReservation)
            .values({
              reference_type: 'checkout_line',
              reference_id: single.lineId,
              checkout_id: facts.checkoutId,
              checkout_line_id: single.lineId,
              variant_id: row.variant_id,
              channel_id: facts.channelId,
              kind: 'stock',
              stock_id: row.id,
              warehouse_id: row.warehouse_id,
              quantity: single.quantity,
              expires_at: expiresAt,
              created_at: now,
              updated_at: now,
            })
            .returning();
          await enqueueForStock([row.id]);
          return { problems, expiresAt, reservations: reservation ? [reservation] : [] };
        }
      }
    }

    const candidates = new Set<string>(
      existing.flatMap((row) => (row.stock_id ? [row.stock_id] : [])),
    );
    for (const line of stockLines) {
      for (const row of results.get(line.variantId)?.rows ?? []) {
        if (warehouseOrder.has(row.warehouseId)) candidates.add(row.stockId);
      }
    }
    const locked = await lockStock(candidates);

    // What the plan may give: other checkouts' expired holds and this checkout's own holds are free.
    const ids = [...locked.keys()];
    const others =
      ids.length === 0
        ? []
        : (
            await db.execute<{ stock_id: string; expired: number; backordered: number }>(sql`
              select stock_id,
                coalesce(sum(quantity) filter (where expires_at <= now()), 0)::int as expired,
                coalesce(sum(quantity_backordered) filter (where expires_at > now()), 0)::int as backordered
              from stock_reservation
              where stock_id in (${idList(ids)}) and checkout_id is distinct from ${facts.checkoutId}::uuid
              group by stock_id`)
          ).rows;
    const allocBackordered =
      ids.length === 0
        ? []
        : (
            await db.execute<{ stock_id: string; n: number }>(sql`
              select stock_id, sum(quantity_backordered)::int as n from stock_allocation
              where stock_id in (${idList(ids)}) and quantity_backordered > 0 group by stock_id`)
          ).rows;
    const ownByStock = new Map<string, number>();
    for (const row of existing) {
      if (row.stock_id)
        ownByStock.set(row.stock_id, (ownByStock.get(row.stock_id) ?? 0) + row.quantity);
    }
    const otherBy = new Map(others.map((row) => [row.stock_id, row]));
    const allocBy = new Map(allocBackordered.map((row) => [row.stock_id, row.n]));
    const states = new Map<string, RowState>();
    for (const [id, row] of locked) {
      const other = otherBy.get(id);
      states.set(
        id,
        new RowState(row, {
          freedReserved: (ownByStock.get(id) ?? 0) + (other?.expired ?? 0),
          backordered: (other?.backordered ?? 0) + (allocBy.get(id) ?? 0),
        }),
      );
    }
    const rowsOfVariant = new Map<string, RowState[]>();
    for (const state of states.values()) {
      const list = rowsOfVariant.get(state.variantId) ?? [];
      list.push(state);
      rowsOfVariant.set(state.variantId, list);
    }

    // Plan (§8.4 plan_reservations), line by line in input order; lines of one variant share rows.
    type Placement = { qty: number; backordered: number };
    const target = new Map<string, Map<string, Placement>>(); // line → stock → placement
    const placedByVariant = new Map<string, number>();
    const place = (lineId: string, state: RowState, qty: number, backordered: number) => {
      const byStock = target.get(lineId) ?? new Map<string, Placement>();
      const entry = byStock.get(state.id) ?? { qty: 0, backordered: 0 };
      entry.qty += qty;
      entry.backordered += backordered;
      byStock.set(state.id, entry);
      target.set(lineId, byStock);
      state.reserved += qty;
      state.backordered += backordered;
    };
    for (const line of stockLines) {
      let remaining = line.quantity;
      const rows = orderRows(
        rowsOfVariant.get(line.variantId) ?? [],
        warehouseOrder,
        policy.strategy,
      );
      // Stability: keep existing placements first (do not move holds between warehouses).
      for (const held of existing) {
        if (remaining === 0) break;
        if (held.checkout_line_id !== line.lineId || !held.stock_id) continue;
        const state = states.get(held.stock_id);
        if (!state || !warehouseOrder.has(state.warehouseId)) continue;
        const take = Math.min(remaining, held.quantity, state.sellable());
        if (take > 0) {
          place(line.lineId, state, take, 0);
          remaining -= take;
        }
      }
      for (const state of rows) {
        if (remaining === 0) break;
        const take = Math.min(remaining, state.sellable());
        if (take > 0) {
          place(line.lineId, state, take, 0);
          remaining -= take;
        }
      }
      for (const state of rows) {
        if (remaining === 0) break;
        const take = Math.min(remaining, state.headroom(policy.rules));
        if (take > 0) {
          place(line.lineId, state, take, take);
          remaining -= take;
        }
      }
      placedByVariant.set(
        line.variantId,
        (placedByVariant.get(line.variantId) ?? 0) + (line.quantity - remaining),
      );
    }
    for (const [variantId, wanted] of demand) {
      if (results.get(variantId)?.kind !== 'stock') continue;
      const placed = placedByVariant.get(variantId) ?? 0;
      if (placed < wanted.quantity) {
        problems.push({
          code: usable.length === 0 ? 'NOT_DELIVERABLE' : 'INSUFFICIENT_STOCK',
          variantId,
          required: wanted.quantity,
          available: placed,
          lineIds: wanted.lineIds,
        });
      }
    }

    // Apply the diff: rows, then `quantity_reserved` per stock row (all locked above).
    const delta = new Map<string, number>();
    const seen = new Set<string>();
    for (const held of existing) {
      const key = `${held.checkout_line_id ?? ''}:${held.stock_id ?? ''}`;
      seen.add(key);
      const wanted = held.checkout_line_id
        ? target.get(held.checkout_line_id)?.get(held.stock_id ?? '')
        : undefined;
      if (held.stock_id) {
        delta.set(held.stock_id, (delta.get(held.stock_id) ?? 0) - held.quantity);
      }
      if (!wanted || wanted.qty === 0 || held.kind !== 'stock') {
        await db
          .delete(schema.stockReservation)
          .where(sql`${schema.stockReservation.id} = ${held.id}`);
        continue;
      }
      if (held.stock_id) delta.set(held.stock_id, (delta.get(held.stock_id) ?? 0) + wanted.qty);
      await db
        .update(schema.stockReservation)
        .set({
          quantity: wanted.qty,
          quantity_backordered: wanted.backordered,
          expires_at: expiresAt,
          updated_at: now,
        })
        .where(sql`${schema.stockReservation.id} = ${held.id}`);
    }
    for (const [lineId, byStock] of target) {
      for (const [stockId, placement] of byStock) {
        if (seen.has(`${lineId}:${stockId}`) || placement.qty === 0) continue;
        const state = states.get(stockId);
        if (!state) continue;
        delta.set(stockId, (delta.get(stockId) ?? 0) + placement.qty);
        await db.insert(schema.stockReservation).values({
          reference_type: 'checkout_line',
          reference_id: lineId,
          checkout_id: facts.checkoutId,
          checkout_line_id: lineId,
          variant_id: state.variantId,
          channel_id: facts.channelId,
          kind: 'stock',
          stock_id: stockId,
          warehouse_id: state.warehouseId,
          quantity: placement.qty,
          quantity_backordered: placement.backordered,
          expires_at: expiresAt,
          created_at: now,
          updated_at: now,
        });
      }
    }
    const touched: string[] = [];
    for (const [stockId, change] of [...delta].sort(([a], [b]) => a.localeCompare(b))) {
      if (change === 0) continue;
      touched.push(stockId);
      await db.execute(sql`
        update stock set quantity_reserved = quantity_reserved + ${change},
          updated_at = now(), version = version + 1
        where id = ${stockId}::uuid`);
    }
    await enqueueForStock(touched);
    const reservations = await db
      .select()
      .from(schema.stockReservation)
      .where(sql`${schema.stockReservation.checkout_id} = ${facts.checkoutId}`)
      .orderBy(schema.stockReservation.created_at, schema.stockReservation.id);
    return {
      problems,
      expiresAt: reservations.length > 0 ? expiresAt : null,
      reservations,
    };
  }

  return {
    checkLines,
    reserveCheckout,
    refreshReservations,
    releaseCheckout,
    releaseChannelWarehouses,
    releaseChannel,
  };
}

export type ReservationService = ReturnType<typeof reservationService>;

// ---------------------------------------------------------------------------------------------
// §8.17 the sweeper

export const RESERVATION_SWEEP_JOB = 'inventory.reservation_sweep';
const SWEEP_BATCH = 5000;

/**
 * Deletes up to `limit` expired reservations of the environment in scope (claimed with SKIP
 * LOCKED, so a checkout re-syncing its own holds is never waited on), gives their units back and
 * queues the availability recompute. `stock.updated` only when a row's sellable crosses zero.
 */
export async function sweepEnvironment(limit = SWEEP_BATCH): Promise<number> {
  const claimed = await db.execute<{ stock_id: string | null; quantity: number }>(sql`
    delete from stock_reservation where id in (
      select id from stock_reservation where expires_at <= now()
      order by expires_at limit ${limit} for update skip locked)
    returning stock_id, quantity`);
  if (claimed.rows.length === 0) return 0;
  const byStock = new Map<string, number>();
  for (const row of claimed.rows) {
    if (row.stock_id) byStock.set(row.stock_id, (byStock.get(row.stock_id) ?? 0) + row.quantity);
  }
  const before = await lockStock(byStock.keys());
  const context: EventContext = {
    requestId: newRequestId(),
    principal: { actor: { type: 'system', id: null } },
  };
  for (const [stockId, quantity] of [...byStock].sort(([a], [b]) => a.localeCompare(b))) {
    const [after] = await db
      .update(schema.stock)
      .set({
        quantity_reserved: sql`greatest(0, ${schema.stock.quantity_reserved} - ${quantity})`,
        updated_at: new Date(),
      })
      .where(sql`${schema.stock.id} = ${stockId}`)
      .returning();
    const old = before.get(stockId);
    if (!after || !old) continue;
    if ((sellableOf(old) === 0) !== (sellableOf(after) === 0)) {
      await emit(context, 'stock.updated', after.id, {
        stock_id: encodePublicId('stk', after.id),
        variant_id: encodePublicId('var', after.variant_id),
        sku: null,
        warehouse_id: encodePublicId('wh', after.warehouse_id),
        quantity_on_hand: after.quantity_on_hand,
        quantity_allocated: after.quantity_allocated,
        quantity_reserved: after.quantity_reserved,
        quantity_incoming: after.quantity_incoming,
        quantity_available: after.quantity_available ?? 0,
        quantity_sellable: sellableOf(after),
        reasons: ['reservation_expired'],
        batch_id: null,
      });
    }
  }
  await enqueueForStock([...byStock.keys()]);
  return claimed.rows.length;
}

/** One run of the job: every environment with expired reservations, each in its own scope. */
export async function sweepTick(): Promise<number> {
  const environments = await runCrossEnv('reservation_sweep_claim', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct r.environment_id, e.organization_id
      from stock_reservation r join environment e on e.id = r.environment_id
      where r.expires_at <= now() limit 100`);
    return found.rows;
  });
  let total = 0;
  for (const environment of environments) {
    total += await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organization_id,
        environmentId: environment.environment_id,
      },
      () => sweepEnvironment(),
    );
  }
  return total;
}
