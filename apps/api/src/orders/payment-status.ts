import { db, eq, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { maxOf, parseAmount, toNumeric } from '../payments/money.js';
import type { OrderDependencies, OrderPaymentFacts } from './ports.js';
import { eventData, loadView, presentOrder } from './present.js';
import { loadOrderSettings } from './settings.js';
import { recomputeStatus } from './status.js';
import { emitOrder, recordEvent, type OrderRow } from './support.js';

// F18 §8.3 payment aggregation and §8.5 auto-confirmation (slice F18.3). The order caches what F16
// knows about its transactions (charged, authorized) and derives the charge basis, the amount due
// and the orthogonal statuses (§7.7). F16 calls back after every transaction recompute
// (`order.on_payment_status_changed`, payment-bridge.ts); F18's own mutations recompute too.

export type PaymentFigures = {
  chargeBasis: bigint;
  amountDue: bigint;
  chargeStatus: schema.OrderChargeStatus;
  authorizeStatus: schema.OrderAuthorizeStatus;
  refundStatus: OrderRow['refund_status'];
};

const units = (value: string | null) => parseAmount(value ?? '0');

/**
 * Refunds that went back to the original payment (§8.3 `refunded_to_original`). `order_refund`
 * arrives with F18.9; until then nothing was refunded that way.
 */
export function refundedToOriginal(): bigint {
  return 0n;
}

/** §8.3 charge basis: what payments must cover; 0 once the order is cancelled or expired. */
export function chargeBasisOf(order: OrderRow): bigint {
  if (order.status === 'cancelled' || order.status === 'expired') return 0n;
  const tenders = units(order.gift_card_tender_amount) + units(order.store_credit_tender_amount);
  return maxOf(0n, units(order.total_gross_amount) - tenders - refundedToOriginal());
}

/** §8.3 statuses from the charge basis and the F16 figures (pure). */
export function paymentFigures(
  order: OrderRow,
  facts: Pick<OrderPaymentFacts, 'charged' | 'authorized'>,
): PaymentFigures {
  const basis = chargeBasisOf(order);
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
  const refunded = units(order.total_refunded_amount);
  const refundStatus =
    refunded === 0n ? 'none' : refunded >= units(order.total_gross_amount) ? 'full' : 'partial';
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
  const figures = paymentFigures(locked, facts);
  const next = {
    total_charged_amount: toNumeric(facts.charged),
    total_authorized_amount: toNumeric(facts.authorized),
    charge_basis_amount: toNumeric(figures.chargeBasis),
    amount_due: toNumeric(figures.amountDue),
    charge_status: figures.chargeStatus,
    authorize_status: figures.authorizeStatus,
    refund_status: figures.refundStatus,
    payment_method_summary: facts.methodSummary ?? locked.payment_method_summary,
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
  const firstPaid = figures.chargeStatus === 'full' && locked.paid_at === null;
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
  const confirmed = await autoConfirm(deps, context, order);
  if (confirmed) order = confirmed;
  if (order !== locked) {
    const view = eventData(await presentOrder(await loadView(order), new Set()));
    const options = { channelId: order.channel_id, isTest: order.is_test };
    if (Object.keys(changes).length > 0) {
      await emitOrder(context, 'order.updated', order.id, view, { ...options, changes });
    }
    if (firstPaid) await emitOrder(context, 'order.paid', order.id, view, options);
    if (confirmed) await emitOrder(context, 'order.confirmed', order.id, view, options);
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
