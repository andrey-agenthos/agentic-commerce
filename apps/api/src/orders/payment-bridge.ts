import { randomUUID } from 'node:crypto';
import { db, eq, schema } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import {
  NoPaymentTargets,
  type CheckoutProblem,
  type DeliveryKind,
  type PaymentStatusListener,
  type PaymentTarget,
  type PaymentTargets,
} from '../payments/ports.js';
import { chargeBasisOf, recomputePayment } from './payment-status.js';
import type { OrderDependencies } from './ports.js';

// F18's side of the F16 contracts (F16 §8.5, §9.7): the order as a payment target and
// `order.on_payment_status_changed`. Checkouts stay with F15 (the defaults answer for them).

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
      entitled: chargeBasisOf(order),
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
    await recomputePayment(this.deps, systemContext(), orderId);
  }
}
