import { encodePublicId, newRequestId } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { StockChangeSet, type LedgerContext } from './ledger.js';
import { idList, lockStock } from './stock-locks.js';

// F10 §8.19 the reconciliation job (slice F10.11): the cached quantities of a stock row are checked
// against their sources and corrected. On hand follows the ledger (Σ `on_hand_delta` of the row's
// movements), allocated the Σ of its stock allocations, reserved the Σ of its reservation rows
// (expired ones included: the sweeper gives those back). On-hand and allocated drift is fixed by a
// `correction` movement and reported with `inventory.reconciliation.drift_detected`; reserved drift
// is fixed silently. `quantity_incoming` has no source before transfers (F10.9) and is not checked.

export const RECONCILE_JOB = 'inventory.reconcile';
const BATCH = 200;

export type Drift = {
  stockId: string;
  field: 'quantity_on_hand' | 'quantity_allocated' | 'quantity_reserved';
  cached: number;
  computed: number;
};

/** Reconciles the stock rows of the environment in scope. */
export async function reconcileEnvironment(
  context: LedgerContext,
  options: { warehouseId?: string | undefined; full?: boolean | undefined } = {},
): Promise<{ rowsChecked: number; drifts: Drift[] }> {
  const scope = options.full
    ? sql`true`
    : sql`(updated_at > now() - interval '48 hours'
        or last_movement_at > now() - interval '48 hours')`;
  const warehouse = options.warehouseId
    ? sql`and warehouse_id = ${options.warehouseId}::uuid`
    : sql``;
  const ids = (
    await db.execute<{ id: string }>(
      sql`select id from stock where ${scope} ${warehouse} order by id`,
    )
  ).rows.map((row) => row.id);
  const drifts: Drift[] = [];
  const changes = new StockChangeSet(context);
  for (let start = 0; start < ids.length; start += BATCH) {
    const batch = ids.slice(start, start + BATCH);
    const locked = await lockStock(batch);
    const ledger = await db.execute<{ stock_id: string; on_hand: number }>(sql`
      select stock_id, sum(on_hand_delta)::int as on_hand from stock_movement
      where stock_id in (${idList(batch)}) group by stock_id`);
    const allocations = await db.execute<{ stock_id: string; n: number }>(sql`
      select stock_id, sum(quantity)::int as n from stock_allocation
      where stock_id in (${idList(batch)}) group by stock_id`);
    const reservations = await db.execute<{ stock_id: string; n: number }>(sql`
      select stock_id, sum(quantity)::int as n from stock_reservation
      where stock_id in (${idList(batch)}) group by stock_id`);
    const onHandOf = new Map(ledger.rows.map((row) => [row.stock_id, row.on_hand]));
    const allocatedOf = new Map(allocations.rows.map((row) => [row.stock_id, row.n]));
    const reservedOf = new Map(reservations.rows.map((row) => [row.stock_id, row.n]));
    for (const id of batch) {
      const row = locked.get(id);
      if (!row) continue;
      const onHand = onHandOf.get(id) ?? 0;
      const allocated = allocatedOf.get(id) ?? 0;
      const reserved = reservedOf.get(id) ?? 0;
      const found: Drift[] = [];
      if (row.quantity_on_hand !== onHand) {
        found.push({
          stockId: id,
          field: 'quantity_on_hand',
          cached: row.quantity_on_hand,
          computed: onHand,
        });
      }
      if (row.quantity_allocated !== allocated) {
        found.push({
          stockId: id,
          field: 'quantity_allocated',
          cached: row.quantity_allocated,
          computed: allocated,
        });
      }
      if (row.quantity_reserved !== reserved) {
        found.push({
          stockId: id,
          field: 'quantity_reserved',
          cached: row.quantity_reserved,
          computed: reserved,
        });
        await db.execute(sql`
          update stock set quantity_reserved = ${reserved}, updated_at = now(), version = version + 1
          where id = ${id}::uuid`);
      }
      const allocatedDelta = allocated - row.quantity_allocated;
      if (onHand !== row.quantity_on_hand) {
        // The ledger is the source of on hand: the cache follows it, the correction movement
        // records the new value (`on_hand_after`) without a delta, so Σ deltas stays the truth.
        await db.execute(sql`
          update stock set quantity_on_hand = ${onHand} where id = ${id}::uuid`);
      }
      if (onHand !== row.quantity_on_hand || allocatedDelta !== 0) {
        await changes.apply({
          stockId: id,
          reason: 'correction',
          allocatedDelta,
          reference: { type: 'system' },
        });
      }
      for (const drift of found) {
        drifts.push(drift);
        if (drift.field === 'quantity_reserved') continue;
        await emit(context, 'inventory.reconciliation.drift_detected', id, {
          stock_id: encodePublicId('stk', id),
          field: drift.field,
          cached: drift.cached,
          computed: drift.computed,
        });
      }
    }
  }
  await changes.finish();
  return { rowsChecked: ids.length, drifts };
}

/** The nightly run: every environment with stock rows, each in its own scope. */
export async function reconcileTick(): Promise<number> {
  const environments = await runCrossEnv('reconciliation_scan', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct s.environment_id, e.organization_id
      from stock s join environment e on e.id = s.environment_id
      where s.updated_at > now() - interval '48 hours'
        or s.last_movement_at > now() - interval '48 hours'`);
    return found.rows;
  });
  let drifts = 0;
  for (const environment of environments) {
    drifts += await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organization_id,
        environmentId: environment.environment_id,
      },
      async () => {
        const context: LedgerContext = {
          requestId: newRequestId(),
          principal: { actor: { type: 'system', id: null } },
        };
        const result = await reconcileEnvironment(context);
        await emit(context, 'inventory.reconciliation.completed', environment.environment_id, {
          rows_checked: result.rowsChecked,
          drifts: result.drifts.length,
          full: false,
        });
        return result.drifts.length;
      },
    );
  }
  return drifts;
}
