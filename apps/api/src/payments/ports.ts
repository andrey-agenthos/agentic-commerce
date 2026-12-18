import type { AdapterError } from '@commerce/contracts';
import {
  createSecretVault,
  DEVELOPMENT_WEBHOOK_SECRET_KEY,
  type SecretVault,
} from '@commerce/events';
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
  /** F15: the order the checkout became, its last activity and creation (F16.7 funds release). */
  orderId?: string | null;
  lastActivityAt?: Date | null;
  createdAt?: Date | null;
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

/** The app behind an app gateway (§5.1). */
export type AppGatewayRef = { id: string; appId: string; appGatewayId: string };

/** §9.6 `result` of the session extension points. */
export type SessionResult =
  | 'AUTHORIZATION_SUCCESS'
  | 'AUTHORIZATION_FAILURE'
  | 'AUTHORIZATION_REQUEST'
  | 'AUTHORIZATION_ACTION_REQUIRED'
  | 'CHARGE_SUCCESS'
  | 'CHARGE_FAILURE'
  | 'CHARGE_REQUEST'
  | 'CHARGE_ACTION_REQUIRED';

/** §9.6 response of `payment.transaction_initialize_session` / `_process_session`. */
export type SessionResponse = {
  result: SessionResult;
  amount?: string | null;
  psp_reference?: string | null;
  message?: string | null;
  failure_code?: string | null;
  action?: Record<string, unknown> | null;
  data?: Record<string, unknown> | null;
  external_url?: string | null;
  payment_method_details?: Record<string, unknown> | null;
};

/** §9.6 response of the charge/refund/cancel extension points; null result = deferred. */
export type ActionResponse = {
  result:
    | 'CHARGE_SUCCESS'
    | 'CHARGE_FAILURE'
    | 'REFUND_SUCCESS'
    | 'REFUND_FAILURE'
    | 'CANCEL_SUCCESS'
    | 'CANCEL_FAILURE'
    | null;
  amount?: string | null;
  psp_reference?: string | null;
  message?: string | null;
  failure_code?: string | null;
} | null;

/** The extension point did not answer in time (§8.17): the request stays pending. */
export class ExtensionTimeout extends Error {
  constructor() {
    super('The payment app did not answer in time.');
    this.name = 'ExtensionTimeout';
  }
}

/**
 * F04 synchronous extension points of payment apps (§2.3). The implementation signs, sends and
 * validates the call (F04); any throw other than `ExtensionTimeout` is an extension failure.
 */
export interface PaymentAppExtensions {
  gatewayInitializeSession(
    gateway: AppGatewayRef,
    payload: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null }>;
  transactionInitializeSession(
    gateway: AppGatewayRef,
    payload: Record<string, unknown>,
  ): Promise<SessionResponse>;
  transactionProcessSession(
    gateway: AppGatewayRef,
    payload: Record<string, unknown>,
  ): Promise<SessionResponse>;
  transactionActionRequested(
    gateway: AppGatewayRef,
    action: 'charge' | 'refund' | 'cancel',
    payload: Record<string, unknown>,
  ): Promise<ActionResponse>;
}

/** F04 sync extensions are not built yet: every call fails as an extension failure. */
export class NoPaymentAppExtensions implements PaymentAppExtensions {
  private fail(): Promise<never> {
    return Promise.reject(new Error('Payment app extension points are not available yet (F04).'));
  }
  gatewayInitializeSession(): Promise<{ data: Record<string, unknown> | null }> {
    return this.fail();
  }
  transactionInitializeSession(): Promise<SessionResponse> {
    return this.fail();
  }
  transactionProcessSession(): Promise<SessionResponse> {
    return this.fail();
  }
  transactionActionRequested(): Promise<ActionResponse> {
    return this.fail();
  }
}

/** The answer of a connector call (F24 `AdapterResult`). */
export type ConnectorResult = { ok: true; output: unknown } | { ok: false; error: AdapterError };

/**
 * F24 `IntegrationService.invoke` as payments uses it (F16 §2.3, slice F16.4): a method of the
 * `payment` contract on the gateway's integration connection. Bound to the F24 runtime at startup.
 */
export type ConnectionInfo = {
  definitionKey: string;
  category: string;
  mode: 'test' | 'live';
  status: string;
  supportedCurrencies: readonly string[];
};

export interface PaymentConnectors {
  /** The connection behind a gateway; null when it does not exist or was deleted. */
  describe(connectionId: string): Promise<ConnectionInfo | null>;
  invoke(
    connectionId: string,
    method: string,
    input: unknown,
    options?: { idempotencyKey?: string; background?: boolean; requestId?: string },
  ): Promise<ConnectorResult>;
}

/** Bound to F24's `IntegrationService` when the integrations module is loaded. */
export class LateBoundConnectors implements PaymentConnectors {
  #target: PaymentConnectors | undefined;
  bind(target: PaymentConnectors): void {
    this.#target ??= target;
  }
  get bound(): boolean {
    return this.#target !== undefined;
  }
  describe(connectionId: string): Promise<ConnectionInfo | null> {
    return this.#target ? this.#target.describe(connectionId) : Promise.resolve(null);
  }
  invoke(...args: Parameters<PaymentConnectors['invoke']>): Promise<ConnectorResult> {
    if (!this.#target) {
      return Promise.resolve({
        ok: false,
        error: {
          code: 'UNSUPPORTED',
          message: 'The integrations runtime is not loaded.',
          retryable: false,
        },
      });
    }
    return this.#target.invoke(...args);
  }
}

/** F25 staff notifications for payments needing attention (§8.11, §8.17). */
export interface PaymentStaffNotifier {
  attentionRequired(transaction: { id: string; name: string }, reason: string): Promise<void>;
}
export class NoPaymentStaffNotifier implements PaymentStaffNotifier {
  attentionRequired(): Promise<void> {
    return Promise.resolve();
  }
}

/** An F18 granted refund (`order_refund`) as payments executes it (§8.8). */
export type GrantedRefund = {
  /** Raw uuid. */
  id: string;
  orderId: string;
  currency: string;
  /** 4-decimal units still to execute. */
  amountToExecute: bigint;
  reason: string | null;
};

/**
 * F18 granted refunds (§8.8): the refund to execute and the execution summary F18 records
 * (`order.refund_execution_updated`). F18 implements it.
 */
export interface OrderRefunds {
  get(orderRefundId: string): Promise<GrantedRefund | null>;
  executionUpdated(
    orderRefundId: string,
    summary: { succeeded: bigint; pending: bigint; failed: bigint },
  ): Promise<void>;
}

/** F18 is not built yet: no granted refund can be found. */
export class NoOrderRefunds implements OrderRefunds {
  get(): Promise<GrantedRefund | null> {
    return Promise.resolve(null);
  }
  executionUpdated(): Promise<void> {
    return Promise.resolve();
  }
}

export type PaymentsDependencies = {
  audit: AuditWriter;
  targets: PaymentTargets;
  fraud: FraudConnections;
  statuses: PaymentStatusListener;
  extensions: PaymentAppExtensions;
  /** Waits between retries of staff/system actions (§8.17: 1 s, 5 s); tests pass zeros. */
  retryDelaysMs: readonly number[];
  /** F24 connector runtime for `kind = connector` gateways (F16.4). */
  connectors: PaymentConnectors;
  notifier: PaymentStaffNotifier;
  orderRefunds: OrderRefunds;
  /** Seals stored webhook payloads (§5.9 `payload_enc`). */
  vault: SecretVault;
  now: () => Date;
  /** `https://{store}-{env}.{region}.{platform}` style hosts of webhook URLs (§9.3 `webhook_url`). */
  platformDomain: string;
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
    extensions: options.extensions ?? new NoPaymentAppExtensions(),
    retryDelaysMs: options.retryDelaysMs ?? [1000, 5000],
    connectors: options.connectors ?? new LateBoundConnectors(),
    notifier: options.notifier ?? new NoPaymentStaffNotifier(),
    orderRefunds: options.orderRefunds ?? new NoOrderRefunds(),
    vault:
      options.vault ??
      createSecretVault(
        process.env['PAYMENT_SECRET_KEY'] ??
          process.env['WEBHOOK_SECRET_KEY'] ??
          DEVELOPMENT_WEBHOOK_SECRET_KEY,
      ),
    now: options.now ?? (() => new Date()),
    platformDomain:
      options.platformDomain ?? process.env['PLATFORM_DOMAIN'] ?? 'commerce.localhost',
  };
}
