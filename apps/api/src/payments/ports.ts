import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import type { PaymentStatuses } from './ledger.js';

// Ports of the payments module (F16). Modules that do not exist yet (F15 checkout, F18 orders,
// F04 apps, F24 fraud connectors) plug in through them; until then the stubs below answer
// (91 rule 3).

export type DeliveryKind = 'shipping' | 'click_and_collect' | 'pickup_point';

/**
 * A checkout (F15) or an order (F18) as payments sees it. Amounts are 4-decimal units in the
 * target's currency. `entitled` is §8.5: `checkout.amount_due_amount`, or the order's payable total
 * minus gift cards, store credit and granted refunds to payments.
 */
export type PaymentTarget = {
  kind: 'checkout' | 'order';
  /** Raw uuid. */
  id: string;
  channelId: string;
  currency: string;
  entitled: bigint;
  billingCountry: string | null;
  shippingCountry: string | null;
  customerId: string | null;
  /** Groups of the customer (F14); empty for guests. */
  customerGroupIds: readonly string[];
  deliveryKind: DeliveryKind | null;
  /** F15 `checkout.status` or F18 `sales_order.status`. */
  status: string;
  /** An order that was cancelled or expired cannot take payments (BR-F16-14). */
  isCancelled: boolean;
  /** F18 `sales_order.is_test` (test transactions never mix with live orders, §8.5). */
  isTest?: boolean;
  /** F18 order number, for references; null for checkouts. */
  number?: string | null;
  locale?: string | null;
  email?: string | null;
  /**
   * The `source` block of the gateway requests (§9.6): channel, addresses, lines, shipping,
   * totals, built by the owning module.
   */
  source?: Record<string, unknown>;
};

/** A problem F15 reports from `checkout.prepare_for_payment` (BR-F16-13). */
export type CheckoutProblem = { code: string; [key: string]: unknown };

/**
 * F15 and F18 as payments needs them: the checkout or order behind a payment, and F15's
 * `checkout.prepare_for_payment(checkout, amount)`.
 */
export interface PaymentTargets {
  checkout(id: string): Promise<PaymentTarget | null>;
  order(id: string): Promise<PaymentTarget | null>;
  /** F15 `checkout.prepare_for_payment`: the amount due now and the blocking problems, if any. */
  prepareCheckoutForPayment(
    checkoutId: string,
    amount: bigint | null,
  ): Promise<{ amountDue: bigint; problems: CheckoutProblem[] }>;
}

/** F15 and F18 do not exist yet: no checkout or order can be found. */
export class NoPaymentTargets implements PaymentTargets {
  checkout(): Promise<PaymentTarget | null> {
    return Promise.resolve(null);
  }
  order(): Promise<PaymentTarget | null> {
    return Promise.resolve(null);
  }
  prepareCheckoutForPayment(): Promise<{ amountDue: bigint; problems: CheckoutProblem[] }> {
    return Promise.resolve({ amountDue: 0n, problems: [{ code: 'CHECKOUT_NOT_FOUND' }] });
  }
}

/** F24 fraud connections (category `fraud`) a channel may use (§5.4 `fraud_connection_id`). */
export interface FraudConnections {
  isUsable(connectionId: string): Promise<boolean>;
}

/** The fraud hook arrives with F16.10; until then no connection qualifies. */
export class NoFraudConnections implements FraudConnections {
  isUsable(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * §8.5 / §9.7: F15 `checkout.on_payment_status_changed` and F18 `order.on_payment_status_changed`,
 * called after every recompute inside the same database transaction. F15 and F18 implement it.
 */
export interface PaymentStatusListener {
  checkoutStatusChanged(checkoutId: string, statuses: PaymentStatuses): Promise<void>;
  orderStatusChanged(orderId: string, statuses: PaymentStatuses): Promise<void>;
}

/** F15 and F18 do not exist yet: nobody listens. */
export class NoPaymentStatusListener implements PaymentStatusListener {
  checkoutStatusChanged(): Promise<void> {
    return Promise.resolve();
  }
  orderStatusChanged(): Promise<void> {
    return Promise.resolve();
  }
}

export type PaymentsDependencies = {
  audit: AuditWriter;
  targets: PaymentTargets;
  fraud: FraudConnections;
  statuses: PaymentStatusListener;
};

export type PaymentsModuleOptions = Partial<PaymentsDependencies>;

export function resolvePaymentsDependencies(
  options: PaymentsModuleOptions = {},
): PaymentsDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    targets: options.targets ?? new NoPaymentTargets(),
    fraud: options.fraud ?? new NoFraudConnections(),
    statuses: options.statuses ?? new NoPaymentStatusListener(),
  };
}
