import { db, eq, schema } from '@commerce/db';
import type { PaymentStatuses } from '../payments/ledger.js';
import type {
  CheckoutProblem,
  PaymentStatusListener,
  PaymentTarget,
  PaymentTargets,
} from '../payments/ports.js';
import { redemptionFactsOf } from './complete.js';
import { loadDelivery } from './delivery.js';
import type { CheckoutDependencies } from './ports.js';
import { recalculate, type PipelineDeps } from './pricing/pipeline.js';
import { unitsOf } from './pricing/steps.js';
import type { CheckoutRow } from './store.js';

// F15's side of the F16 contracts (F15 §9.3, F16 §8.5, slice F15.9): the checkout as a payment
// target, `checkout.prepare_for_payment` (forced recalculation with the F10 re-sync, F13 reserve,
// the blocking problems) and `checkout.on_payment_status_changed` (the cached payment statuses).
// `CheckoutModule` binds it to its dependencies at start-up; `app.module.ts` hands it to F16
// composed with F18's order side.

/** Problems that a payment itself resolves do not block starting one (§9.3). */
const PAYMENT_PROBLEMS = new Set([
  'PAYMENT_INSUFFICIENT',
  'PAYMENT_PENDING',
  'PAYMENT_EXCEEDS_TOTAL',
]);

const four = (units: bigint) => {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  return `${negative ? '-' : ''}${String(abs / 10_000n)}.${String(abs % 10_000n).padStart(4, '0')}`;
};

async function loadRow(id: string, lock = false): Promise<CheckoutRow | undefined> {
  const query = db.select().from(schema.checkout).where(eq(schema.checkout.id, id)).limit(1);
  const [row] = await (lock ? query.for('update') : query);
  return row;
}

export class CheckoutPaymentBridge implements PaymentStatusListener {
  #bound: {
    deps: CheckoutDependencies;
    pipeline: PipelineDeps;
    afterPaymentStatus: ((before: CheckoutRow, after: CheckoutRow) => Promise<void>) | null;
  } | null = null;

  bind(
    deps: CheckoutDependencies,
    pipeline: PipelineDeps,
    afterPaymentStatus?: (before: CheckoutRow, after: CheckoutRow) => Promise<void>,
  ): void {
    this.#bound = { deps, pipeline, afterPaymentStatus: afterPaymentStatus ?? null };
  }

  /** `PaymentTargets.checkout` (§8.5 `entitled(checkout)` = amount due). */
  async checkout(id: string): Promise<PaymentTarget | null> {
    const row = await loadRow(id);
    if (!row) return null;
    const delivery = await loadDelivery(row.id);
    return {
      kind: 'checkout',
      id: row.id,
      channelId: row.channel_id,
      currency: row.currency,
      entitled: unitsOf(row.amount_due_amount),
      billingCountry: row.billing_address?.country ?? null,
      shippingCountry: row.shipping_address?.country ?? null,
      customerId: row.customer_id,
      customerGroupIds: [],
      deliveryKind: delivery?.kind ?? null,
      status: row.status,
      isCancelled: row.status === 'expired',
      locale: row.locale,
      email: row.email,
      orderId: row.order_id,
      lastActivityAt: row.last_activity_at,
      createdAt: row.created_at,
    };
  }

  /** §9.3 `checkout.prepare_for_payment`. */
  async prepareCheckoutForPayment(
    checkoutId: string,
  ): Promise<{ amountDue: bigint; problems: CheckoutProblem[] }> {
    const bound = this.#bound;
    const row = await loadRow(checkoutId, true);
    if (!row || !bound) return { amountDue: 0n, problems: [{ code: 'CHECKOUT_NOT_FOUND' }] };
    if (row.status !== 'active') {
      return { amountDue: 0n, problems: [{ code: 'CHECKOUT_NOT_ACTIVE', status: row.status }] };
    }
    const priced = await recalculate(bound.pipeline, row, { force: true });
    const problems: CheckoutProblem[] = priced.row.problems
      .filter((problem) => problem.severity === 'blocking' && !PAYMENT_PROBLEMS.has(problem.code))
      .map((problem) => ({
        code: problem.code,
        ...(problem.line_id ? { line_id: problem.line_id } : {}),
      }));
    if (problems.length === 0) {
      // F13 §8.16: the discounts are held for the payment session.
      await bound.deps.discounts.reserve(await redemptionFactsOf(priced.row, bound.deps.now()));
    }
    return { amountDue: unitsOf(priced.row.amount_due_amount), problems };
  }

  /** `checkout.on_payment_status_changed`: the cached statuses of §5.1. */
  async checkoutStatusChanged(checkoutId: string, statuses: PaymentStatuses): Promise<void> {
    const before = await loadRow(checkoutId, true);
    if (!before) return;
    const [after] = await db
      .update(schema.checkout)
      .set({
        authorized_amount: four(statuses.authorized),
        charged_amount: four(statuses.charged),
        authorize_status: statuses.authorize_status,
        charge_status: statuses.charge_status,
      })
      .where(eq(schema.checkout.id, checkoutId))
      .returning();
    // §8.9: `checkout.fully_*` on a crossing, and the automatic completion schedule.
    if (after && this.#bound?.afterPaymentStatus) {
      await this.#bound.afterPaymentStatus(before, after);
    }
  }

  orderStatusChanged(): Promise<void> {
    return Promise.resolve();
  }
}

/** F16 `PaymentTargets` from F15 (checkouts) and F18 (orders). */
export class CheckoutAndOrderTargets implements PaymentTargets {
  constructor(
    private readonly checkouts: CheckoutPaymentBridge,
    private readonly orders: PaymentTargets,
  ) {}

  checkout(id: string) {
    return this.checkouts.checkout(id);
  }

  order(id: string) {
    return this.orders.order(id);
  }

  prepareCheckoutForPayment(checkoutId: string) {
    return this.checkouts.prepareCheckoutForPayment(checkoutId);
  }
}

/** F16 `PaymentStatusListener` for F15 (checkouts) and F18 (orders). */
export class CheckoutAndOrderStatuses implements PaymentStatusListener {
  constructor(
    private readonly checkouts: CheckoutPaymentBridge,
    private readonly orders: PaymentStatusListener,
  ) {}

  checkoutStatusChanged(checkoutId: string, statuses: PaymentStatuses) {
    return this.checkouts.checkoutStatusChanged(checkoutId, statuses);
  }

  orderStatusChanged(orderId: string, statuses: PaymentStatuses) {
    return this.orders.orderStatusChanged(orderId, statuses);
  }
}
