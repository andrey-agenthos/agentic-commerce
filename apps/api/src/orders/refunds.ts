import {
  ApiError,
  assertExpectedVersion,
  orderError,
  paymentError,
  type Refund,
  type RefundCalculation,
  type orderRefundCalculate,
  type orderRefundCancel,
  type orderRefundCreate,
  type orderRefundExecute,
  type orderRefundRecordManual,
  type orderRefundRetry,
  type orderRefundUpdate,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { environmentOf, writeAudit, type EventContext } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { currencyDecimals, formatAmount, parseAmount, toNumeric } from '../payments/money.js';
import { autoCreditNote } from './invoices.js';
import { bundleParents } from './bundles.js';
import { recomputePayment, refundTotals } from './payment-status.js';
import { presentRefund, rfdId } from './present.js';
import type {
  CancellationRefundLine,
  OrderDependencies,
  OrderRefunds,
  RefundableTransaction,
} from './ports.js';
import { loadOrderSettings } from './settings.js';
import {
  emitOrder,
  findOrder,
  notFound,
  ordId,
  orlId,
  pgCode,
  pgConstraint,
  recordEvent,
  txnId,
  uuidOf,
  type OrderRow,
} from './support.js';

// F18 §8.12 refunds (slice F18.9): the calculation (cumulative proportional line shares, shipping,
// fees, adjustment, tax), granted refunds, and their execution: per transaction through F16 for
// the original payment (the refund is pending until every part has a result; F16's results arrive
// through `refundExecutions`, also when they come later), store credit and gift cards through F13
// (ports; not built in F13 yet), or recorded as manual. A succeeded refund counts its units in
// `quantity_refunded`, recomputes the payment figures (§8.3) and emits `order.refunded`.

type LineRow = schema.OrderLineRow;
type RefundRow = schema.OrderRefundRow;
type RefundLineRow = schema.OrderRefundLineRow;
type Method = schema.RefundMethod;
type SplitMode = 'latest_first' | 'proportional' | 'manual';

const units = (value: string | null | undefined) => parseAmount(value ?? '0');
const sum = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);
/** Refunds that still count: not failed, not cancelled. */
const ACTIVE: readonly schema.RefundState[] = ['granted', 'pending', 'succeeded'];

/** `value × num / den`, rounded half up (away from zero) to `places` decimals; 4-decimal units. */
export function ratioOf(value: bigint, num: bigint, den: bigint, places: number): bigint {
  if (den === 0n) return 0n;
  const step = 10n ** BigInt(4 - Math.min(4, places));
  const numerator = value * num;
  const denominator = den * step;
  const negative = numerator < 0n !== denominator < 0n;
  const absN = numerator < 0n ? -numerator : numerator;
  const absD = denominator < 0n ? -denominator : denominator;
  const rounded = ((2n * absN + absD) / (2n * absD)) * step;
  return negative ? -rounded : rounded;
}

/** A line as §8.12.1 sees it: its current total and tax, effective units and what was refunded. */
export type LineRefundState = {
  /** `T`: the line total (after discounts, partial cancellations). */
  total: bigint;
  /** The line tax. */
  tax: bigint;
  /** `n`: quantity − quantity_cancelled. */
  units: number;
  /** `k_prev`: units refunded by earlier (non-cancellation) refunds. */
  refundedUnits: number;
  /** `P`: their amounts. */
  refundedAmount: bigint;
  /** Their tax. */
  refundedTax: bigint;
};

/**
 * §8.12.1 the gross and tax of refunding `k` more units: cumulative proportional shares, the last
 * units take the exact remainder, so all units over any number of refunds sum to `T` (and tax).
 */
export function lineRefundAmount(
  state: LineRefundState,
  k: number,
  places: number,
): { gross: bigint; tax: bigint } {
  const n = BigInt(state.units);
  const prev = BigInt(state.refundedUnits);
  const next = prev + BigInt(k);
  const remaining = state.total - state.refundedAmount;
  if (next === n) return { gross: remaining, tax: state.tax - state.refundedTax };
  const share = (m: bigint) => ratioOf(state.total, m, n, places);
  const step = share(next) - share(prev);
  const gross = step < remaining ? step : remaining;
  const tax = ratioOf(state.tax, next, n, places) - ratioOf(state.tax, prev, n, places);
  return { gross, tax };
}

// ---------------------------------------------------------------------------------------------
// Loading

type RefundWithLines = { refund: RefundRow; lines: RefundLineRow[] };

async function refundsOf(orderId: string, lock = false): Promise<RefundWithLines[]> {
  const query = db
    .select()
    .from(schema.orderRefund)
    .where(eq(schema.orderRefund.order_id, orderId))
    .orderBy(schema.orderRefund.created_at, schema.orderRefund.id);
  const refunds = await (lock ? query.for('update') : query);
  if (refunds.length === 0) return [];
  const lines = await db
    .select()
    .from(schema.orderRefundLine)
    .where(
      sql`${schema.orderRefundLine.refund_id} in (${sql.join(
        refunds.map((refund) => sql`${refund.id}::uuid`),
        sql`, `,
      )})`,
    )
    .orderBy(schema.orderRefundLine.created_at, schema.orderRefundLine.id);
  return refunds.map((refund) => ({
    refund,
    lines: lines.filter((line) => line.refund_id === refund.id),
  }));
}

async function linesOf(orderId: string, lock = false): Promise<LineRow[]> {
  const query = db
    .select()
    .from(schema.orderLine)
    .where(eq(schema.orderLine.order_id, orderId))
    .orderBy(schema.orderLine.sort, schema.orderLine.id);
  return lock ? query.for('update') : query;
}

// ---------------------------------------------------------------------------------------------
// Calculation (§8.12)

export type RefundRequestInput = {
  lines: readonly {
    order_line_id: string;
    quantity: number;
    amount?: string | undefined;
    reason?: string | undefined;
  }[];
  include_shipping: boolean;
  shipping_amount?: string | undefined;
  fees?: string | undefined;
  adjustment_amount?: string | undefined;
  method: Method;
  split_mode: SplitMode;
  allocations?: readonly { transaction_id: string; amount: string }[] | undefined;
  gift_card_target?: 'original' | 'new' | undefined;
};

type ComputedLine = {
  line: LineRow;
  quantity: number;
  gross: bigint;
  tax: bigint;
  overridden: boolean;
  isCancellation: boolean;
  reason: string | null;
  remaining: bigint;
};

type Instrument = {
  type: 'transaction' | 'gift_card' | 'store_credit' | 'manual';
  transactionId: string | null;
  name: string | null;
  amount: bigint;
  available: bigint | null;
};

export type ComputedRefund = {
  places: number;
  lines: ComputedLine[];
  shipping: bigint;
  shippingTax: bigint;
  fees: bigint;
  adjustment: bigint;
  amount: bigint;
  tax: bigint;
  bonus: bigint;
  instruments: Instrument[];
  giftCardTarget: 'original' | 'new' | null;
  caps: { remaining: bigint; shipping: bigint; original: bigint };
  warnings: 'ITEMS_NOT_RETURNED'[];
};

type CalculationOptions = {
  /** Cancellation lines (§8.8): amounts given, `is_cancellation`, not counted as refunded units. */
  cancellation?: readonly CancellationRefundLine[];
  /** Settlement refunds are not capped by what is left of `total_gross`. */
  settlement?: boolean;
  /** Execution of a refund: its own amount is already counted. */
  exclude?: string;
  /** Total requested: the adjustment is set so the parts add up to it (manual record, cancellation). */
  amount?: bigint;
};

function lineStates(
  lines: readonly LineRow[],
  refunds: readonly RefundWithLines[],
  exclude?: string,
): Map<string, LineRefundState> {
  const states = new Map<string, LineRefundState>();
  for (const line of lines) {
    states.set(line.id, {
      total: units(line.total_price_gross_amount),
      tax: units(line.tax_amount),
      units: line.quantity - line.quantity_cancelled,
      refundedUnits: 0,
      refundedAmount: 0n,
      refundedTax: 0n,
    });
  }
  for (const { refund, lines: refundLines } of refunds) {
    if (!ACTIVE.includes(refund.status) || refund.id === exclude) continue;
    for (const refundLine of refundLines) {
      if (refundLine.is_cancellation) continue;
      const state = states.get(refundLine.order_line_id);
      if (!state) continue;
      state.refundedUnits += refundLine.quantity;
      state.refundedAmount += units(refundLine.amount);
      state.refundedTax += units(refundLine.tax_amount);
    }
  }
  return states;
}

const available = (amount: bigint) => ({ available: toNumeric(amount > 0n ? amount : 0n) });

/** §8.12.3 the split over the payment transactions. */
function planTransactions(
  transactions: readonly RefundableTransaction[],
  amount: bigint,
  mode: SplitMode,
  manual: readonly { transaction_id: string; amount: string }[] | undefined,
  places: number,
): Instrument[] {
  const total = sum(transactions.map((t) => t.available));
  if (amount > total) {
    throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount', available(total));
  }
  const instrument = (t: RefundableTransaction, part: bigint): Instrument => ({
    type: 'transaction',
    transactionId: t.transactionId,
    name: t.name,
    amount: part,
    available: t.available,
  });
  if (mode === 'manual') {
    const byId = new Map(transactions.map((t) => [t.transactionId, t]));
    const out: Instrument[] = [];
    for (const [index, entry] of (manual ?? []).entries()) {
      const field = `allocations.${String(index)}.transaction_id`;
      const id = uuidOf('txn', entry.transaction_id);
      const transaction = id === undefined ? undefined : byId.get(id);
      if (!transaction) throw notFound(field);
      const part = parseAmount(entry.amount);
      if (part > transaction.available) {
        throw paymentError(
          'AMOUNT_GREATER_THAN_AVAILABLE',
          `allocations.${String(index)}.amount`,
          available(transaction.available),
        );
      }
      if (part > 0n) out.push(instrument(transaction, part));
    }
    if (sum(out.map((part) => part.amount)) !== amount) {
      throw new ApiError({
        code: 'INVALID',
        field: 'allocations',
        details: { reason: 'allocations_must_equal_amount', amount: toNumeric(amount) },
      });
    }
    return out;
  }
  if (mode === 'proportional' && transactions.length > 1) {
    const shares = transactions.map((t) => ratioOf(amount, t.available, total, places));
    // Largest remainder to the largest payer (capped by what each can return).
    let rest = amount - sum(shares);
    const order = transactions
      .map((t, index) => ({ t, index }))
      .sort((a, b) =>
        a.t.available === b.t.available ? 0 : a.t.available > b.t.available ? -1 : 1,
      );
    for (const { t, index } of order) {
      if (rest === 0n) break;
      const current = shares[index] ?? 0n;
      const next = current + rest;
      const capped = next > t.available ? t.available : next < 0n ? 0n : next;
      rest -= capped - current;
      shares[index] = capped;
    }
    return transactions
      .map((t, index) => instrument(t, shares[index] ?? 0n))
      .filter((part) => part.amount > 0n);
  }
  // latest_first (§8.12.3 default).
  const latest = [...transactions].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const out: Instrument[] = [];
  let left = amount;
  for (const t of latest) {
    if (left <= 0n) break;
    const part = t.available < left ? t.available : left;
    left -= part;
    out.push(instrument(t, part));
  }
  return out;
}

/** §8.12 the refund `input` asks for on `order` (validated, capped, split). */
export async function computeRefund(
  deps: Pick<OrderDependencies, 'payments'>,
  order: OrderRow,
  input: RefundRequestInput,
  options: CalculationOptions = {},
): Promise<ComputedRefund> {
  const places = await currencyDecimals(order.currency);
  const lines = await linesOf(order.id);
  const refunds = await refundsOf(order.id);
  const states = lineStates(lines, refunds, options.exclude);
  const byId = new Map(lines.map((line) => [line.id, line]));
  const parents = bundleParents(lines);
  const computed: ComputedLine[] = [];
  const warnings = new Set<'ITEMS_NOT_RETURNED'>();
  const seen = new Set<string>();

  for (const [index, entry] of input.lines.entries()) {
    const field = `lines.${String(index)}`;
    const id = uuidOf('orl', entry.order_line_id);
    const line = id === undefined ? undefined : byId.get(id);
    if (!line) throw notFound(`${field}.order_line_id`);
    if (seen.has(line.id)) throw invalid(`${field}.order_line_id`, 'duplicate_line');
    seen.add(line.id);
    // The money of a bundle is on its components (§8.4 bundle money contract).
    if (parents.has(line.id)) throw invalid(`${field}.order_line_id`, 'bundle_parent');
    const state = states.get(line.id) as LineRefundState;
    const remaining = state.total - state.refundedAmount;
    const override = entry.amount === undefined ? null : parseAmount(entry.amount);
    let gross: bigint;
    let tax: bigint;
    if (entry.quantity > 0) {
      // BR-F18-60: only fulfilled units are refunded by quantity; the rest is cancelled.
      if (entry.quantity > line.quantity_fulfilled - state.refundedUnits) {
        throw orderError('REFUND_UNFULFILLED_USE_CANCEL', `${field}.quantity`, {
          order_line_id: orlId(line.id),
          refundable: Math.max(0, line.quantity_fulfilled - state.refundedUnits),
        });
      }
      const share = lineRefundAmount(state, entry.quantity, places);
      gross = share.gross;
      tax = share.tax;
      if (state.refundedUnits + entry.quantity > line.quantity_returned) {
        warnings.add('ITEMS_NOT_RETURNED');
      }
    } else {
      if (override === null) throw invalid(`${field}.amount`, 'amount_required_without_quantity');
      gross = override;
      tax = ratioOf(state.tax, override, state.total, places);
    }
    if (override !== null && override !== gross) {
      gross = override;
      tax = ratioOf(state.tax, override, state.total, places);
    }
    if (gross > remaining) {
      throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', `${field}.amount`, available(remaining));
    }
    if (gross <= 0n && entry.quantity === 0) throw invalid(`${field}.amount`, 'not_positive');
    computed.push({
      line,
      quantity: entry.quantity,
      gross,
      tax,
      overridden: override !== null,
      isCancellation: false,
      reason: entry.reason ?? null,
      remaining,
    });
  }
  for (const entry of options.cancellation ?? []) {
    const line = byId.get(entry.orderLineId);
    if (!line) continue;
    const state = states.get(line.id) as LineRefundState;
    computed.push({
      line,
      quantity: entry.quantity,
      gross: entry.amount,
      tax: entry.tax ?? ratioOf(state.tax, entry.amount, state.total, places),
      overridden: false,
      isCancellation: true,
      reason: null,
      remaining: state.total - state.refundedAmount,
    });
  }

  // §8.12.2 shipping, fees, adjustment and the caps.
  const shippingGross = units(order.shipping_gross_amount);
  const active = refunds.filter(
    (row) => ACTIVE.includes(row.refund.status) && row.refund.id !== options.exclude,
  );
  const refundableShipping =
    shippingGross - sum(active.map((row) => units(row.refund.shipping_amount)));
  let shipping = 0n;
  if (input.include_shipping || input.shipping_amount !== undefined) {
    if (refundableShipping <= 0n) {
      throw orderError('SHIPPING_COSTS_ALREADY_GRANTED', 'include_shipping');
    }
    shipping =
      input.shipping_amount === undefined ? refundableShipping : parseAmount(input.shipping_amount);
    if (shipping > refundableShipping) {
      throw paymentError(
        'AMOUNT_GREATER_THAN_AVAILABLE',
        'shipping_amount',
        available(refundableShipping),
      );
    }
  }
  const linesAmount = sum(computed.map((entry) => entry.gross));
  const fees = input.fees === undefined ? 0n : parseAmount(input.fees);
  let adjustment =
    input.adjustment_amount === undefined ? 0n : parseAmount(input.adjustment_amount);
  if (options.amount !== undefined) adjustment = options.amount - linesAmount - shipping + fees;
  const amount = linesAmount + shipping - fees + adjustment;
  if (amount <= 0n) throw invalid('amount', 'not_positive', { amount: toNumeric(amount) });

  const totalGross = units(order.total_gross_amount);
  const remaining =
    totalGross -
    sum(active.filter((row) => !row.refund.is_settlement).map((row) => units(row.refund.amount)));
  if (!options.settlement && amount > remaining) {
    throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount', available(remaining));
  }
  const shippingTax = ratioOf(units(order.shipping_tax_amount), shipping, shippingGross, places);
  const otherTax = ratioOf(units(order.total_tax_amount), adjustment - fees, totalGross, places);
  const tax = sum(computed.map((entry) => entry.tax)) + shippingTax + otherTax;

  // §8.12.3 instruments.
  const transactions = await deps.payments.refundable(order.id);
  const originalAvailable = sum(transactions.map((t) => t.available));
  let instruments: Instrument[];
  let giftCardTarget: 'original' | 'new' | null = null;
  let bonus = 0n;
  switch (input.method) {
    case 'original_payment':
      // BR-F18-63: an order paid by nothing (or only authorized) is voided, not refunded.
      if (units(order.total_charged_amount) <= 0n && originalAvailable === 0n) {
        throw orderError('NOTHING_TO_REFUND', 'method');
      }
      instruments = planTransactions(
        transactions,
        amount,
        input.split_mode,
        input.allocations,
        places,
      );
      break;
    case 'gift_card': {
      const tender =
        units(order.gift_card_tender_amount) -
        sum(
          active
            .filter((row) => row.refund.method === 'gift_card' && row.refund.gift_card_id === null)
            .map((row) => units(row.refund.amount)),
        );
      giftCardTarget = input.gift_card_target ?? (tender > 0n ? 'original' : 'new');
      if (giftCardTarget === 'original' && amount > tender) {
        throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount', available(tender));
      }
      instruments = [
        {
          type: 'gift_card',
          transactionId: null,
          name: null,
          amount,
          available: giftCardTarget === 'original' ? tender : null,
        },
      ];
      break;
    }
    case 'store_credit': {
      if (order.customer_id === null) {
        throw orderError('STORE_CREDIT_REQUIRES_CUSTOMER', 'method');
      }
      const settings = await loadOrderSettings(order.channel_id);
      bonus = ratioOf(
        amount,
        parseAmount(settings.store_credit_bonus_percent),
        100n * 10_000n,
        places,
      );
      instruments = [
        { type: 'store_credit', transactionId: null, name: null, amount, available: null },
      ];
      break;
    }
    case 'manual':
      instruments = [{ type: 'manual', transactionId: null, name: null, amount, available: null }];
      break;
  }

  return {
    places,
    lines: computed,
    shipping,
    shippingTax,
    fees,
    adjustment,
    amount,
    tax,
    bonus,
    instruments,
    giftCardTarget,
    caps: { remaining, shipping: refundableShipping, original: originalAvailable },
    warnings: [...warnings],
  };
}

const invalid = (field: string, reason: string, details: Record<string, unknown> = {}) =>
  new ApiError({ code: 'INVALID', field, details: { reason, ...details } });

export function presentCalculation(order: OrderRow, refund: ComputedRefund): RefundCalculation {
  const m = (value: bigint) => formatAmount(value, refund.places);
  return {
    currency: order.currency,
    lines: refund.lines
      .filter((entry) => !entry.isCancellation)
      .map((entry) => ({
        order_line_id: orlId(entry.line.id),
        quantity: entry.quantity,
        amount: m(entry.gross),
        net: m(entry.gross - entry.tax),
        tax: m(entry.tax),
        is_amount_overridden: entry.overridden,
        remaining: m(entry.remaining),
      })),
    shipping: m(refund.shipping),
    fees: m(refund.fees),
    adjustment: m(refund.adjustment),
    amount: m(refund.amount),
    net: m(refund.amount - refund.tax),
    tax: m(refund.tax),
    store_credit_bonus: m(refund.bonus),
    allocations: refund.instruments.map((instrument) => ({
      instrument: {
        type: instrument.type,
        transaction_id: instrument.transactionId ? txnId(instrument.transactionId) : null,
        name: instrument.name,
      },
      amount: m(instrument.amount),
      available: instrument.available === null ? null : m(instrument.available),
    })),
    caps: {
      remaining_refundable: m(refund.caps.remaining > 0n ? refund.caps.remaining : 0n),
      refundable_shipping: m(refund.caps.shipping > 0n ? refund.caps.shipping : 0n),
      original_payment_available: m(refund.caps.original),
    },
    warnings: refund.warnings,
  };
}

// ---------------------------------------------------------------------------------------------
// Persistence and lifecycle

export type RefundFields = {
  method: Method;
  reason: string | null;
  reasonCode: schema.RefundReasonCode;
  reasonCustomerVisible: boolean;
  notifyCustomer: boolean;
  manualReference: string | null;
  idempotencyKey: string | null;
  settlement: boolean;
  /** F18.11: the return the refund resolves (`reason_code = return`). */
  returnId?: string | null;
  /** F18.10: the order edit whose balance the refund gives back. */
  editId?: string | null;
};

async function insertRefund(
  context: EventContext,
  order: OrderRow,
  computed: ComputedRefund,
  fields: RefundFields,
): Promise<RefundRow> {
  const actor = context.principal.actor;
  const [row] = await db
    .insert(schema.orderRefund)
    .values({
      environment_id: order.environment_id,
      order_id: order.id,
      status: 'granted',
      method: fields.method,
      currency: order.currency,
      lines_amount: toNumeric(sum(computed.lines.map((entry) => entry.gross))),
      shipping_amount: toNumeric(computed.shipping),
      fees_amount: toNumeric(-computed.fees),
      adjustment_amount: toNumeric(computed.adjustment),
      amount: toNumeric(computed.amount),
      amount_net: toNumeric(computed.amount - computed.tax),
      tax_amount: toNumeric(computed.tax),
      store_credit_bonus_amount: toNumeric(computed.bonus),
      is_settlement: fields.settlement,
      reason: fields.reason,
      reason_code: fields.reasonCode,
      reason_customer_visible: fields.reasonCustomerVisible,
      return_id: fields.returnId ?? null,
      edit_id: fields.editId ?? null,
      transaction_id:
        computed.instruments.find((instrument) => instrument.transactionId)?.transactionId ?? null,
      // Planned split; replaced by what F16 holds once executed.
      transaction_allocations: computed.instruments
        .filter((instrument) => instrument.transactionId)
        .map((instrument) => ({
          transaction_id: instrument.transactionId as string,
          amount: toNumeric(instrument.amount),
          status: 'pending' as const,
        })),
      manual_reference: fields.manualReference,
      notify_customer: fields.notifyCustomer,
      idempotency_key: fields.idempotencyKey,
      created_by_type: actor.type as RefundRow['created_by_type'],
      created_by_id: actor.id,
      updated_by_type: actor.type as RefundRow['created_by_type'],
      updated_by_id: actor.id,
      metadata: computed.giftCardTarget ? { gift_card_target: computed.giftCardTarget } : {},
    })
    .returning();
  const refund = row as RefundRow;
  if (computed.lines.length > 0) {
    await db.insert(schema.orderRefundLine).values(
      computed.lines.map((entry) => ({
        environment_id: order.environment_id,
        refund_id: refund.id,
        order_line_id: entry.line.id,
        quantity: entry.quantity,
        amount: toNumeric(entry.gross),
        amount_net: toNumeric(entry.gross - entry.tax),
        tax_amount: toNumeric(entry.tax),
        is_amount_overridden: entry.overridden,
        is_cancellation: entry.isCancellation,
        reason: entry.reason,
      })),
    );
  }
  return refund;
}

async function refundLines(refundId: string): Promise<RefundLineRow[]> {
  return db
    .select()
    .from(schema.orderRefundLine)
    .where(eq(schema.orderRefundLine.refund_id, refundId))
    .orderBy(schema.orderRefundLine.created_at, schema.orderRefundLine.id);
}

async function lockRefund(id: string): Promise<RefundRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.orderRefund)
    .where(eq(schema.orderRefund.id, id))
    .for('update');
  return row;
}

async function orderRow(id: string): Promise<OrderRow> {
  const [row] = await db.select().from(schema.salesOrder).where(eq(schema.salesOrder.id, id));
  return row as OrderRow;
}

/** Emits an `order.refund.*` event with the refund snapshot. */
async function emitRefund(
  context: EventContext,
  type: string,
  order: OrderRow,
  refund: RefundRow,
): Promise<Refund> {
  const places = await currencyDecimals(refund.currency);
  const view = presentRefund(refund, await refundLines(refund.id), places);
  await emitOrder(
    context,
    type,
    order.id,
    { refund: view, order: { id: ordId(order.id), number: order.number } },
    { channelId: order.channel_id, isTest: order.is_test },
  );
  return view;
}

async function updateRefund(
  context: EventContext,
  id: string,
  fields: Partial<typeof schema.orderRefund.$inferInsert>,
  now: Date,
): Promise<RefundRow> {
  const [row] = await db
    .update(schema.orderRefund)
    .set({
      ...fields,
      updated_at: now,
      updated_by_type: context.principal.actor.type as RefundRow['updated_by_type'],
      updated_by_id: context.principal.actor.id,
      version: sql`${schema.orderRefund.version} + 1`,
    })
    .where(eq(schema.orderRefund.id, id))
    .returning();
  return row as RefundRow;
}

type LifecycleDeps = Pick<OrderDependencies, 'payments' | 'now'>;

/**
 * §8.12.4 `on r → succeeded`: units counted as refunded, payment figures recomputed (§8.3), the
 * timeline entry, the automatic credit note (F18.13) and `order.refunded`. Notifications (F19),
 * digital link revocation (F07) and gift card deactivation (F13) follow with their slices.
 */
async function succeed(deps: LifecycleDeps, context: EventContext, refund: RefundRow) {
  const lines = await refundLines(refund.id);
  for (const line of lines) {
    if (line.is_cancellation || line.quantity === 0) continue;
    await db
      .update(schema.orderLine)
      .set({
        quantity_refunded: sql`${schema.orderLine.quantity_refunded} + ${line.quantity}`,
        updated_at: deps.now(),
      })
      .where(eq(schema.orderLine.id, line.order_line_id));
  }
  const before = await orderRow(refund.order_id);
  await recordEvent(context, before, 'refund_succeeded', {
    refund_id: refund.id,
    is_customer_visible: refund.reason_customer_visible,
    data: { amount: refund.amount, method: refund.method, reason_code: refund.reason_code },
  });
  const order = (await recomputePayment(deps, context, refund.order_id))?.order ?? before;
  // BR-F18-69 `credit_note_on_refund = auto` (F18.13).
  await autoCreditNote(deps, refund, order, context);
  const places = await currencyDecimals(refund.currency);
  const view = presentRefund(refund, lines, places);
  const totals = await refundTotals(order.id);
  await emitOrder(
    context,
    'order.refunded',
    order.id,
    {
      refund: view,
      is_full: order.refund_status === 'full',
      amount: view.amount,
      method: refund.method,
      lines: view.lines,
      totals: {
        total_gross: formatAmount(units(order.total_gross_amount), places),
        total_refunded: formatAmount(totals.refunded, places),
      },
      order: { id: ordId(order.id), number: order.number },
    },
    { channelId: order.channel_id, isTest: order.is_test },
  );
}

/**
 * Brings an original-payment refund in line with what F16 holds for it (§8.12.4 "on F16 refund
 * event"): the allocations, and the status: pending while a part has no result, succeeded once the
 * succeeded parts cover the amount, failed when a part failed and nothing is pending. Idempotent.
 */
export async function reconcileRefund(
  deps: LifecycleDeps,
  context: EventContext,
  refundId: string,
): Promise<RefundRow | null> {
  const refund = await lockRefund(refundId);
  if (!refund) return null;
  if (refund.method !== 'original_payment') return refund;
  if (refund.status === 'succeeded' || refund.status === 'cancelled') return refund;
  const executions = await deps.payments.refundExecutions(refund.id);
  if (executions.length === 0) return refund;
  const succeeded = sum(executions.filter((e) => e.status === 'succeeded').map((e) => e.amount));
  const pending = sum(executions.filter((e) => e.status === 'pending').map((e) => e.amount));
  const failed = executions.filter((e) => e.status === 'failed');
  let status: schema.RefundState;
  if (pending > 0n) status = 'pending';
  else if (succeeded >= units(refund.amount)) status = 'succeeded';
  else if (failed.length > 0) status = 'failed';
  else status = refund.status === 'granted' ? 'pending' : refund.status;
  const allocations = executions.map((execution) => ({
    transaction_id: execution.transactionId,
    amount: toNumeric(execution.amount),
    status: execution.status,
    psp_reference: execution.pspReference,
    transaction_event_id: execution.requestEventId,
    failure_reason: execution.failureReason,
  }));
  const same =
    status === refund.status &&
    JSON.stringify(allocations) === JSON.stringify(refund.transaction_allocations);
  if (same) return refund;
  const now = deps.now();
  const done = status === 'succeeded' || status === 'failed';
  const updated = await updateRefund(
    context,
    refund.id,
    {
      status,
      transaction_allocations: allocations,
      transaction_id: executions[0]?.transactionId ?? refund.transaction_id,
      requested_at: refund.requested_at ?? now,
      completed_at: done ? now : null,
      failure_reason:
        status === 'failed'
          ? (failed.find((e) => e.failureReason)?.failureReason ?? 'refund_failed').slice(0, 1000)
          : null,
    },
    now,
  );
  if (status === refund.status) return updated;
  const order = await orderRow(refund.order_id);
  if (status === 'succeeded') await succeed(deps, context, updated);
  else if (status === 'failed') {
    await recordEvent(context, order, 'refund_failed', {
      refund_id: refund.id,
      data: { amount: refund.amount, failure_reason: updated.failure_reason },
    });
    await emitRefund(context, 'order.refund.failed', order, updated);
  }
  return updated;
}

/** Reconciles the open original-payment refunds of an order (F16 called back). */
export async function reconcileOrderRefunds(
  deps: LifecycleDeps,
  context: EventContext,
  orderId: string,
): Promise<void> {
  const open = await db
    .select({ id: schema.orderRefund.id })
    .from(schema.orderRefund)
    .where(
      and(
        eq(schema.orderRefund.order_id, orderId),
        eq(schema.orderRefund.method, 'original_payment'),
        sql`${schema.orderRefund.status} in ('granted', 'pending', 'failed')`,
      ),
    )
    .orderBy(schema.orderRefund.created_at);
  for (const { id } of open) await reconcileRefund(deps, context, id);
}

type ExecuteDeps = Pick<OrderDependencies, 'payments' | 'now' | 'credits'>;

/** §8.12.4 `execute(r)` for a granted (or, `retry`, failed) refund on the locked order. */
async function executeRefund(
  deps: ExecuteDeps,
  context: EventContext,
  order: OrderRow,
  refund: RefundRow,
): Promise<RefundRow> {
  const now = deps.now();
  const amount = units(refund.amount);
  if (refund.method === 'original_payment') {
    const executions = await deps.payments.refundExecutions(refund.id);
    const covered = sum(
      executions.filter((e) => e.status !== 'failed').map((execution) => execution.amount),
    );
    const left = amount - covered;
    let plan: { transactionId: string; amount: bigint }[] = [];
    if (left > 0n) {
      const transactions = await deps.payments.refundable(order.id);
      const byId = new Map(transactions.map((t) => [t.transactionId, t]));
      const planned = refund.transaction_allocations.filter(
        (allocation) => !allocation.transaction_event_id,
      );
      const fits =
        executions.length === 0 &&
        planned.length > 0 &&
        sum(planned.map((p) => units(p.amount))) === left &&
        planned.every((p) => units(p.amount) <= (byId.get(p.transaction_id)?.available ?? 0n));
      plan = fits
        ? planned.map((p) => ({ transactionId: p.transaction_id, amount: units(p.amount) }))
        : planTransactions(transactions, left, 'latest_first', undefined, 4).map((part) => ({
            transactionId: part.transactionId as string,
            amount: part.amount,
          }));
    }
    let current = await updateRefund(
      context,
      refund.id,
      { status: 'pending', requested_at: refund.requested_at ?? now, completed_at: null },
      now,
    );
    await recordEvent(context, order, 'refund_requested', {
      refund_id: refund.id,
      data: {
        amount: refund.amount,
        method: refund.method,
        transactions: plan.map((part) => ({
          transaction_id: txnId(part.transactionId),
          amount: toNumeric(part.amount),
        })),
      },
    });
    await emitRefund(context, 'order.refund.requested', order, current);
    for (const part of plan) {
      await deps.payments.refund(context, {
        transactionId: part.transactionId,
        amount: part.amount,
        orderRefundId: refund.id,
        reason: refund.reason,
      });
    }
    current = (await reconcileRefund(deps, context, refund.id)) ?? current;
    return current;
  }

  // Store credit, gift card and manual: synchronous, `pending` is transient (§7.4).
  const fields: Partial<typeof schema.orderRefund.$inferInsert> = {
    status: 'succeeded',
    requested_at: refund.requested_at ?? now,
    completed_at: now,
    failure_reason: null,
  };
  if (refund.method === 'store_credit') {
    if (order.customer_id === null) throw orderError('STORE_CREDIT_REQUIRES_CUSTOMER', 'method');
    const credited = await deps.credits.creditStoreCredit(context, {
      orderId: order.id,
      orderRefundId: refund.id,
      customerId: order.customer_id,
      currency: refund.currency,
      amount: amount + units(refund.store_credit_bonus_amount),
      source: refund.return_id ? 'return_resolution' : 'refund',
    });
    fields.store_credit_transaction_id = credited.transactionId;
  } else if (refund.method === 'gift_card') {
    const target = refund.metadata['gift_card_target'] === 'original' ? 'original' : 'new';
    const card = await deps.credits.refundToGiftCard(context, {
      orderId: order.id,
      orderRefundId: refund.id,
      currency: refund.currency,
      amount,
      target,
      customerId: order.customer_id,
      email: order.customer_email,
    });
    fields.gift_card_id = card.giftCardId;
  }
  const updated = await updateRefund(context, refund.id, fields, now);
  await recordEvent(context, order, 'refund_requested', {
    refund_id: refund.id,
    data: { amount: refund.amount, method: refund.method },
  });
  await emitRefund(context, 'order.refund.requested', order, updated);
  if (refund.method === 'store_credit') {
    await recordEvent(context, order, 'store_credit_issued', {
      refund_id: refund.id,
      data: { amount: toNumeric(amount + units(refund.store_credit_bonus_amount)) },
    });
  } else if (refund.method === 'gift_card') {
    await recordEvent(context, order, 'gift_card_refund_issued', {
      refund_id: refund.id,
      data: { amount: refund.amount, target: refund.metadata['gift_card_target'] ?? 'new' },
    });
  }
  await succeed(deps, context, updated);
  return updated;
}

/** Grants a refund (timeline, `order.refund.granted`) and executes it when asked. */
export async function grant(
  deps: ExecuteDeps,
  context: EventContext,
  order: OrderRow,
  computed: ComputedRefund,
  fields: RefundFields,
  execute: boolean,
): Promise<RefundRow> {
  const refund = await insertRefund(context, order, computed, fields);
  await recordEvent(context, order, 'refund_granted', {
    refund_id: refund.id,
    is_customer_visible: refund.reason_customer_visible,
    data: {
      amount: refund.amount,
      method: refund.method,
      reason_code: refund.reason_code,
      ...(refund.reason ? { reason: refund.reason } : {}),
    },
  });
  await emitRefund(context, 'order.refund.granted', order, refund);
  const done = execute ? await executeRefund(deps, context, order, refund) : refund;
  await recomputePayment(deps, context, order.id);
  return done;
}

// ---------------------------------------------------------------------------------------------
// The F18.5 port: cancellation refunds (§8.8)

export class RefundService implements OrderRefunds {
  constructor(private readonly deps: ExecuteDeps) {}

  /**
   * A cancellation refund of `amount`: to the original payment up to what the providers can
   * return; what they cannot (offline payments) is granted as a manual refund for staff to record.
   */
  async grantCancellationRefund(
    context: EventContext,
    order: OrderRow,
    refund: {
      amount: bigint;
      execute: boolean;
      lines: readonly CancellationRefundLine[];
      settlement?: boolean;
      /** F18.10: an order edit's balance (`reason_code = order_edit`, `edit_id`). */
      edit?: { id: string; reason: string | null; notifyCustomer: boolean };
    },
  ): Promise<{ refundId: string } | null> {
    if (refund.amount <= 0n) return null;
    const transactions = await this.deps.payments.refundable(order.id);
    const online = sum(transactions.map((t) => t.available));
    const toOriginal = refund.amount < online ? refund.amount : online;
    const fields: RefundFields = {
      method: 'original_payment',
      reason: refund.edit?.reason ?? null,
      reasonCode: refund.edit ? 'order_edit' : 'cancellation',
      reasonCustomerVisible: false,
      notifyCustomer: refund.edit?.notifyCustomer ?? true,
      manualReference: null,
      idempotencyKey: null,
      settlement: refund.settlement ?? false,
      editId: refund.edit?.id ?? null,
    };
    const base: RefundRequestInput = {
      lines: [],
      include_shipping: false,
      method: 'original_payment',
      split_mode: 'latest_first',
    };
    let first: RefundRow | null = null;
    // The lines go with the first refund; the second carries the rest as an adjustment.
    if (toOriginal > 0n) {
      const computed = await computeRefund(this.deps, order, base, {
        cancellation: refund.lines,
        settlement: true,
        amount: toOriginal,
      });
      first = await grant(this.deps, context, order, computed, fields, refund.execute);
    }
    const rest = refund.amount - toOriginal;
    if (rest > 0n) {
      const computed = await computeRefund(
        this.deps,
        order,
        { ...base, method: 'manual' },
        { cancellation: first ? [] : refund.lines, settlement: true, amount: rest },
      );
      const manual = await grant(
        this.deps,
        context,
        order,
        computed,
        { ...fields, method: 'manual' },
        false,
      );
      first ??= manual;
    }
    return first ? { refundId: first.id } : null;
  }
}

// ---------------------------------------------------------------------------------------------
// §9.7 operations

/** BR-F18-66 / §11: store credit and gift card refunds need the F13 permission too. */
export function requireMethodPermission(context: OperationContext, method: Method): void {
  const needed =
    method === 'store_credit'
      ? 'store_credit:write'
      : method === 'gift_card'
        ? 'gift_cards:write'
        : null;
  if (needed === null || context.principal.permissions.has(needed)) return;
  throw new ApiError({
    code: 'PERMISSION_DENIED',
    field: 'method',
    details: { required: [needed] },
  });
}

const stateTransition = (refund: RefundRow, to: string) =>
  new ApiError({ code: 'STATE_TRANSITION', field: 'id', details: { from: refund.status, to } });

export function refundHandlers(deps: OrderDependencies) {
  const present = async (refund: RefundRow): Promise<Refund> =>
    presentRefund(refund, await refundLines(refund.id), await currencyDecimals(refund.currency));

  /** The refund `ref` with its order locked (channel guard through the order). */
  const findRefund = async (context: OperationContext, ref: string) => {
    const environment = environmentOf(context);
    const id = uuidOf('rfd', ref);
    const [row] =
      id === undefined
        ? []
        : await db
            .select({ order_id: schema.orderRefund.order_id })
            .from(schema.orderRefund)
            .where(eq(schema.orderRefund.id, id));
    if (!row || id === undefined) throw notFound('id');
    const order = await findOrder(deps, context, environment.id, ordId(row.order_id), {
      lock: true,
    });
    const refund = (await lockRefund(id)) as RefundRow;
    return { order, refund };
  };

  const audit = (
    context: OperationContext,
    operation: string,
    refund: RefundRow,
    extra: { before?: unknown; context?: Record<string, unknown> } = {},
  ) =>
    writeAudit(deps.audit, context, {
      operation,
      action:
        operation.endsWith('.create') || operation.endsWith('.record_manual') ? 'create' : 'update',
      resource: { type: 'order_refund', id: refund.id, display: rfdId(refund.id) },
      after: { status: refund.status, amount: refund.amount, method: refund.method },
      ...(extra.before ? { before: extra.before } : {}),
      context: { order_id: refund.order_id, ...extra.context },
    });

  /** `require_refund_reason`: manual and goodwill refunds need a reason (§5.14). */
  const requireReason = async (
    order: OrderRow,
    method: Method,
    reasonCode: string,
    reason: string | undefined | null,
  ) => {
    if (method !== 'manual' && reasonCode !== 'goodwill') return;
    if (reason && reason.trim().length > 0) return;
    const settings = await loadOrderSettings(order.channel_id);
    if (settings.require_refund_reason) throw invalid('reason', 'required');
  };

  return {
    calculate: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.order_id, {
        field: 'order_id',
      });
      return presentCalculation(order, await computeRefund(deps, order, input));
    }) satisfies OperationHandler<typeof orderRefundCalculate>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      requireMethodPermission(context, input.method);
      const order = await findOrder(deps, context, environment.id, input.order_id, {
        field: 'order_id',
        lock: true,
      });
      if (input.idempotency_key) {
        const [existing] = await db
          .select()
          .from(schema.orderRefund)
          .where(eq(schema.orderRefund.idempotency_key, input.idempotency_key));
        if (existing) {
          if (existing.order_id !== order.id) {
            throw new ApiError({ code: 'UNIQUE', field: 'idempotency_key' });
          }
          return present(existing);
        }
      }
      await requireReason(order, input.method, input.reason_code, input.reason);
      const computed = await computeRefund(deps, order, input);
      let refund: RefundRow;
      try {
        refund = await grant(
          deps,
          context,
          order,
          computed,
          {
            method: input.method,
            reason: input.reason ?? null,
            reasonCode: input.reason_code,
            reasonCustomerVisible: input.reason_customer_visible,
            notifyCustomer: input.notify_customer,
            manualReference: input.manual_reference ?? null,
            idempotencyKey: input.idempotency_key ?? null,
            settlement: false,
          },
          input.execute,
        );
      } catch (error) {
        if (pgCode(error) === '23505' && pgConstraint(error) === 'ux_rfd_idempotency') {
          throw new ApiError({ code: 'UNIQUE', field: 'idempotency_key' });
        }
        throw error;
      }
      const current = (await lockRefund(refund.id)) ?? refund;
      await audit(context, 'order_refund.create', current, {
        context: { execute: input.execute },
      });
      return present(current);
    }) satisfies OperationHandler<typeof orderRefundCreate>,

    update: (async (input, context) => {
      const { order, refund } = await findRefund(context, input.id);
      assertExpectedVersion(refund.version, input.expected_version);
      if (refund.status !== 'granted') throw stateTransition(refund, 'granted');
      const fields: Partial<typeof schema.orderRefund.$inferInsert> = {};
      const changes: Record<string, [unknown, unknown]> = {};
      const set = <K extends keyof RefundRow>(key: K, value: RefundRow[K]) => {
        if (refund[key] === value) return;
        (fields as Record<string, unknown>)[key] = value;
        changes[key] = [refund[key], value];
      };
      if (input.reason !== undefined) set('reason', input.reason);
      if (input.reason_code !== undefined) set('reason_code', input.reason_code);
      if (input.reason_customer_visible !== undefined) {
        set('reason_customer_visible', input.reason_customer_visible);
      }
      if (input.notify_customer !== undefined) set('notify_customer', input.notify_customer);
      if (input.manual_reference !== undefined) set('manual_reference', input.manual_reference);
      if (Object.keys(fields).length === 0) return present(refund);
      const updated = await updateRefund(context, refund.id, fields, deps.now());
      await recordEvent(context, order, 'refund_updated', {
        refund_id: refund.id,
        data: { changes: Object.keys(changes) },
      });
      await emitRefund(context, 'order.refund.updated', order, updated);
      await audit(context, 'order_refund.update', updated, { before: refund });
      return present(updated);
    }) satisfies OperationHandler<typeof orderRefundUpdate>,

    execute: (async (input, context) => {
      const { order, refund } = await findRefund(context, input.id);
      if (refund.status !== 'granted') throw stateTransition(refund, 'pending');
      requireMethodPermission(context, refund.method);
      const executed = await executeRefund(deps, context, order, refund);
      await recomputePayment(deps, context, order.id);
      await audit(context, 'order_refund.execute', executed);
      return present(executed);
    }) satisfies OperationHandler<typeof orderRefundExecute>,

    retry: (async (input, context) => {
      const { order, refund } = await findRefund(context, input.id);
      if (refund.status !== 'failed') throw stateTransition(refund, 'pending');
      let target = refund;
      if (input.reroute_failed_to) {
        requireMethodPermission(context, input.reroute_failed_to);
        const succeeded = refund.transaction_allocations.some((a) => a.status === 'succeeded');
        if (succeeded) throw invalid('reroute_failed_to', 'partially_succeeded');
        if (input.reroute_failed_to === 'store_credit' && order.customer_id === null) {
          throw orderError('STORE_CREDIT_REQUIRES_CUSTOMER', 'reroute_failed_to');
        }
        target = await updateRefund(
          context,
          refund.id,
          {
            method: input.reroute_failed_to,
            transaction_id: null,
            metadata: {
              ...refund.metadata,
              rerouted_from: refund.method,
              ...(input.reroute_failed_to === 'gift_card' ? { gift_card_target: 'new' } : {}),
            },
          },
          deps.now(),
        );
      }
      const executed = await executeRefund(deps, context, order, target);
      await recomputePayment(deps, context, order.id);
      await audit(context, 'order_refund.retry', executed, {
        context: input.reroute_failed_to ? { reroute_failed_to: input.reroute_failed_to } : {},
      });
      return present(executed);
    }) satisfies OperationHandler<typeof orderRefundRetry>,

    cancel: (async (input, context) => {
      const { order, refund } = await findRefund(context, input.id);
      if (refund.status !== 'granted' && refund.status !== 'failed') {
        throw stateTransition(refund, 'cancelled');
      }
      const updated = await updateRefund(
        context,
        refund.id,
        { status: 'cancelled', completed_at: deps.now() },
        deps.now(),
      );
      await recordEvent(context, order, 'refund_cancelled', {
        refund_id: refund.id,
        data: { amount: refund.amount, from: refund.status },
      });
      await emitRefund(context, 'order.refund.cancelled', order, updated);
      await recomputePayment(deps, context, order.id);
      await audit(context, 'order_refund.cancel', updated, { before: { status: refund.status } });
      return present(updated);
    }) satisfies OperationHandler<typeof orderRefundCancel>,

    recordManual: (async (input, context) => {
      const environment = environmentOf(context);
      const order = await findOrder(deps, context, environment.id, input.order_id, {
        field: 'order_id',
        lock: true,
      });
      await requireReason(order, 'manual', input.reason_code, input.reason);
      const computed = await computeRefund(
        deps,
        order,
        {
          lines: input.lines,
          include_shipping: input.include_shipping,
          method: 'manual',
          split_mode: 'latest_first',
        },
        { amount: parseAmount(input.amount) },
      );
      const refund = await grant(
        deps,
        context,
        order,
        computed,
        {
          method: 'manual',
          reason: input.reason ?? null,
          reasonCode: input.reason_code,
          reasonCustomerVisible: input.reason_customer_visible,
          notifyCustomer: input.notify_customer,
          manualReference: input.manual_reference,
          idempotencyKey: null,
          settlement: false,
        },
        true,
      );
      await audit(context, 'order_refund.record_manual', refund);
      return present(refund);
    }) satisfies OperationHandler<typeof orderRefundRecordManual>,
  };
}
