import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, eq, newId, schema, sql, type ActorType } from '@commerce/db';
import { enqueueForStock } from './availability-queue.js';
import { emit, notFound, type EventContext } from '../attributes/support.js';
import { coverBackorders, flagOverAllocation } from './backorders.js';

// F10 §5.5, §5.8, §8.13, §8.16 the ledger core: every change to `quantity_on_hand`,
// `quantity_allocated` and `quantity_incoming` goes through `applyMovement`, which updates the
// cached stock quantities and appends the `stock_movement` row in the same transaction
// (BR-F10-15). Later slices (reservations, allocations, transfers, stocktakes) call it as well.

export type StockRow = schema.StockRow;

export type Actor = { type: ActorType; id: string | null };

/** What a movement needs of its cause: a request or a consumer acting as the system. */
export type LedgerContext = EventContext & {
  principal: { actor: Actor };
};

export type MovementInput = {
  stockId: string;
  reason: schema.MovementReason;
  onHandDelta?: number;
  allocatedDelta?: number;
  incomingDelta?: number;
  reference?: { type: schema.MovementReferenceType; id?: string; number?: string | undefined };
  orderId?: string | undefined;
  adjustmentReasonId?: string;
  /** Cost per unit of the units moved in (receipts); updates the weighted average (§8.16). */
  unitCost?: { amount: string; currency: string };
  note?: string;
  batchId?: string;
  integrationConnectionId?: string;
  idempotencyKey?: string;
};

const SCALE = 10_000n;

/** `"12.5"` → 125000n (4 decimals). */
export function toScaled(amount: string): bigint {
  const [whole = '0', fraction = ''] = amount.split('.');
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(4, '0').slice(0, 4));
}

export function fromScaled(value: bigint): string {
  const whole = value / SCALE;
  const fraction = (value % SCALE).toString().padStart(4, '0');
  return `${whole.toString()}.${fraction}`;
}

/**
 * §8.16 weighted-average cost: `(max(on_hand,0) × old + q_in × cost_in) / (max(on_hand,0) + q_in)`,
 * rounded half up to 4 decimals. The first receipt (no old cost) takes the incoming cost.
 */
export function weightedAverage(
  onHand: number,
  oldCost: string | null,
  quantityIn: number,
  costIn: string,
): string {
  const base = BigInt(Math.max(onHand, 0));
  const incoming = BigInt(quantityIn);
  const old = oldCost === null ? toScaled(costIn) : toScaled(oldCost);
  const total = base * old + incoming * toScaled(costIn);
  const divisor = base + incoming;
  return fromScaled((total * 2n + divisor) / (divisor * 2n));
}

export const sellableOf = (
  row: Pick<
    StockRow,
    'quantity_on_hand' | 'quantity_allocated' | 'quantity_reserved' | 'safety_stock'
  >,
) =>
  Math.max(
    0,
    row.quantity_on_hand - row.quantity_allocated - row.quantity_reserved - row.safety_stock,
  );

export type AppliedMovement = {
  before: StockRow;
  after: StockRow;
  movementId: string;
  reason: schema.MovementReason;
};

/** Locks the row, applies the deltas, appends the ledger row (BR-F10-15, §5.8.1). */
export async function applyMovement(
  context: LedgerContext,
  input: MovementInput,
): Promise<AppliedMovement> {
  const [before] = await db
    .select()
    .from(schema.stock)
    .where(eq(schema.stock.id, input.stockId))
    .limit(1)
    .for('update');
  if (!before) throw notFound('stock_id');
  const onHandDelta = input.onHandDelta ?? 0;
  const allocatedDelta = input.allocatedDelta ?? 0;
  const incomingDelta = input.incomingDelta ?? 0;
  const next = {
    quantity_on_hand: before.quantity_on_hand + onHandDelta,
    quantity_allocated: before.quantity_allocated + allocatedDelta,
    quantity_incoming: before.quantity_incoming + incomingDelta,
  };
  if (next.quantity_allocated < 0 || next.quantity_incoming < 0) {
    throw new ApiError({ code: 'INVALID', field: 'quantity', details: { reason: 'below_zero' } });
  }

  let unitCost = before.unit_cost_amount;
  let costCurrency = before.cost_currency;
  let movementCost: string | null = null;
  if (onHandDelta > 0 && input.unitCost) {
    unitCost = weightedAverage(
      before.quantity_on_hand,
      before.unit_cost_amount,
      onHandDelta,
      input.unitCost.amount,
    );
    costCurrency = input.unitCost.currency;
    movementCost = fromScaled(toScaled(input.unitCost.amount));
  } else if (onHandDelta < 0 && before.unit_cost_amount !== null) {
    // Outbound movements record the cost at the time: the COGS input of F22 (§8.16).
    movementCost = before.unit_cost_amount;
  }

  const [after] = await db
    .update(schema.stock)
    .set({
      ...next,
      unit_cost_amount: unitCost,
      cost_currency: costCurrency,
      last_movement_at: new Date(),
      version: sql`${schema.stock.version} + 1`,
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    })
    .where(eq(schema.stock.id, before.id))
    .returning();
  if (!after) throw notFound('stock_id');

  const movementId = newId();
  await db.insert(schema.stockMovement).values({
    id: movementId,
    environment_id: before.environment_id,
    stock_id: before.id,
    variant_id: before.variant_id,
    warehouse_id: before.warehouse_id,
    reason: input.reason,
    on_hand_delta: onHandDelta,
    allocated_delta: allocatedDelta,
    incoming_delta: incomingDelta,
    on_hand_after: after.quantity_on_hand,
    allocated_after: after.quantity_allocated,
    reference_type: input.reference?.type ?? null,
    reference_id: input.reference?.id ?? null,
    reference_number: input.reference?.number ?? null,
    order_id: input.orderId ?? null,
    adjustment_reason_id: input.adjustmentReasonId ?? null,
    unit_cost_amount: movementCost,
    cost_currency: movementCost === null ? null : (input.unitCost?.currency ?? costCurrency),
    note: input.note ?? null,
    batch_id: input.batchId ?? null,
    integration_connection_id: input.integrationConnectionId ?? null,
    idempotency_key: input.idempotencyKey ?? null,
    actor_type: context.principal.actor.type,
    actor_id: context.principal.actor.id,
  });
  return { before, after, movementId, reason: input.reason };
}

/**
 * §8.13: `ok → alerted` once when sellable falls to the reorder point, back to `ok` when it rises
 * above it again (emits nothing). Returns the row as it is afterwards and whether it just alerted.
 */
export async function evaluateLowStock(
  row: StockRow,
): Promise<{ row: StockRow; alerted: boolean }> {
  const reorderPoint = row.reorder_point;
  if (reorderPoint === null) {
    if (row.low_stock_alert_state === 'alerted') {
      const [updated] = await db
        .update(schema.stock)
        .set({ low_stock_alert_state: 'ok' })
        .where(eq(schema.stock.id, row.id))
        .returning();
      return { row: updated ?? row, alerted: false };
    }
    return { row, alerted: false };
  }
  const sellable = sellableOf(row);
  if (row.low_stock_alert_state === 'ok' && sellable <= reorderPoint) {
    const [updated] = await db
      .update(schema.stock)
      .set({ low_stock_alert_state: 'alerted', low_stock_alerted_at: new Date() })
      .where(eq(schema.stock.id, row.id))
      .returning();
    return { row: updated ?? row, alerted: true };
  }
  if (row.low_stock_alert_state === 'alerted' && sellable > reorderPoint) {
    const [updated] = await db
      .update(schema.stock)
      .set({ low_stock_alert_state: 'ok' })
      .where(eq(schema.stock.id, row.id))
      .returning();
    return { row: updated ?? row, alerted: false };
  }
  return { row, alerted: false };
}

/** Emits `stock.low` for a row that just alerted. */
export async function emitStockLow(
  context: LedgerContext,
  row: StockRow,
  sku: string | null,
): Promise<void> {
  if (row.reorder_point === null) return;
  await emit(context, 'stock.low', row.id, {
    stock_id: encodePublicId('stk', row.id),
    variant_id: encodePublicId('var', row.variant_id),
    sku,
    warehouse_id: encodePublicId('wh', row.warehouse_id),
    sellable: sellableOf(row),
    reorder_point: row.reorder_point,
    reorder_quantity: row.reorder_quantity,
  });
}

type Touched = { reasons: Set<string>; batchId: string | null; cause: string };

/**
 * Collects the stock rows a request changed and, once, emits `stock.updated` per row with the
 * final quantities (BR-F10-65), evaluates the low-stock alert (§8.13) and flags negative on-hand
 * (`stock.negative`, BR-F10-17).
 */
export class StockChangeSet {
  readonly #touched = new Map<string, Touched>();

  constructor(private readonly context: LedgerContext) {}

  async apply(input: MovementInput): Promise<AppliedMovement> {
    const result = await applyMovement(this.context, input);
    this.touch(input.stockId, input.reason, input.batchId);
    // F10.7: arrivals cover backorders (§8.5.4), losses flag over-allocation (§8.5.5).
    const onHandDelta = input.onHandDelta ?? 0;
    if (onHandDelta > 0) await coverBackorders(this.context, result.after);
    if (onHandDelta < 0) await flagOverAllocation(this.context, result.after);
    return result;
  }

  /** A change that is not a movement, e.g. new safety stock, still announces the row. */
  touch(stockId: string, reason: string, batchId?: string): void {
    const entry = this.#touched.get(stockId) ?? {
      reasons: new Set<string>(),
      batchId: null,
      cause: reason,
    };
    entry.reasons.add(reason);
    entry.cause = reason;
    if (batchId !== undefined) entry.batchId = batchId;
    this.#touched.set(stockId, entry);
  }

  async finish(): Promise<void> {
    for (const [stockId, entry] of this.#touched) {
      const found = await db.execute<{
        sku: string | null;
      }>(
        sql`select v.sku::text as sku from stock s join product_variant v on v.id = s.variant_id where s.id = ${stockId}`,
      );
      const sku = found.rows[0]?.sku ?? null;
      let [row] = await db.select().from(schema.stock).where(eq(schema.stock.id, stockId));
      if (!row) continue;
      const sellable = sellableOf(row);
      const evaluated = await evaluateLowStock(row);
      row = evaluated.row;
      const alerted = evaluated.alerted;
      const available = row.quantity_available ?? 0;
      await emit(this.context, 'stock.updated', row.id, {
        stock_id: encodePublicId('stk', row.id),
        variant_id: encodePublicId('var', row.variant_id),
        sku,
        warehouse_id: encodePublicId('wh', row.warehouse_id),
        quantity_on_hand: row.quantity_on_hand,
        quantity_allocated: row.quantity_allocated,
        quantity_reserved: row.quantity_reserved,
        quantity_incoming: row.quantity_incoming,
        quantity_available: available,
        quantity_sellable: sellable,
        reasons: [...entry.reasons],
        batch_id: entry.batchId,
      });
      if (alerted) await emitStockLow(this.context, row, sku);
      if (row.quantity_on_hand < 0) {
        await emit(this.context, 'stock.negative', row.id, {
          stock_id: encodePublicId('stk', row.id),
          variant_id: encodePublicId('var', row.variant_id),
          warehouse_id: encodePublicId('wh', row.warehouse_id),
          quantity_on_hand: row.quantity_on_hand,
          cause_reason: entry.cause,
        });
      }
    }
    // F10.5 §8.12: every channel that serves the warehouse of a changed row recomputes.
    await enqueueForStock([...this.#touched.keys()]);
    this.#touched.clear();
  }
}
