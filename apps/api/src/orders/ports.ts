import { ApiError, type DeliveryOption } from '@commerce/contracts';
import type { Redis } from 'ioredis';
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
import { F11OrderBundles } from '../merchandising/order-bundles.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import {
  automaticDigitalVariants,
  issueDownloadLinks,
  type IssueLine,
} from '../products/digital.js';
import type { DocumentResult, PricingDocument } from '../checkout/pricing/document.js';
import { F15DraftPricing } from './draft-pricing.js';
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

/** A transaction of the order its provider can refund (§8.12.3), as F16 reports it. */
export type RefundableTransaction = {
  /** Raw uuid. */
  transactionId: string;
  /** "Visa •4242". */
  name: string;
  createdAt: Date;
  /** What it still has to refund: charged − refund pending. */
  available: bigint;
};

/** One refund request F16 holds for a granted refund (`granted_refund_id`), with its result. */
export type RefundExecution = {
  transactionId: string;
  /** The `refund_request` event; null for a refund recorded without a request (offline). */
  requestEventId: string | null;
  amount: bigint;
  status: 'pending' | 'succeeded' | 'failed';
  pspReference: string | null;
  failureReason: string | null;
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
  /** F18.9: the order's transactions a provider can refund (not manual ones). */
  refundable(orderId: string): Promise<RefundableTransaction[]>;
  /** F18.9: requests a refund of `amount` on one transaction for the granted refund. */
  refund(
    context: EventContext,
    request: {
      transactionId: string;
      amount: bigint;
      orderRefundId: string;
      reason: string | null;
    },
  ): Promise<OrderPaymentRequest>;
  /** F18.9: what F16 holds for a granted refund (requests and their results). */
  refundExecutions(orderRefundId: string): Promise<RefundExecution[]>;
}

/** F16 `OrderPaymentService`: summary, capture and void over the order's transactions. */
export type OrderPaymentCore = Pick<
  OrderPayments,
  'summary' | 'capture' | 'voidRemaining' | 'refundable' | 'refund' | 'refundExecutions'
>;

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
  refundable(orderId: string): Promise<RefundableTransaction[]> {
    return this.#target ? this.#target.refundable(orderId) : Promise.resolve([]);
  }
  refund(context: EventContext, request: Parameters<OrderPayments['refund']>[1]) {
    return this.#target ? this.#target.refund(context, request) : this.#unavailable();
  }
  refundExecutions(orderRefundId: string): Promise<RefundExecution[]> {
    return this.#target ? this.#target.refundExecutions(orderRefundId) : Promise.resolve([]);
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
  /**
   * `allocate_lines`: allocates `extra` units per line again (BR-F10-41 after a fulfillment
   * cancel). `strict` (reactivation, §7.1): no oversell; a shortage is INSUFFICIENT_STOCK.
   */
  allocateLines(
    context: EventContext,
    order: OrderFacts,
    extra: ReadonlyMap<string, number>,
    preferWarehouseId?: string,
    options?: { strict?: boolean },
  ): Promise<void>;
  allocations(lineIds: readonly string[]): Promise<LineAllocation[]>;
}

/** F07.11 download links of fulfilled digital lines (BR-F18-44, F07 §8.14). */
export interface OrderDigitalLinks {
  issue(context: EventContext, lines: readonly IssueLine[]): Promise<number>;
  /** The variants whose content is fulfilled automatically on payment (§8.10). */
  automatic(variantIds: readonly string[]): Promise<Set<string>>;
}

export class CatalogDigitalLinks implements OrderDigitalLinks {
  async issue(context: EventContext, lines: readonly IssueLine[]): Promise<number> {
    return (await issueDownloadLinks(context, lines)).length;
  }
  automatic(variantIds: readonly string[]): Promise<Set<string>> {
    return automaticDigitalVariants(variantIds);
  }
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
    options: { strict?: boolean } = {},
  ) {
    const strict = options.strict === true;
    // F10 lets checkout orders oversell whatever the options; a strict allocation is a staff one.
    const facts: OrderFacts =
      strict && order.origin === 'checkout' ? { ...order, origin: 'api' } : order;
    await this.#allocations.allocate(ledgerContext(context), facts, {
      source: 'manual',
      allowOversell: !strict,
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
 * discount settings say so, in the caller's transaction. It also credits gift card tenders back
 * (F13.12) and reverses the store credit tender to its lots (F13.14).
 */
export interface OrderDiscountReleases {
  release(
    context: EventContext,
    order: schema.SalesOrderRow,
    reason: 'order_cancelled' | 'order_expired',
  ): Promise<void>;
}

export class RedemptionReleases implements OrderDiscountReleases {
  async release(
    context: EventContext,
    order: schema.SalesOrderRow,
    reason: 'order_cancelled' | 'order_expired',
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
  /** Tax share of the amount; proportional to the line tax when absent. */
  tax?: bigint;
};

/**
 * F18.9 `order_refund` as cancellation creates it (§8.8): a refund to the original payment with
 * `reason_code = cancellation`, `granted`, executed at once when `execute`. `settlement`: the
 * cancelled value already left the order totals (partial cancellation). Bound to the refund
 * service (refunds.ts) by the orders module; unbound it creates nothing and returns null.
 */
export interface OrderRefunds {
  grantCancellationRefund(
    context: EventContext,
    order: schema.SalesOrderRow,
    refund: {
      amount: bigint;
      execute: boolean;
      lines: readonly CancellationRefundLine[];
      settlement?: boolean;
      /** F18.10: an order edit's balance (`reason_code = order_edit`, `edit_id`). */
      edit?: { id: string; reason: string | null; notifyCustomer: boolean };
    },
  ): Promise<{ refundId: string } | null>;
}

export class LateBoundOrderRefunds implements OrderRefunds {
  #target: OrderRefunds | undefined;
  bind(target: OrderRefunds): void {
    this.#target ??= target;
  }
  grantCancellationRefund(...args: Parameters<OrderRefunds['grantCancellationRefund']>) {
    return this.#target
      ? this.#target.grantCancellationRefund(...args)
      : Promise.resolve<{ refundId: string } | null>(null);
  }
}

/** F13 store credit and gift cards as refunds use them (§8.12.3, BR-F18-66). */
export interface OrderRefundCredits {
  /** F13 `store_credit.credit_for_refund`: credits the customer; returns the credit transaction. */
  creditStoreCredit(
    context: EventContext,
    input: {
      orderId: string;
      orderRefundId: string;
      customerId: string;
      currency: string;
      amount: bigint;
      source: 'refund' | 'return_resolution';
    },
  ): Promise<{ transactionId: string }>;
  /**
   * F13 `gift_card.credit` (back to the card(s) the order was paid with) or
   * `gift_card.issue_for_refund` (a new card); returns the card.
   */
  refundToGiftCard(
    context: EventContext,
    input: {
      orderId: string;
      orderRefundId: string;
      currency: string;
      amount: bigint;
      target: 'original' | 'new';
      customerId: string | null;
      email: string | null;
    },
  ): Promise<{ giftCardId: string }>;
}

/** F13 store credit (F13.14) and gift cards (F13.11+) are not built: those methods are refused. */
export class PendingRefundCredits implements OrderRefundCredits {
  creditStoreCredit(): Promise<{ transactionId: string }> {
    return Promise.reject(
      new ApiError({
        code: 'SERVICE_UNAVAILABLE',
        details: { module: 'F13', feature: 'store_credit' },
      }),
    );
  }
  refundToGiftCard(): Promise<{ giftCardId: string }> {
    return Promise.reject(
      new ApiError({
        code: 'SERVICE_UNAVAILABLE',
        details: { module: 'F13', feature: 'gift_cards' },
      }),
    );
  }
}

/** F18 §8.15 what the channel risk app answered (`order.assess_risk`). */
export type RiskAppAssessment = {
  level: 'low' | 'medium' | 'high';
  score: number;
  signals: { code: string; label: string; severity: string }[];
  recommendation: 'accept' | 'review' | 'cancel';
};

/**
 * The `order.assess_risk` sync extension (F04.11) of the channel's risk app. Fail-open: null when
 * the app did not answer (timeout, error, unbound); the built-in score is used then.
 */
export interface OrderRiskApps {
  assess(appId: string, request: Record<string, unknown>): Promise<RiskAppAssessment | null>;
}

/** No extension framework (narrow test apps): only the built-in score. */
export class NoRiskApps implements OrderRiskApps {
  assess(): Promise<RiskAppAssessment | null> {
    return Promise.resolve(null);
  }
}

/** The answer of an invoice provider (F04 `invoice.generate`, F24 `invoicing.create_invoice`). */
export type InvoiceProviderAnswer = {
  status: 'issued' | 'pending';
  number?: string | null | undefined;
  pdf_url?: string | null | undefined;
  pdf_base64?: string | null | undefined;
  external_id?: string | null | undefined;
  external_url?: string | null | undefined;
};

/**
 * Invoice providers other than the internal numbering (§8.16): the invoice app's sync extension
 * `invoice.generate` (exclusive, 20 s) and the F24 invoicing connector. A throw is a failed attempt.
 */
export interface InvoiceProviders {
  generate(input: {
    appId: string;
    payload: Record<string, unknown>;
  }): Promise<InvoiceProviderAnswer>;
  createWithConnector(input: {
    connectionId: string;
    payload: Record<string, unknown>;
  }): Promise<InvoiceProviderAnswer>;
}

/** Without the F04 extension client and F24 connectors every attempt fails (retry later). */
export class NoInvoiceProviders implements InvoiceProviders {
  generate(): Promise<InvoiceProviderAnswer> {
    return Promise.reject(new Error('Invoice apps are not available (F04 sync extensions).'));
  }
  createWithConnector(): Promise<InvoiceProviderAnswer> {
    return Promise.reject(new Error('Invoicing connectors are not available yet (F24).'));
  }
}

/**
 * F15.15 `pricing.calculate_document`: draft orders (§8.6) and order edits (§8.7) are priced by
 * the checkout pipeline; `deliveryOptions` lists the F17 options of a priced document.
 */
export interface DraftPricing {
  calculate(document: PricingDocument): Promise<DocumentResult>;
  deliveryOptions(document: PricingDocument, result: DocumentResult): Promise<DeliveryOption[]>;
}

/** How orders may split a bundle product and take it back (F11 §5.6). */
export type OrderBundleRules = {
  /** `ship_together`: its components leave in bundle quantities (BR-F18-41). */
  shipTogether: boolean;
  /** `return_policy = whole_bundle_only` (BR-F11-24). */
  wholeReturnsOnly: boolean;
};

/** F11 bundle definitions as orders read them, by raw product id (F11.14). */
export interface OrderBundles {
  rules(productIds: readonly string[]): Promise<Map<string, OrderBundleRules>>;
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
  /** F13 store credit and gift cards as refund destinations. */
  credits: OrderRefundCredits;
  /** The channels the caller may see (API key `channel_ids`). */
  channels: ChannelAccess;
  /** F18.15 the channel risk app (`order.assess_risk`). */
  riskApps: OrderRiskApps;
  numbering: StoreNumberingSource;
  /** F07.11 download links (BR-F18-44). */
  digital: OrderDigitalLinks;
  /** F11.14 the fulfillment and return rules of bundles. */
  bundles: OrderBundles;
  invoiceProviders: InvoiceProviders;
  /** F15.15 document pricing (F18.4 drafts, F18.10 edits). */
  draftPricing: DraftPricing;
  now: () => Date;
};

export type OrdersModuleOptions = Partial<OrderDependencies> & {
  /** The Redis connection of the scheduled jobs (F18.14 `orders.unpaid`); without it they do not run. */
  jobsConnection?: Redis;
};

export function resolveOrderDependencies(options: OrdersModuleOptions = {}): OrderDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    payments: options.payments ?? new LateBoundOrderPayments(),
    stock: options.stock ?? new InventoryOrderStock(),
    discounts: options.discounts ?? new RedemptionReleases(),
    refunds: options.refunds ?? new LateBoundOrderRefunds(),
    credits: options.credits ?? new PendingRefundCredits(),
    channels: options.channels ?? new KeyChannelAccess(),
    riskApps: options.riskApps ?? new NoRiskApps(),
    numbering: options.numbering ?? new StoreSettingsNumbering(),
    digital: options.digital ?? new CatalogDigitalLinks(),
    bundles: options.bundles ?? new F11OrderBundles(),
    invoiceProviders: options.invoiceProviders ?? new NoInvoiceProviders(),
    draftPricing: options.draftPricing ?? new F15DraftPricing(),
    now: options.now ?? (() => new Date()),
  };
}
