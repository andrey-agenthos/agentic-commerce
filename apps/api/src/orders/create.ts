import { randomBytes } from 'node:crypto';
import { db, eq, newId, schema } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { formatAmount, parseAmount } from '../payments/money.js';
import { allocateNumber } from './numbering.js';
import type { OrderDependencies } from './ports.js';
import { loadOrderSettings } from './settings.js';
import { recordEvent, type OrderRow } from './support.js';

// Inserting a placed order from a priced snapshot (§8.2 steps "insert order, lines, discounts,
// number, `placed` event"). F18.1 has no public creation path: checkout completion (F18.2), draft
// completion (F18.15) and import (F18.17) call this with the snapshot they computed. Emitting
// `order.created`, allocating stock and recording payments stay with those callers.

export type OrderLineSnapshot = {
  variantId?: string | null;
  productId?: string | null;
  productTypeKind?: schema.OrderLineRow['product_type_kind'];
  /** Line properties (e.g. the gift card recipient, F13 §8.11.5); `{}` when none. */
  metadata?: Record<string, unknown>;
  productName: string;
  variantName?: string;
  sku?: string | null;
  quantity: number;
  isShippingRequired?: boolean;
  /** Unit prices after line discounts, numeric text. */
  unitPriceNet: string;
  unitPriceGross: string;
  undiscountedUnitPriceNet?: string;
  undiscountedUnitPriceGross?: string;
  taxRate?: string;
  checkoutLineId?: string | null;
  /**
   * The checkout line of this component's bundle parent (F15 BR-F15-06); the parent comes earlier
   * in `lines`. A parent's money is the sum of its components, so it is not summed again.
   */
  parentCheckoutLineId?: string | null;
  /**
   * Line totals when they are not unit × quantity (F18.2: a checkout's order discount allocated
   * across units leaves remainders); default unit × quantity.
   */
  totalNet?: string;
  totalGross?: string;
};

export type OrderSnapshot = {
  channelId: string;
  /** For `{channel_code}` in number formats. */
  channelCode: string;
  currency: string;
  origin?: schema.SalesOrderRow['origin'];
  checkoutId?: string | null;
  customerId?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerNote?: string | null;
  giftMessage?: string | null;
  purchaseOrderNumber?: string | null;
  customerLocale?: string;
  billingAddress?: schema.OrderAddress | null;
  shippingAddress?: schema.OrderAddress | null;
  pricesEnteredWithTax?: boolean;
  shippingNet?: string;
  shippingGross?: string;
  shippingMethodName?: string | null;
  deliveryType?: schema.SalesOrderRow['delivery_type'];
  isTest?: boolean;
  /**
   * BR-F18-72: the order is placed without full authorization or charge (bank transfer, pay by
   * link); it gets `payment_due_at = placed_at + unpaid_order_expiry_minutes` when configured.
   */
  awaitingPayment?: boolean;
  /** BR-F18-72: a deferred method (cash on delivery, F16 `is_deferred`) never expires. */
  deferredPayment?: boolean;
  /** F18.2: store credit the checkout applied (F13.14), numeric text; lowers the charge basis. */
  storeCreditTender?: string;
  /** F13.12 gift card tenders the checkout applied, numeric text; lower the charge basis. */
  giftCardTender?: string;
  lines: OrderLineSnapshot[];
};

/** BR-F18-72 the payment due date of an order placed unpaid (null: it does not expire). */
export function unpaidDueAt(
  settings: { unpaid_order_expiry_minutes: number | null },
  placedAt: Date,
  snapshot: Pick<OrderSnapshot, 'awaitingPayment' | 'deferredPayment'>,
): Date | null {
  const minutes = settings.unpaid_order_expiry_minutes;
  if (snapshot.awaitingPayment !== true || snapshot.deferredPayment === true || minutes === null) {
    return null;
  }
  return new Date(placedAt.getTime() + minutes * 60_000);
}

const sum = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);
const num = (units: bigint) => formatAmount(units, 4);

/** A URL-safe random token (§5.1 `public_token`). */
const newToken = () => randomBytes(24).toString('base64url');

export async function insertOrder(
  deps: Pick<OrderDependencies, 'numbering' | 'now'>,
  context: EventContext & { environmentId: string; environmentKind: string },
  snapshot: OrderSnapshot,
): Promise<OrderRow> {
  const now = deps.now();
  const settings = await loadOrderSettings(snapshot.channelId);
  const numbering = await deps.numbering.numbering();
  const number = await allocateNumber(
    'order',
    {
      numbering,
      environmentKind: context.environmentKind,
      at: now,
      channelId: snapshot.channelId,
      channelCode: snapshot.channelCode,
    },
    async (candidate) => {
      const [row] = await db
        .select({ id: schema.salesOrder.id })
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.number, candidate))
        .limit(1);
      return row !== undefined;
    },
  );

  // Bundle parents mirror their components (03 C-01): ids up front so components can name them.
  const ids = snapshot.lines.map(() => newId());
  const byCheckoutLine = new Map(
    snapshot.lines.flatMap((line, index) =>
      line.checkoutLineId ? [[line.checkoutLineId, ids[index] as string]] : [],
    ),
  );
  const parents = new Set(snapshot.lines.flatMap((line) => line.parentCheckoutLineId ?? []));
  const isParent = (line: OrderLineSnapshot) =>
    line.checkoutLineId !== undefined &&
    line.checkoutLineId !== null &&
    parents.has(line.checkoutLineId);
  const lines = snapshot.lines.map((line) => {
    const net = parseAmount(line.unitPriceNet);
    const gross = parseAmount(line.unitPriceGross);
    const quantity = BigInt(line.quantity);
    return {
      line,
      net,
      gross,
      totalNet: line.totalNet === undefined ? net * quantity : parseAmount(line.totalNet),
      totalGross: line.totalGross === undefined ? gross * quantity : parseAmount(line.totalGross),
    };
  });
  const leaves = lines.filter(({ line }) => !isParent(line));
  const subtotalNet = sum(leaves.map((l) => l.totalNet));
  const subtotalGross = sum(leaves.map((l) => l.totalGross));
  const shippingNet = parseAmount(snapshot.shippingNet ?? '0');
  const shippingGross = parseAmount(snapshot.shippingGross ?? '0');
  const totalNet = subtotalNet + shippingNet;
  const totalGross = subtotalGross + shippingGross;
  // F18.2: store credit and gift card tenders are paid already; the rest is what payments cover.
  const tender = snapshot.storeCreditTender ? parseAmount(snapshot.storeCreditTender) : 0n;
  const giftCardTender = snapshot.giftCardTender ? parseAmount(snapshot.giftCardTender) : 0n;
  const tendered = tender + giftCardTender;
  const chargeBasis = totalGross > tendered ? totalGross - tendered : 0n;
  const autoConfirm = settings.auto_confirm_orders && !settings.auto_confirm_requires_payment;
  const requiresShipping = snapshot.lines.some((line) => line.isShippingRequired ?? true);

  const [order] = await db
    .insert(schema.salesOrder)
    .values({
      environment_id: context.environmentId,
      number,
      public_token: newToken(),
      status: autoConfirm ? 'unfulfilled' : 'unconfirmed',
      origin: snapshot.origin ?? 'checkout',
      channel_id: snapshot.channelId,
      checkout_id: snapshot.checkoutId ?? null,
      customer_id: snapshot.customerId ?? null,
      customer_email: snapshot.customerEmail ?? null,
      customer_phone: snapshot.customerPhone ?? null,
      customer_note: snapshot.customerNote ?? null,
      gift_message: snapshot.giftMessage ?? null,
      purchase_order_number: snapshot.purchaseOrderNumber ?? null,
      customer_locale: snapshot.customerLocale ?? 'en',
      billing_address: snapshot.billingAddress ?? null,
      shipping_address: snapshot.shippingAddress ?? null,
      requires_shipping: requiresShipping,
      currency: snapshot.currency,
      prices_entered_with_tax: snapshot.pricesEnteredWithTax ?? true,
      display_gross_prices: true,
      tax_calculation_strategy: 'flat_rates',
      undiscounted_subtotal_net_amount: num(subtotalNet),
      undiscounted_subtotal_gross_amount: num(subtotalGross),
      subtotal_net_amount: num(subtotalNet),
      subtotal_gross_amount: num(subtotalGross),
      undiscounted_shipping_net_amount: num(shippingNet),
      undiscounted_shipping_gross_amount: num(shippingGross),
      shipping_net_amount: num(shippingNet),
      shipping_gross_amount: num(shippingGross),
      shipping_tax_amount: num(shippingGross - shippingNet),
      total_net_amount: num(totalNet),
      total_gross_amount: num(totalGross),
      total_tax_amount: num(totalGross - totalNet),
      undiscounted_total_net_amount: num(totalNet),
      undiscounted_total_gross_amount: num(totalGross),
      gift_card_tender_amount: num(giftCardTender),
      store_credit_tender_amount: num(tender),
      charge_basis_amount: num(chargeBasis),
      amount_due: num(chargeBasis),
      shipment_status: requiresShipping ? 'none' : 'not_applicable',
      delivery_type: snapshot.deliveryType ?? (requiresShipping ? 'shipping' : 'none'),
      shipping_method_name: snapshot.shippingMethodName ?? null,
      lines_count: lines.length,
      items_quantity: leaves.reduce((total, { line }) => total + line.quantity, 0),
      is_test: snapshot.isTest ?? false,
      placed_at: now,
      payment_due_at: unpaidDueAt(settings, now, snapshot),
      confirmed_at: autoConfirm ? now : null,
      created_by_type: context.principal.actor.type as schema.SalesOrderRow['created_by_type'],
      created_by_id: context.principal.actor.id,
    })
    .returning();
  const placed = order as OrderRow;

  if (lines.length > 0) {
    await db.insert(schema.orderLine).values(
      lines.map(({ line, net, gross, totalNet: lineNet, totalGross: lineGross }, index) => ({
        id: ids[index] as string,
        environment_id: context.environmentId,
        order_id: placed.id,
        sort: index,
        checkout_line_id: line.checkoutLineId ?? null,
        bundle_parent_line_id: line.parentCheckoutLineId
          ? (byCheckoutLine.get(line.parentCheckoutLineId) ?? null)
          : null,
        variant_id: line.variantId ?? null,
        product_id: line.productId ?? null,
        product_type_kind: line.productTypeKind ?? 'standard',
        is_gift_card: line.productTypeKind === 'gift_card',
        metadata: line.metadata ?? {},
        product_name: line.productName,
        variant_name: line.variantName ?? '',
        sku: line.sku ?? null,
        is_shipping_required: line.isShippingRequired ?? true,
        quantity: line.quantity,
        undiscounted_unit_price_net_amount: line.undiscountedUnitPriceNet ?? num(net),
        undiscounted_unit_price_gross_amount: line.undiscountedUnitPriceGross ?? num(gross),
        undiscounted_total_price_net_amount: num(
          parseAmount(line.undiscountedUnitPriceNet ?? num(net)) * BigInt(line.quantity),
        ),
        undiscounted_total_price_gross_amount: num(
          parseAmount(line.undiscountedUnitPriceGross ?? num(gross)) * BigInt(line.quantity),
        ),
        base_unit_price_amount: snapshot.pricesEnteredWithTax === false ? num(net) : num(gross),
        unit_price_net_amount: num(net),
        unit_price_gross_amount: num(gross),
        line_subtotal_net_amount: num(lineNet),
        line_subtotal_gross_amount: num(lineGross),
        total_price_net_amount: num(lineNet),
        total_price_gross_amount: num(lineGross),
        tax_rate: line.taxRate ?? '0',
        tax_amount: num(lineGross - lineNet),
      })),
    );
  }
  await recordEvent(context, placed, 'placed', { data: { number } });
  if (autoConfirm) await recordEvent(context, placed, 'confirmed', { data: { automatic: true } });
  return placed;
}
