import {
  registry,
  encodePublicId,
  type Fulfillment,
  type Order,
  type Refund,
  type OrderEvent,
  type OrderLine,
  type OrderSummary,
  type ORDER_ACTION_VALUES,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { currencyDecimals, formatAmount, parseAmount } from '../payments/money.js';
import { withParentQuantities } from './bundles.js';
import {
  astId,
  channelsById,
  chnId,
  cusId,
  fulId,
  idList,
  iso,
  odiId,
  oevId,
  ordId,
  orlId,
  prdId,
  shmId,
  txnId,
  varId,
  whsId,
  type ChannelRow,
  type OrderRow,
} from './support.js';

// F18 §9.1 presentation: the order resource, its list summary and timeline entries. Amounts are
// decimal strings at the currency's decimals (01 §5); stored values keep four places.

type LineRow = schema.OrderLineRow;
type DiscountRow = schema.OrderDiscountRow;
type Action = (typeof ORDER_ACTION_VALUES)[number];

const decimalsCache = new Map<string, number>();
async function decimalsOf(currency: string): Promise<number> {
  const cached = decimalsCache.get(currency);
  if (cached !== undefined) return cached;
  const places = await currencyDecimals(currency);
  decimalsCache.set(currency, places);
  return places;
}

/** Formats stored numeric(19,4) text at `places` decimals. */
export const money = (value: string | null, places: number): string =>
  formatAmount(parseAmount(value ?? '0'), places);
const rate = (value: string) => Number(value).toFixed(4);

/**
 * `available_actions` (§9.1): what the caller may do next, from status, payment, hold and
 * permissions. An action shows only once its operation exists in the registry, so the dashboard
 * never renders a button for a slice that is not built.
 */
const ACTIONS: readonly {
  action: Action;
  operation: string;
  permission: string;
  when: (o: OrderRow) => boolean;
}[] = [
  {
    action: 'confirm',
    operation: 'order.confirm',
    permission: 'orders:write',
    when: (o) => o.status === 'unconfirmed' && !o.is_on_hold,
  },
  {
    action: 'fulfill',
    operation: 'order.fulfill',
    permission: 'orders:fulfill',
    when: (o) =>
      (o.status === 'unfulfilled' || o.status === 'partially_fulfilled') && !o.is_on_hold,
  },
  {
    action: 'capture',
    operation: 'order.capture',
    permission: 'payments:capture',
    when: (o) =>
      parseAmount(o.total_authorized_amount) > 0n && o.charge_status !== 'full' && isOpen(o),
  },
  {
    action: 'void',
    operation: 'order.void',
    permission: 'payments:capture',
    when: (o) => parseAmount(o.total_authorized_amount) > 0n,
  },
  {
    action: 'mark_as_paid',
    operation: 'order.mark_as_paid',
    permission: 'payments:mark_as_paid',
    when: (o) => parseAmount(o.amount_due) > 0n && isOpen(o),
  },
  {
    action: 'send_payment_link',
    operation: 'order.send_payment_link',
    permission: 'orders:write',
    when: (o) => parseAmount(o.amount_due) > 0n && isOpen(o),
  },
  {
    action: 'refund',
    operation: 'order_refund.create',
    permission: 'orders:refund',
    when: (o) =>
      parseAmount(o.total_charged_amount) > 0n ||
      parseAmount(o.gift_card_tender_amount) + parseAmount(o.store_credit_tender_amount) >
        parseAmount(o.total_refunded_amount),
  },
  {
    action: 'return',
    operation: 'return.create',
    permission: 'returns:write',
    when: (o) => ['partially_fulfilled', 'fulfilled', 'partially_returned'].includes(o.status),
  },
  {
    action: 'cancel',
    operation: 'order.cancel',
    permission: 'orders:cancel',
    when: (o) => o.status === 'unconfirmed' || o.status === 'unfulfilled',
  },
  {
    action: 'cancel_items',
    operation: 'order.cancel_lines',
    permission: 'orders:cancel',
    when: (o) => o.status === 'unfulfilled' || o.status === 'partially_fulfilled',
  },
  {
    action: 'edit',
    operation: 'order.edit_begin',
    permission: 'orders:edit',
    // BR-F18-27; the window and payment rules are checked by `order.edit_begin` (F18.10).
    when: (o) =>
      ['unconfirmed', 'unfulfilled', 'partially_fulfilled'].includes(o.status) &&
      !(o.is_on_hold && o.hold_reason === 'payment_review'),
  },
  {
    action: 'add_note',
    operation: 'order.add_note',
    permission: 'orders:write',
    when: () => true,
  },
  {
    action: 'hold',
    operation: 'order.place_hold',
    permission: 'orders:write',
    when: (o) => !o.is_on_hold && isOpen(o),
  },
  {
    action: 'release_hold',
    operation: 'order.release_hold',
    permission: 'orders:release_hold',
    when: (o) => o.is_on_hold,
  },
  {
    action: 'reactivate',
    operation: 'order.reactivate',
    permission: 'orders:write',
    when: (o) => o.status === 'expired',
  },
  {
    action: 'request_invoice',
    operation: 'order_invoice.request',
    permission: 'orders:write',
    when: (o) => o.status !== 'cancelled' && o.status !== 'expired',
  },
];

function isOpen(o: OrderRow): boolean {
  return !['cancelled', 'expired', 'draft', 'returned'].includes(o.status);
}

export function availableActions(o: OrderRow, permissions: ReadonlySet<string>): Action[] {
  return ACTIONS.filter(
    (entry) =>
      registry.get(entry.operation) !== undefined &&
      permissions.has(entry.permission) &&
      entry.when(o),
  ).map((entry) => entry.action);
}

const netGross = (net: string, gross: string, places: number) => ({
  net: money(net, places),
  gross: money(gross, places),
});

function lineFulfillmentStatus(line: LineRow): OrderLine['fulfillment_status'] {
  const open = line.quantity - line.quantity_cancelled;
  if (open === 0) return 'cancelled';
  if (line.quantity_fulfilled >= open) return 'fulfilled';
  return line.quantity_fulfilled > 0 ? 'partially_fulfilled' : 'unfulfilled';
}

export function presentLine(line: LineRow, places: number): OrderLine {
  return {
    id: orlId(line.id),
    sort: line.sort,
    variant_id: line.variant_id ? varId(line.variant_id) : null,
    product_id: line.product_id ? prdId(line.product_id) : null,
    product_type_kind: line.product_type_kind,
    product_name: line.product_name,
    variant_name: line.variant_name,
    translated_product_name: line.translated_product_name,
    translated_variant_name: line.translated_variant_name,
    sku: line.sku,
    gtin: line.gtin,
    attributes: line.attributes.map((attribute) => ({
      slug: attribute.slug,
      name: attribute.name,
      values: attribute.values.map((value) => value.label),
    })),
    category_name: line.category_name,
    brand_name: line.brand_name,
    thumbnail_asset_id: line.thumbnail_asset_id ? astId(line.thumbnail_asset_id) : null,
    is_shipping_required: line.is_shipping_required,
    quantity: line.quantity,
    quantity_cancelled: line.quantity_cancelled,
    quantity_fulfilled: line.quantity_fulfilled,
    quantity_in_pending_fulfillments: line.quantity_in_pending_fulfillments,
    quantity_to_fulfill: Math.max(
      0,
      line.quantity -
        line.quantity_cancelled -
        line.quantity_fulfilled -
        line.quantity_in_pending_fulfillments,
    ),
    quantity_returned: line.quantity_returned,
    quantity_refunded: line.quantity_refunded,
    quantity_allocated: line.quantity_allocated,
    quantity_backordered: line.quantity_backordered,
    undiscounted_unit_price: netGross(
      line.undiscounted_unit_price_net_amount,
      line.undiscounted_unit_price_gross_amount,
      places,
    ),
    unit_price: netGross(line.unit_price_net_amount, line.unit_price_gross_amount, places),
    unit_discount:
      parseAmount(line.unit_discount_amount) === 0n && line.unit_discount_type === null
        ? null
        : {
            amount: money(line.unit_discount_amount, places),
            type: line.unit_discount_type,
            value: line.unit_discount_value === null ? null : rate(line.unit_discount_value),
            reason: line.unit_discount_reason,
          },
    line_subtotal: netGross(line.line_subtotal_net_amount, line.line_subtotal_gross_amount, places),
    order_discount_allocated: money(line.order_discount_allocated_amount, places),
    total_price: netGross(line.total_price_net_amount, line.total_price_gross_amount, places),
    tax: {
      rate: rate(line.tax_rate),
      amount: money(line.tax_amount, places),
      class: line.tax_class_name,
      country: line.tax_country,
    },
    is_gift: line.is_gift,
    is_gift_card: line.is_gift_card,
    is_preorder: line.is_preorder,
    preorder_ships_on: line.preorder_ships_on,
    bundle_parent_line_id: line.bundle_parent_line_id ? orlId(line.bundle_parent_line_id) : null,
    fulfillment_status: lineFulfillmentStatus(line),
    unit_cost:
      line.unit_cost_amount === null ? null : { amount: money(line.unit_cost_amount, places) },
    is_price_overridden: line.is_price_overridden,
    price_override_reason: line.price_override_reason,
    metadata: line.metadata,
  };
}

function presentDiscount(row: DiscountRow, places: number): Order['discounts'][number] {
  return {
    id: odiId(row.id),
    scope: row.scope,
    line_id: row.order_line_id ? orlId(row.order_line_id) : null,
    source: row.source,
    source_id: row.source_id,
    voucher_code: row.voucher_code,
    name: row.name,
    translated_name: row.translated_name,
    reason: row.reason,
    value_type: row.value_type,
    value: rate(row.value),
    amount: money(row.amount, places),
    currency: row.currency,
    allocations: row.allocations.map((allocation) => ({
      line_id: orlId(allocation.order_line_id),
      amount: money(allocation.amount, places),
    })),
  };
}

function customerOf(o: OrderRow): Order['customer'] {
  if (o.customer_id === null && o.customer_email === null) return null;
  const named = o.billing_address ?? o.shipping_address;
  return {
    id: o.customer_id ? cusId(o.customer_id) : null,
    email: o.customer_email,
    first_name: named?.first_name ?? null,
    last_name: named?.last_name ?? null,
    is_guest: o.customer_id === null,
  };
}

const address = (value: OrderRow['billing_address']): Order['billing_address'] =>
  value === null
    ? null
    : {
        first_name: value.first_name ?? null,
        last_name: value.last_name ?? null,
        company_name: value.company_name ?? null,
        street_address_1: value.street_address_1,
        street_address_2: value.street_address_2 ?? null,
        city: value.city,
        city_area: value.city_area ?? null,
        postal_code: value.postal_code ?? null,
        country: value.country,
        country_area: value.country_area ?? null,
        phone: value.phone ?? null,
        vat_id: value.vat_id ?? null,
      };

export type OrderView = {
  order: OrderRow;
  lines: LineRow[];
  discounts: DiscountRow[];
  channel: ChannelRow;
  fulfillments: Fulfillment[];
  refunds: Refund[];
};

/** §5.5 a fulfillment as the API shows it; the pickup code itself only in its own response. */
export function presentFulfillment(
  row: schema.OrderFulfillmentRow,
  lines: readonly schema.OrderFulfillmentLineRow[],
  warehouseName: string | null,
): Fulfillment {
  return {
    id: fulId(row.id),
    order_id: ordId(row.order_id),
    number: row.number,
    sequence: row.sequence,
    status: row.status,
    warehouse:
      row.warehouse_id === null ? null : { id: whsId(row.warehouse_id), name: warehouseName ?? '' },
    delivery_type: row.delivery_type,
    source: row.source,
    lines: lines.map((line) => ({
      order_line_id: orlId(line.order_line_id),
      quantity: line.quantity,
      quantity_returned: line.quantity_returned,
    })),
    carrier: row.carrier,
    tracking_number: row.tracking_number,
    tracking_url: row.tracking_url,
    shipping_method_name: row.shipping_method_name,
    pickup_code_hint: row.pickup_code === null ? null : `****${row.pickup_code.slice(-2)}`,
    picked_up_by_name: row.picked_up_by_name,
    notify_customer: row.notify_customer,
    stock_exceeded: row.stock_exceeded,
    approved_at: iso(row.approved_at),
    fulfilled_at: iso(row.fulfilled_at),
    shipped_at: iso(row.shipped_at),
    ready_for_pickup_at: iso(row.ready_for_pickup_at),
    delivered_at: iso(row.delivered_at),
    cancelled_at: iso(row.cancelled_at),
    cancel_reason: row.cancel_reason,
    external_reference: row.external_reference,
    created_at: iso(row.created_at) as string,
    version: row.version,
  };
}

/** The fulfillments of an order (or the given ones), oldest first, with lines and warehouse names. */
export async function loadFulfillments(
  orderId: string,
  only?: readonly string[],
): Promise<Fulfillment[]> {
  const rows = await db
    .select()
    .from(schema.orderFulfillment)
    .where(
      only === undefined
        ? eq(schema.orderFulfillment.order_id, orderId)
        : sql`${schema.orderFulfillment.order_id} = ${orderId} and ${schema.orderFulfillment.id} in (${idList(only)})`,
    )
    .orderBy(schema.orderFulfillment.sequence);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const lines = await db
    .select()
    .from(schema.orderFulfillmentLine)
    .where(sql`${schema.orderFulfillmentLine.fulfillment_id} in (${idList(ids)})`)
    .orderBy(schema.orderFulfillmentLine.created_at, schema.orderFulfillmentLine.id);
  const warehouseIds = [...new Set(rows.flatMap((row) => row.warehouse_id ?? []))];
  const names = new Map<string, string>();
  if (warehouseIds.length > 0) {
    const found = await db.execute<{ id: string; name: string }>(
      sql`select id, name from warehouse where id in (${idList(warehouseIds)})`,
    );
    for (const row of found.rows) names.set(row.id, row.name);
  }
  return rows.map((row) =>
    presentFulfillment(
      row,
      lines.filter((line) => line.fulfillment_id === row.id),
      row.warehouse_id === null ? null : (names.get(row.warehouse_id) ?? null),
    ),
  );
}

export const rfdId = (id: string) => encodePublicId('rfd', id);

/** The refunds of an order as the API shows them (order resource, events). */
export async function loadRefunds(order: Pick<OrderRow, 'id' | 'currency'>): Promise<Refund[]> {
  const refunds = await db
    .select()
    .from(schema.orderRefund)
    .where(eq(schema.orderRefund.order_id, order.id))
    .orderBy(schema.orderRefund.created_at, schema.orderRefund.id);
  if (refunds.length === 0) return [];
  const lines = await db
    .select()
    .from(schema.orderRefundLine)
    .where(sql`${schema.orderRefundLine.refund_id} in (${idList(refunds.map((r) => r.id))})`)
    .orderBy(schema.orderRefundLine.created_at, schema.orderRefundLine.id);
  const places = await currencyDecimals(order.currency);
  return refunds.map((refund) =>
    presentRefund(
      refund,
      lines.filter((line) => line.refund_id === refund.id),
      places,
    ),
  );
}

export function presentRefund(
  refund: schema.OrderRefundRow,
  lines: readonly schema.OrderRefundLineRow[],
  places: number,
): Refund {
  const m = (value: string | null) => formatAmount(parseAmount(value ?? '0'), places);
  return {
    id: rfdId(refund.id),
    order_id: ordId(refund.order_id),
    status: refund.status,
    method: refund.method,
    currency: refund.currency,
    lines_amount: m(refund.lines_amount),
    shipping_amount: m(refund.shipping_amount),
    fees_amount: m(refund.fees_amount),
    adjustment_amount: m(refund.adjustment_amount),
    amount: m(refund.amount),
    amount_net: m(refund.amount_net),
    tax_amount: m(refund.tax_amount),
    store_credit_bonus_amount: m(refund.store_credit_bonus_amount),
    is_settlement: refund.is_settlement,
    reason: refund.reason,
    reason_code: refund.reason_code,
    reason_customer_visible: refund.reason_customer_visible,
    lines: lines.map((line) => ({
      order_line_id: orlId(line.order_line_id),
      quantity: line.quantity,
      amount: m(line.amount),
      amount_net: m(line.amount_net),
      tax_amount: m(line.tax_amount),
      is_amount_overridden: line.is_amount_overridden,
      is_cancellation: line.is_cancellation,
      reason: line.reason,
    })),
    transaction_allocations: refund.transaction_allocations.map((allocation) => ({
      transaction_id: txnId(allocation.transaction_id),
      amount: m(allocation.amount),
      status: allocation.status,
      psp_reference: allocation.psp_reference ?? null,
      failure_reason: allocation.failure_reason ?? null,
    })),
    gift_card_id: refund.gift_card_id ? encodePublicId('gc', refund.gift_card_id) : null,
    store_credit_transaction_id: refund.store_credit_transaction_id
      ? encodePublicId('sct', refund.store_credit_transaction_id)
      : null,
    manual_reference: refund.manual_reference,
    notify_customer: refund.notify_customer,
    requested_at: iso(refund.requested_at),
    completed_at: iso(refund.completed_at),
    failure_reason: refund.failure_reason,
    created_by: refund.created_by_type
      ? { type: refund.created_by_type, id: refund.created_by_id }
      : null,
    created_at: iso(refund.created_at) as string,
    updated_at: iso(refund.updated_at) as string,
    version: refund.version,
  };
}

/** Reads what the resource shows besides the order row (lines, discounts, channel). */
export async function loadView(order: OrderRow): Promise<OrderView> {
  const [lines, discounts, channels, fulfillments, refunds] = await Promise.all([
    db
      .select()
      .from(schema.orderLine)
      .where(eq(schema.orderLine.order_id, order.id))
      .orderBy(schema.orderLine.sort, schema.orderLine.created_at),
    db
      .select()
      .from(schema.orderDiscount)
      .where(eq(schema.orderDiscount.order_id, order.id))
      .orderBy(schema.orderDiscount.created_at),
    channelsById([order.channel_id]),
    loadFulfillments(order.id),
    loadRefunds(order),
  ]);
  return {
    order,
    lines,
    discounts,
    channel: channels.get(order.channel_id) as ChannelRow,
    fulfillments,
    refunds,
  };
}

export async function presentOrder(
  view: OrderView,
  permissions: ReadonlySet<string>,
): Promise<Order> {
  const o = view.order;
  const places = await decimalsOf(o.currency);
  const m = (value: string) => money(value, places);
  return {
    id: ordId(o.id),
    number: o.number,
    draft_number: o.draft_number,
    status: o.status,
    origin: o.origin,
    reissue_reason: o.reissue_reason,
    original_order_id: o.original_order_id ? ordId(o.original_order_id) : null,
    channel: {
      id: chnId(view.channel.id),
      slug: view.channel.slug,
      code: view.channel.code,
      currency: view.channel.currency_code,
      color: view.channel.color,
    },
    customer: customerOf(o),
    customer_email: o.customer_email,
    customer_phone: o.customer_phone,
    customer_locale: o.customer_locale,
    customer_note: o.customer_note,
    gift_message: o.gift_message,
    purchase_order_number: o.purchase_order_number,
    billing_address: address(o.billing_address),
    shipping_address: address(o.shipping_address),
    requires_shipping: o.requires_shipping,
    currency: o.currency,
    prices_entered_with_tax: o.prices_entered_with_tax,
    display_gross_prices: o.display_gross_prices,
    lines: withParentQuantities(view.lines).map((line) => presentLine(line, places)),
    discounts: view.discounts.map((row) => presentDiscount(row, places)),
    delivery: {
      type: o.delivery_type,
      method:
        o.shipping_method_id === null && o.shipping_method_name === null
          ? null
          : {
              id: o.shipping_method_id ? shmId(o.shipping_method_id) : null,
              name: o.shipping_method_name,
            },
      collection_point_warehouse_id: o.collection_point_warehouse_id
        ? whsId(o.collection_point_warehouse_id)
        : null,
      snapshot: o.delivery_snapshot,
      estimate: { min_date: o.promised_delivery_min_on, max_date: o.promised_delivery_max_on },
      total_weight_grams: Number(o.total_weight_grams).toFixed(3),
    },
    totals: {
      undiscounted_subtotal: netGross(
        o.undiscounted_subtotal_net_amount,
        o.undiscounted_subtotal_gross_amount,
        places,
      ),
      subtotal: netGross(o.subtotal_net_amount, o.subtotal_gross_amount, places),
      order_discount: m(o.order_discount_amount),
      line_discount: m(o.line_discount_amount),
      shipping: {
        net: m(o.shipping_net_amount),
        gross: m(o.shipping_gross_amount),
        undiscounted_gross: m(o.undiscounted_shipping_gross_amount),
        tax_rate: rate(o.shipping_tax_rate),
        tax: m(o.shipping_tax_amount),
        discount: m(o.shipping_discount_amount),
      },
      total: netGross(o.total_net_amount, o.total_gross_amount, places),
      undiscounted_total: netGross(
        o.undiscounted_total_net_amount,
        o.undiscounted_total_gross_amount,
        places,
      ),
      tax: m(o.total_tax_amount),
      total_discount: m(o.total_discount_amount),
    },
    payment: {
      charge_status: o.charge_status,
      authorize_status: o.authorize_status,
      refund_status: o.refund_status,
      total_authorized: m(o.total_authorized_amount),
      total_charged: m(o.total_charged_amount),
      total_refunded: m(o.total_refunded_amount),
      total_refund_pending: m(o.total_refund_pending_amount),
      total_granted_refund: m(o.total_granted_refund_amount),
      gift_card_tender: m(o.gift_card_tender_amount),
      store_credit_tender: m(o.store_credit_tender_amount),
      exchange_credit_tender: m(o.exchange_credit_tender_amount),
      charge_basis: m(o.charge_basis_amount),
      amount_due: m(o.amount_due),
      payment_method_summary: o.payment_method_summary,
      payment_due_at: iso(o.payment_due_at),
      payment_reminders_sent: o.payment_reminders_sent,
      payment_overdue_at: iso(o.payment_overdue_at),
    },
    shipment_status: o.shipment_status,
    fulfillments: view.fulfillments,
    refunds: view.refunds,
    risk: {
      level: o.risk_level,
      score: o.risk_score === null ? null : Number(o.risk_score).toFixed(2),
      signals: o.risk_signals,
    },
    is_on_hold: o.is_on_hold,
    hold:
      o.is_on_hold && o.hold_reason !== null
        ? {
            reason: o.hold_reason,
            note: o.hold_note,
            held_at: iso(o.held_at),
            held_by: o.held_by_type ? { type: o.held_by_type, id: o.held_by_id } : null,
          }
        : null,
    tags: o.tags,
    is_test: o.is_test,
    public_token: o.public_token,
    external_reference: o.external_reference,
    lines_count: o.lines_count,
    items_quantity: o.items_quantity,
    placed_at: iso(o.placed_at),
    confirmed_at: iso(o.confirmed_at),
    paid_at: iso(o.paid_at),
    fulfilled_at: iso(o.fulfilled_at),
    delivered_at: iso(o.delivered_at),
    cancelled_at: iso(o.cancelled_at),
    cancel_reason: o.cancel_reason,
    cancel_note: o.cancel_note,
    expired_at: iso(o.expired_at),
    metadata: o.metadata,
    private_metadata: o.private_metadata,
    version: o.version,
    created_at: iso(o.created_at) as string,
    updated_at: iso(o.updated_at) as string,
    available_actions: availableActions(o, permissions),
  };
}

/** The event payload: the resource without secrets and caller-specific fields (§10.1). */
export function eventData(order: Order) {
  const data: Partial<Order> = { ...order };
  delete data.private_metadata;
  delete data.public_token;
  delete data.available_actions;
  return data as Omit<Order, 'private_metadata' | 'public_token' | 'available_actions'>;
}

export async function presentSummaries(rows: readonly OrderRow[]): Promise<OrderSummary[]> {
  const channels = await channelsById(rows.map((row) => row.channel_id));
  const out: OrderSummary[] = [];
  for (const o of rows) {
    const channel = channels.get(o.channel_id) as ChannelRow;
    const places = await decimalsOf(o.currency);
    const named = o.billing_address ?? o.shipping_address;
    const name = [named?.first_name, named?.last_name].filter(Boolean).join(' ');
    out.push({
      id: ordId(o.id),
      number: o.number,
      status: o.status,
      origin: o.origin,
      placed_at: iso(o.placed_at),
      customer: {
        id: o.customer_id ? cusId(o.customer_id) : null,
        name: name === '' ? null : name,
        email: o.customer_email,
        is_guest: o.customer_id === null,
      },
      channel: {
        id: chnId(channel.id),
        code: channel.code,
        slug: channel.slug,
        color: channel.color,
      },
      charge_status: o.charge_status,
      authorize_status: o.authorize_status,
      refund_status: o.refund_status,
      shipment_status: o.shipment_status,
      total: { amount: money(o.total_gross_amount, places), currency: o.currency },
      items_quantity: o.items_quantity,
      delivery_type: o.delivery_type,
      shipping_method_name: o.shipping_method_name,
      tags: o.tags,
      risk_level: o.risk_level,
      is_on_hold: o.is_on_hold,
      is_test: o.is_test,
      promised_delivery_max_on: o.promised_delivery_max_on,
      external_reference: o.external_reference,
      metadata: o.metadata,
      version: o.version,
      created_at: iso(o.created_at) as string,
      updated_at: iso(o.updated_at) as string,
    });
  }
  return out;
}

export function presentEvent(row: schema.OrderEventRow): OrderEvent {
  return {
    id: oevId(row.id),
    order_id: ordId(row.order_id),
    type: row.type,
    occurred_at: iso(row.occurred_at) as string,
    actor: { type: row.actor_type, id: row.actor_id },
    message: row.message,
    is_customer_visible: row.is_customer_visible,
    data: row.data,
    fulfillment_id: row.fulfillment_id,
    refund_id: row.refund_id,
    transaction_id: row.transaction_id ? txnId(row.transaction_id) : null,
    related_order_id: row.related_order_id ? ordId(row.related_order_id) : null,
    edited_at: iso(row.edited_at),
  };
}

/** Rows of `ids` in that order. */
export async function ordersByIds(ids: readonly string[]): Promise<OrderRow[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(schema.salesOrder)
    .where(sql`${schema.salesOrder.id} in (${idList(ids)})`);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

export const permissionsOf = (context: OperationContext): ReadonlySet<string> =>
  context.principal.permissions;
