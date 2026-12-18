import { db, eq, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { maxOf, parseAmount, toNumeric } from '../payments/money.js';
import { autoIssueInvoice } from './invoices.js';
import type { OrderDependencies, OrderPaymentFacts } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { loadOrderSettings } from './settings.js';
import { recomputeStatus } from './status.js';
import { emitOrder, recordEvent, type OrderRow } from './support.js';

// F18 §8.3 payment aggregation and §8.5 auto-confirmation (slice F18.3). The order caches what F16
// knows about its transactions (charged, authorized) and derives the charge basis, the amount due
// and the orthogonal statuses (§7.7). F16 calls back after every transaction recompute
// (`order.on_payment_status_changed`, payment-bridge.ts); F18's own mutations recompute too. F18.9
// adds the refund figures (`order_refund`).

export type PaymentFigures = {
  chargeBasis: bigint;
  amountDue: bigint;
  chargeStatus: schema.OrderChargeStatus;
  authorizeStatus: schema.OrderAuthorizeStatus;
  refundStatus: OrderRow['refund_status'];
};

const units = (value: string | null | undefined) => parseAmount(value ?? '0');

/**
 * §8.3 refund figures of an order: Σ succeeded, pending and granted amounts, and
 * `refunded_to_original` (succeeded parts of original-payment refunds that do not settle value
 * already removed from the totals).
 */
export type RefundTotals = {
  refunded: bigint;
  pending: bigint;
  granted: bigint;
  refundedToOriginal: bigint;
  /** Σ succeeded settlement refunds (partial cancellations, edits). */
  settled: bigint;
};

export async function refundTotals(orderId: string): Promise<RefundTotals> {
  const found = await db.execute<{
    refunded: string;
    pending: string;
    granted: string;
    settled: string;
    to_original: string;
  }>(sql`
    select
      coalesce(sum(amount) filter (where status = 'succeeded'), 0)::text as refunded,
      coalesce(sum(amount) filter (where status = 'pending'), 0)::text as pending,
      coalesce(sum(amount) filter (where status in ('granted', 'pending', 'succeeded')), 0)::text as granted,
      coalesce(sum(amount) filter (where status = 'succeeded' and is_settlement), 0)::text as settled,
      coalesce((
        select sum((a ->> 'amount')::numeric) from order_refund r,
          jsonb_array_elements(r.transaction_allocations) a
        where r.order_id = ${orderId} and r.method = 'original_payment' and not r.is_settlement
          and a ->> 'status' = 'succeeded'
      ), 0)::text as to_original
    from order_refund where order_id = ${orderId}`);
  const row = found.rows[0];
  return {
    refunded: units(row?.refunded),
    pending: units(row?.pending),
    granted: units(row?.granted),
    settled: units(row?.settled),
    refundedToOriginal: units(row?.to_original),
  };
}

const NO_REFUNDS: RefundTotals = {
  refunded: 0n,
  pending: 0n,
  granted: 0n,
  refundedToOriginal: 0n,
  settled: 0n,
};

/**
 * §8.3 charge basis: what payments must cover; 0 once the order is cancelled or expired.
 * `refundedToOriginal` (F18.9) lowers it: money returned to the payer is no longer owed.
 */
export function chargeBasisOf(order: OrderRow, refundedToOriginal = 0n): bigint {
  if (order.status === 'cancelled' || order.status === 'expired') return 0n;
  const tenders =
    units(order.gift_card_tender_amount) +
    units(order.store_credit_tender_amount) +
    units(order.exchange_credit_tender_amount);
  return maxOf(0n, units(order.total_gross_amount) - tenders - refundedToOriginal);
}

/** §8.3 statuses from the charge basis and the F16 figures (pure). */
export function paymentFigures(
  order: OrderRow,
  facts: Pick<OrderPaymentFacts, 'charged' | 'authorized'>,
  refunds: RefundTotals = NO_REFUNDS,
): PaymentFigures {
  const basis = chargeBasisOf(order, refunds.refundedToOriginal);
  const charged = facts.charged;
  let chargeStatus: schema.OrderChargeStatus;
  if (charged > basis) chargeStatus = 'overcharged';
  else if (charged === basis) chargeStatus = 'full';
  else if (charged === 0n) chargeStatus = 'none';
  else chargeStatus = 'partial';
  const covered = facts.authorized + charged;
  let authorizeStatus: schema.OrderAuthorizeStatus;
  if (basis === 0n || covered >= basis) authorizeStatus = 'full';
  else if (covered > 0n) authorizeStatus = 'partial';
  else authorizeStatus = 'none';
  // Settlement refunds returned value that already left `total_gross` (partial cancellation).
  const refunded = refunds.refunded;
  const refundStatus =
    refunded === 0n
      ? 'none'
      : refunded >= units(order.total_gross_amount) + refunds.settled
        ? 'full'
        : 'partial';
  return {
    chargeBasis: basis,
    amountDue: basis - charged,
    chargeStatus,
    authorizeStatus,
    refundStatus,
  };
}

const PAYMENT_FIELDS = [
  'total_charged_amount',
  'total_authorized_amount',
  'charge_basis_amount',
  'amount_due',
  'charge_status',
  'authorize_status',
  'refund_status',
  'payment_method_summary',
  'total_refunded_amount',
  'total_refund_pending_amount',
  'total_granted_refund_amount',
] as const;

/** The timeline entries that explain a change of the F16 figures (§5.4.1 payment group). */
function paymentEvents(
  before: OrderRow,
  facts: OrderPaymentFacts,
): { type: schema.OrderEventType; amount: bigint }[] {
  const charged = facts.charged - units(before.total_charged_amount);
  const authorized = facts.authorized - units(before.total_authorized_amount);
  const out: { type: schema.OrderEventType; amount: bigint }[] = [];
  if (charged > 0n) out.push({ type: 'payment_charged', amount: charged });
  if (charged < 0n) out.push({ type: 'payment_refunded', amount: -charged });
  if (authorized > 0n && charged <= 0n)
    out.push({ type: 'payment_authorized', amount: authorized });
  if (authorized < 0n && charged === 0n) out.push({ type: 'payment_voided', amount: -authorized });
  return out;
}

export type RecomputeResult = { order: OrderRow; changed: boolean };

/**
 * §8.3 `recompute_payment` on the locked order: caches the F16 figures, derives the statuses,
 * writes the timeline, emits `order.paid` once (BR-F18-13) and `order.updated` with the changes,
 * then runs auto-confirmation (§8.5). Idempotent: no change, no write. Null: no such order.
 */
export async function recomputePayment(
  deps: Pick<OrderDependencies, 'payments' | 'now'>,
  context: EventContext,
  orderId: string,
): Promise<RecomputeResult | null> {
  const [locked] = await db
    .select()
    .from(schema.salesOrder)
    .where(eq(schema.salesOrder.id, orderId))
    .for('update');
  // F16 may report transactions of an order F18 does not know (tests with fake targets).
  if (!locked) return null;
  if (locked.status === 'draft') return { order: locked, changed: false };
  const summary = await deps.payments.summary(orderId);
  const facts: OrderPaymentFacts = summary ?? {
    charged: units(locked.total_charged_amount),
    authorized: units(locked.total_authorized_amount),
    methodSummary: locked.payment_method_summary,
  };
  const refunds = await refundTotals(orderId);
  const figures = paymentFigures(locked, facts, refunds);
  const next = {
    total_charged_amount: toNumeric(facts.charged),
    total_authorized_amount: toNumeric(facts.authorized),
    charge_basis_amount: toNumeric(figures.chargeBasis),
    amount_due: toNumeric(figures.amountDue),
    charge_status: figures.chargeStatus,
    authorize_status: figures.authorizeStatus,
    refund_status: figures.refundStatus,
    payment_method_summary: facts.methodSummary ?? locked.payment_method_summary,
    total_refunded_amount: toNumeric(refunds.refunded),
    total_refund_pending_amount: toNumeric(refunds.pending),
    total_granted_refund_amount: toNumeric(refunds.granted),
  };
  const changes: Record<string, [unknown, unknown]> = {};
  for (const field of PAYMENT_FIELDS) {
    const before = locked[field];
    const after = next[field];
    const same =
      field.endsWith('_amount') || field === 'amount_due'
        ? units(before) === units(after)
        : before === after;
    if (!same) changes[field] = [before, after];
  }
  const now = deps.now();
  // A cancelled or expired order has nothing to pay (basis 0): that is not a payment (§8.3).
  const closed = locked.status === 'cancelled' || locked.status === 'expired';
  const firstPaid = figures.chargeStatus === 'full' && locked.paid_at === null && !closed;
  let order = locked;
  if (Object.keys(changes).length > 0 || firstPaid) {
    const [row] = await db
      .update(schema.salesOrder)
      .set({
        ...next,
        ...(firstPaid ? { paid_at: now } : {}),
        version: sql`${schema.salesOrder.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.salesOrder.id, orderId))
      .returning();
    order = row as OrderRow;
    for (const event of paymentEvents(locked, facts)) {
      await recordEvent(context, order, event.type, { data: { amount: toNumeric(event.amount) } });
    }
    if (firstPaid) await recordEvent(context, order, 'fully_paid', { data: {} });
    if (figures.chargeStatus === 'overcharged' && locked.charge_status !== 'overcharged') {
      await recordEvent(context, order, 'overcharged', {
        data: { amount: toNumeric(-figures.amountDue) },
      });
    }
  }
  // BR-F18-74: money arriving for an expired order (late bank transfer) keeps it expired.
  const paidAfterExpiry =
    locked.status === 'expired' && facts.charged > units(locked.total_charged_amount);
  const confirmed = await autoConfirm(deps, context, order);
  if (confirmed) order = confirmed;
  if (order !== locked) {
    const view = eventData(await presentOrder(await loadView(order), new Set()));
    const options = { channelId: order.channel_id, isTest: order.is_test };
    if (Object.keys(changes).length > 0) {
      await emitOrder(context, 'order.updated', order.id, view, { ...options, changes });
    }
    if (firstPaid) {
      await emitOrder(context, 'order.paid', order.id, view, options);
      // §5.14 `auto_issue_invoice_on = order_paid` (F18.13).
      await autoIssueInvoice(deps, order, 'order_paid', context);
    }
    if (confirmed) await emitOrder(context, 'order.confirmed', order.id, view, options);
    if (paidAfterExpiry) {
      await emitOrder(context, 'order.paid_after_expiry', order.id, view, options);
    }
  }
  return { order, changed: order !== locked };
}

/**
 * §8.5: an unconfirmed order not on hold confirms itself when the channel auto-confirms and the
 * payment condition holds. Returns the updated row, or null when nothing changed.
 */
export async function autoConfirm(
  deps: Pick<OrderDependencies, 'now'>,
  context: EventContext,
  order: OrderRow,
): Promise<OrderRow | null> {
  if (order.status !== 'unconfirmed' || order.is_on_hold) return null;
  const settings = await loadOrderSettings(order.channel_id);
  if (!settings.auto_confirm_orders) return null;
  const paid = order.charge_status === 'full' || order.authorize_status === 'full';
  if (settings.auto_confirm_requires_payment && !paid) return null;
  return confirmOrder(deps, context, order, 'auto');
}

/**
 * Sets `confirmed_at` and lets the status engine derive the status (§8.4: unfulfilled, or further
 * when units were already fulfilled), with the `confirmed` timeline entry.
 */
export async function confirmOrder(
  deps: Pick<OrderDependencies, 'now'>,
  context: EventContext,
  order: OrderRow,
  mode: 'auto' | 'manual',
): Promise<OrderRow> {
  const now = deps.now();
  const [row] = await db
    .update(schema.salesOrder)
    .set({ confirmed_at: now, version: sql`${schema.salesOrder.version} + 1`, updated_at: now })
    .where(eq(schema.salesOrder.id, order.id))
    .returning();
  await recordEvent(context, row as OrderRow, 'confirmed', { data: { mode } });
  return recomputeStatus(deps, context, row as OrderRow);
}
