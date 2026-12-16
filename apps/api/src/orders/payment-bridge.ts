import { randomUUID } from 'node:crypto';
import { db, eq, schema } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { parseAmount } from '../payments/money.js';
import {
  NoPaymentTargets,
  type CheckoutProblem,
  type DeliveryKind,
  type GrantedRefund,
  type OrderRefunds as PaymentOrderRefunds,
  type PaymentStatusListener,
  type PaymentTarget,
  type PaymentTargets,
} from '../payments/ports.js';
import { chargeBasisOf, recomputePayment, refundTotals } from './payment-status.js';
import type { OrderDependencies } from './ports.js';
import { reconcileOrderRefunds, reconcileRefund } from './refunds.js';

// F18's side of the F16 contracts (F16 §8.5, §9.7): the order as a payment target and
// `order.on_payment_status_changed`, and the granted refunds F16 executes (F18.9). Checkouts stay
// with F15 (the defaults answer for them).

const DELIVERY_KIND: Partial<Record<schema.OrderDeliveryType, DeliveryKind>> = {
  shipping: 'shipping',
  local_delivery: 'shipping',
  collection_point: 'click_and_collect',
  pickup_point: 'pickup_point',
};

const systemContext = (): EventContext => ({
  requestId: `req_${randomUUID()}`,
  principal: { actor: { type: 'system', id: null } },
});

/** `PaymentTargets.order`: the payable view of a placed order (§8.5 `entitled(order)`). */
export class OrderPaymentTargets implements PaymentTargets {
  readonly #checkouts = new NoPaymentTargets();

  checkout(): Promise<PaymentTarget | null> {
    return this.#checkouts.checkout();
  }

  prepareCheckoutForPayment(): Promise<{ amountDue: bigint; problems: CheckoutProblem[] }> {
    return this.#checkouts.prepareCheckoutForPayment();
  }

  async order(id: string): Promise<PaymentTarget | null> {
    const [order] = await db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, id))
      .limit(1);
    if (!order) return null;
    return {
      kind: 'order',
      id: order.id,
      channelId: order.channel_id,
      currency: order.currency,
      entitled: chargeBasisOf(order, (await refundTotals(order.id)).refundedToOriginal),
      billingCountry: order.billing_address?.country ?? null,
      shippingCountry: order.shipping_address?.country ?? null,
      customerId: order.customer_id,
      customerGroupIds: order.customer_group_ids,
      deliveryKind: DELIVERY_KIND[order.delivery_type] ?? null,
      status: order.status,
      isCancelled: order.status === 'cancelled' || order.status === 'expired',
      isTest: order.is_test,
      number: order.number,
      locale: order.customer_locale,
      email: order.customer_email,
    };
  }
}

/** `order.on_payment_status_changed`: F16 recomputed a transaction of the order. */
export class OrderPaymentStatuses implements PaymentStatusListener {
  constructor(private readonly deps: Pick<OrderDependencies, 'payments' | 'now'>) {}

  checkoutStatusChanged(): Promise<void> {
    return Promise.resolve();
  }

  async orderStatusChanged(orderId: string): Promise<void> {
    const context = systemContext();
    // Refund results first (§8.12.4): a succeeded refund changes the charge basis.
    await reconcileOrderRefunds(this.deps, context, orderId);
    await recomputePayment(this.deps, context, orderId);
  }
}

/**
 * F16's `OrderRefunds` port (§8.8): the granted refund F16 executes through
 * `payment.refund_for_granted_refund` or records offline, and its execution updates.
 */
export class OrderGrantedRefunds implements PaymentOrderRefunds {
  constructor(private readonly deps: Pick<OrderDependencies, 'payments' | 'now'>) {}

  async get(orderRefundId: string): Promise<GrantedRefund | null> {
    const [refund] = await db
      .select()
      .from(schema.orderRefund)
      .where(eq(schema.orderRefund.id, orderRefundId))
      .limit(1);
    if (!refund || refund.status === 'succeeded' || refund.status === 'cancelled') return null;
    const executions = await this.deps.payments.refundExecutions(refund.id);
    const covered = executions
      .filter((execution) => execution.status !== 'failed')
      .reduce((total, execution) => total + execution.amount, 0n);
    return {
      id: refund.id,
      orderId: refund.order_id,
      currency: refund.currency,
      amountToExecute: parseAmount(refund.amount) - covered,
      reason: refund.reason,
    };
  }

  async executionUpdated(orderRefundId: string): Promise<void> {
    await reconcileRefund(this.deps, systemContext(), orderRefundId);
  }
}
