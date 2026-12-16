import { ApiError } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { KeyChannelAccess, type ChannelAccess } from '../products/ports.js';

// Ports of the orders module (F18). What orders need of F05 (store numbering settings), F04
// (channel restriction of the caller) and the audit trail; later slices add payments (F16),
// allocations (F10) and discounts (F13).

/** F05 §5.1.2: the number formats, time zone and non-production prefix of the store. */
export type StoreNumbering = {
  formats: schema.NumberFormats;
  timeZone: string;
  nonProductionPrefix: string | null;
};

/**
 * F05 store settings as the number allocator reads them (one row per environment). The default
 * reads `store_settings` of the current environment, like the other modules' read ports.
 */
export interface StoreNumberingSource {
  numbering(): Promise<StoreNumbering>;
}

export class StoreSettingsNumbering implements StoreNumberingSource {
  async numbering(): Promise<StoreNumbering> {
    const [row] = await db
      .select({
        formats: schema.storeSettings.number_formats,
        timeZone: schema.storeSettings.timezone,
        prefix: schema.storeSettings.non_production_number_prefix,
      })
      .from(schema.storeSettings)
      .limit(1);
    return {
      formats: row?.formats ?? schema.DEFAULT_NUMBER_FORMATS,
      timeZone: row?.timeZone ?? 'UTC',
      nonProductionPrefix: row?.prefix ?? null,
    };
  }
}

/** F16 §9.7 `payment.order_summary` as F18 aggregates it (§8.3); amounts in 4-decimal units. */
export type OrderPaymentFacts = {
  /** Σ `charged_amount` of the order's transactions (net of refunds, F16 semantics). */
  charged: bigint;
  /** Σ `authorized_amount` still open (not captured, not voided). */
  authorized: bigint;
  /** "Visa •4242", "Bank transfer": the latest transaction. */
  methodSummary: string | null;
};

/** One request F16 sent to a provider for an order. */
export type OrderPaymentRequest = {
  /** Raw uuid of the transaction. */
  transactionId: string;
  amount: bigint;
  status: 'pending' | 'success' | 'failure';
};

/**
 * F16 §9.7 internal contracts F18 calls: the order summary, capture over the order's
 * authorizations, `void_remaining`, and `mark_as_paid` (BR-F16-31). Run in the caller's
 * transaction; F16 recomputes and calls back `order.on_payment_status_changed`.
 */
export interface OrderPayments {
  summary(orderId: string): Promise<OrderPaymentFacts | null>;
  capture(context: EventContext, orderId: string, amount: bigint): Promise<OrderPaymentRequest[]>;
  voidRemaining(context: EventContext, orderId: string): Promise<OrderPaymentRequest[]>;
  markAsPaid(
    context: EventContext,
    input: { orderId: string; amount: bigint; reference: string },
  ): Promise<OrderPaymentRequest>;
}

/**
 * Bound to F16's `OrderPaymentService` when the payments module is loaded (orders.module.ts).
 * Unbound, there are no transactions: the summary is empty and actions are refused.
 */
export class LateBoundOrderPayments implements OrderPayments {
  #target: OrderPayments | undefined;
  bind(target: OrderPayments): void {
    this.#target ??= target;
  }
  get bound(): boolean {
    return this.#target !== undefined;
  }
  summary(orderId: string): Promise<OrderPaymentFacts | null> {
    return this.#target ? this.#target.summary(orderId) : Promise.resolve(null);
  }
  capture(context: EventContext, orderId: string, amount: bigint) {
    return this.#target ? this.#target.capture(context, orderId, amount) : this.#unavailable();
  }
  voidRemaining(context: EventContext, orderId: string) {
    return this.#target ? this.#target.voidRemaining(context, orderId) : this.#unavailable();
  }
  markAsPaid(
    context: EventContext,
    input: { orderId: string; amount: bigint; reference: string },
  ): Promise<OrderPaymentRequest> {
    return this.#target ? this.#target.markAsPaid(context, input) : this.#unavailable();
  }
  #unavailable(): Promise<never> {
    return Promise.reject(
      new ApiError({ code: 'SERVICE_UNAVAILABLE', details: { module: 'F16' } }),
    );
  }
}

export type OrderDependencies = {
  audit: AuditWriter;
  /** F16 payments as orders use them (§8.3, §9.2 payment operations). */
  payments: OrderPayments;
  /** The channels the caller may see (API key `channel_ids`). */
  channels: ChannelAccess;
  numbering: StoreNumberingSource;
  now: () => Date;
};

export type OrdersModuleOptions = Partial<OrderDependencies>;

export function resolveOrderDependencies(options: OrdersModuleOptions = {}): OrderDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    payments: options.payments ?? new LateBoundOrderPayments(),
    channels: options.channels ?? new KeyChannelAccess(),
    numbering: options.numbering ?? new StoreSettingsNumbering(),
    now: options.now ?? (() => new Date()),
  };
}
