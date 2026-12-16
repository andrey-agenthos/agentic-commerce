import { ApiError } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { releaseOrder } from '../discounts/redemptions.js';
import {
  allocationService,
  type AllocationService,
  type FulfillmentLine,
  type OrderFacts,
  type RestockItem,
} from '../inventory/allocations.js';
import type { LedgerContext } from '../inventory/ledger.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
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
 * authorizations, `void_remaining`, `mark_as_paid` (BR-F16-31, F16.6 offline payments) and the
 * cancellation of awaited offline payments (BR-F16-32). Run in the caller's transaction; F16
 * recomputes and calls back `order.on_payment_status_changed`.
 */
export interface OrderPayments {
  summary(orderId: string): Promise<OrderPaymentFacts | null>;
  capture(context: EventContext, orderId: string, amount: bigint): Promise<OrderPaymentRequest[]>;
  voidRemaining(context: EventContext, orderId: string): Promise<OrderPaymentRequest[]>;
  markAsPaid(
    context: EventContext,
    input: { orderId: string; amount: bigint; reference: string },
  ): Promise<OrderPaymentRequest>;
  /** BR-F16-32: cancels every awaited offline payment (cash on delivery, bank transfer). */
  cancelOffline(context: EventContext, orderId: string): Promise<number>;
}

/** F16 `OrderPaymentService`: summary, capture and void over the order's transactions. */
export type OrderPaymentCore = Pick<OrderPayments, 'summary' | 'capture' | 'voidRemaining'>;

/** F16.6 `OfflinePayments` as orders call it. */
export interface OfflineOrderPayments {
  markOrderPaid(
    context: EventContext,
    orderId: string,
    input: {
      amount: bigint | null;
      reference: string;
      proofAssetId: string | null;
      paidAt: Date | null;
    },
  ): Promise<{ id: string }>;
  cancelForOrder(context: EventContext, orderId: string): Promise<readonly unknown[]>;
}

/**
 * Bound to F16's `OrderPaymentService` and `OfflinePayments` when the payments module is loaded
 * (orders.module.ts). Unbound, there are no transactions: the summary is empty, there is nothing
 * offline to cancel and actions are refused.
 */
export class LateBoundOrderPayments implements OrderPayments {
  #target: OrderPaymentCore | undefined;
  #offline: OfflineOrderPayments | undefined;
  bind(target: OrderPaymentCore, offline?: OfflineOrderPayments): void {
    this.#target ??= target;
    this.#offline ??= offline;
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
  async markAsPaid(
    context: EventContext,
    input: { orderId: string; amount: bigint; reference: string },
  ): Promise<OrderPaymentRequest> {
    if (!this.#offline) return this.#unavailable();
    const row = await this.#offline.markOrderPaid(context, input.orderId, {
      amount: input.amount,
      reference: input.reference,
      proofAssetId: null,
      paidAt: null,
    });
    return { transactionId: row.id, amount: input.amount, status: 'success' };
  }
  async cancelOffline(context: EventContext, orderId: string): Promise<number> {
    if (!this.#offline) return 0;
    return (await this.#offline.cancelForOrder(context, orderId)).length;
  }
  #unavailable(): Promise<never> {
    return Promise.reject(
      new ApiError({ code: 'SERVICE_UNAVAILABLE', details: { module: 'F16' } }),
    );
  }
}

const ledgerContext = (context: EventContext) => context as LedgerContext;

/** One allocation of an order line (F10 `stock_allocation`), as orders read it. */
export type LineAllocation = {
  lineId: string;
  warehouseId: string | null;
  quantity: number;
  kind: 'stock' | 'preorder';
};

/**
 * F10 §9.9 allocation service as orders call it, in the caller's transaction (F18.5, F18.6):
 * deallocation on cancel, deduction when a fulfillment is fulfilled, restock and re-allocation
 * when a fulfillment is cancelled.
 */
export interface OrderStock {
  deallocate(context: EventContext, lineId: string, quantity: number | 'all'): Promise<number>;
  deductForFulfillment(
    context: EventContext,
    fulfillment: {
      id: string;
      number: string;
      orderId: string;
      warehouseId: string;
      lines: readonly FulfillmentLine[];
    },
    allowStockToBeExceeded: boolean,
  ): Promise<void>;
  restock(context: EventContext, items: readonly RestockItem[]): Promise<void>;
  /** `allocate_lines`: allocates `extra` units per line again (BR-F10-41 after a fulfillment cancel). */
  allocateLines(
    context: EventContext,
    order: OrderFacts,
    extra: ReadonlyMap<string, number>,
    preferWarehouseId?: string,
  ): Promise<void>;
  allocations(lineIds: readonly string[]): Promise<LineAllocation[]>;
}

/** The default: F10's allocation service with the inventory module's default dependencies. */
export class InventoryOrderStock implements OrderStock {
  #service: AllocationService | undefined;
  get #allocations(): AllocationService {
    this.#service ??= allocationService(resolveInventoryDependencies());
    return this.#service;
  }
  deallocate(context: EventContext, lineId: string, quantity: number | 'all') {
    return this.#allocations.deallocate(ledgerContext(context), lineId, quantity);
  }
  async deductForFulfillment(
    context: EventContext,
    fulfillment: Parameters<OrderStock['deductForFulfillment']>[1],
    allowStockToBeExceeded: boolean,
  ) {
    await this.#allocations.deductForFulfillment(
      ledgerContext(context),
      fulfillment,
      allowStockToBeExceeded,
    );
  }
  async restock(context: EventContext, items: readonly RestockItem[]) {
    await this.#allocations.restock(ledgerContext(context), items);
  }
  async allocateLines(
    context: EventContext,
    order: OrderFacts,
    extra: ReadonlyMap<string, number>,
    preferWarehouseId?: string,
  ) {
    await this.#allocations.allocate(ledgerContext(context), order, {
      source: 'manual',
      allowOversell: true,
      extra,
      preferWarehouseId,
    });
  }
  async allocations(lineIds: readonly string[]): Promise<LineAllocation[]> {
    const rows = await this.#allocations.allocationsOfLines(lineIds);
    return rows.map((row) => ({
      lineId: row.order_line_id,
      warehouseId: row.warehouse_id,
      quantity: row.quantity,
      kind: row.kind,
    }));
  }
}

/**
 * F13 `discount.release` (03 C-05, BR-F18-37) on a full cancellation. The default is F13.10
 * `releaseOrder` (redemptions.ts): promotion and voucher redemptions become `released` when the
 * discount settings say so, in the caller's transaction. Gift card credit-back and store credit
 * `reverse_debit` are not built in F13 yet.
 */
export interface OrderDiscountReleases {
  release(
    context: EventContext,
    order: schema.SalesOrderRow,
    reason: 'order_cancelled',
  ): Promise<void>;
}

export class RedemptionReleases implements OrderDiscountReleases {
  async release(
    context: EventContext,
    order: schema.SalesOrderRow,
    reason: 'order_cancelled',
  ): Promise<void> {
    await releaseOrder(order.id, reason, context);
  }
}

/** A line of a cancellation refund (§8.8 `is_cancellation`). */
export type CancellationRefundLine = {
  orderLineId: string;
  quantity: number;
  /** Gross amount, 4-decimal units. */
  amount: bigint;
};

/**
 * F18.9 `order_refund` as cancellation creates it (§8.8): a refund to the original payment with
 * `reason_code = cancellation`, `granted`, executed at once when `execute`. Refunds arrive with
 * F18.9; until then the default creates nothing and returns null (stub, 91 rule 3).
 */
export interface OrderRefunds {
  grantCancellationRefund(
    context: EventContext,
    order: schema.SalesOrderRow,
    refund: { amount: bigint; execute: boolean; lines: readonly CancellationRefundLine[] },
  ): Promise<{ refundId: string } | null>;
}

export class PendingOrderRefunds implements OrderRefunds {
  grantCancellationRefund(): Promise<{ refundId: string } | null> {
    return Promise.resolve(null);
  }
}

export type OrderDependencies = {
  audit: AuditWriter;
  /** F16 payments as orders use them (§8.3, §9.2 payment operations). */
  payments: OrderPayments;
  /** F10 allocations (cancellation, fulfillment). */
  stock: OrderStock;
  /** F13 releases on cancellation. */
  discounts: OrderDiscountReleases;
  /** F18.9 refunds as cancellation creates them. */
  refunds: OrderRefunds;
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
    stock: options.stock ?? new InventoryOrderStock(),
    discounts: options.discounts ?? new RedemptionReleases(),
    refunds: options.refunds ?? new PendingOrderRefunds(),
    channels: options.channels ?? new KeyChannelAccess(),
    numbering: options.numbering ?? new StoreSettingsNumbering(),
    now: options.now ?? (() => new Date()),
  };
}
