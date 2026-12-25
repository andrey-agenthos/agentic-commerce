import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  date,
  index,
  inet,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { newId } from '../id.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
import { citext } from './identity.js';
import { integrationConnection } from './integrations.js';
import { asset } from './media.js';
import { paymentTransaction } from './payments.js';
import { product, productVariant } from './products.js';
import { shippingMethod } from './shipping.js';
import { taxClass } from './taxes.js';
import { environment } from './tenancy.js';
import { warehouse } from './warehouses.js';

// F18 orders. Slice F18.9 adds `order_refund` (§5.11) and `order_refund_line` (§5.12). Slice F18.6 adds `order_fulfillment` (§5.5) and `order_fulfillment_line` (§5.6). Slice F18.1: `sales_order` (§5.1), `order_line` (§5.2), `order_discount` (§5.3),
// `order_event` (§5.4), `channel_order_settings` (§5.14) and `order_number_sequence` (§5.15).
// `checkout_id` (F15), `tax_app_id`/`risk_app_id`/`invoice_app_id` (F04 apps), `source_return_id`
// (F18.11) and the event references to returns, refunds, invoices, transactions and
// messages are plain uuids until their tables exist.

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

const money = (name: string) => numeric(name, { precision: 19, scale: 4 });
const moneyZero = (name: string) => money(name).notNull().default('0');

export const ORDER_STATUSES = [
  'draft',
  'unconfirmed',
  'unfulfilled',
  'partially_fulfilled',
  'fulfilled',
  'partially_returned',
  'returned',
  'cancelled',
  'expired',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const ORDER_ORIGINS = ['checkout', 'draft', 'reissue', 'import', 'api'] as const;
export type OrderOrigin = (typeof ORDER_ORIGINS)[number];
export const REISSUE_REASONS = ['replacement', 'exchange', 'reship'] as const;
export const ORDER_TAX_STRATEGIES = ['flat_rates', 'tax_app', 'none'] as const;
export const CHARGE_STATUSES = ['none', 'partial', 'full', 'overcharged'] as const;
export type OrderChargeStatus = (typeof CHARGE_STATUSES)[number];
export const AUTHORIZE_STATUSES = ['none', 'partial', 'full'] as const;
export type OrderAuthorizeStatus = (typeof AUTHORIZE_STATUSES)[number];
export const REFUND_STATUSES = ['none', 'partial', 'full'] as const;
export const SHIPMENT_STATUSES = [
  'not_applicable',
  'none',
  'partially_shipped',
  'shipped',
  'partially_delivered',
  'delivered',
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];
export const ORDER_DELIVERY_TYPES = [
  'shipping',
  'collection_point',
  'pickup_point',
  'local_delivery',
  'external',
  'none',
] as const;
export type OrderDeliveryType = (typeof ORDER_DELIVERY_TYPES)[number];
export const RISK_LEVELS = ['unknown', 'low', 'medium', 'high'] as const;
export const HOLD_REASONS = [
  'risk_review',
  'payment_review',
  'address_verification',
  'customer_request',
  'stock_issue',
  'manual',
] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];
export const CANCEL_REASONS = [
  'customer_request',
  'payment_failed',
  'payment_expired',
  'fraud',
  'out_of_stock',
  'duplicate',
  'staff_other',
  'edit_removed_all',
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

/** The address value object (01 §5.1) as orders snapshot it. */
export type OrderAddress = {
  first_name?: string | null;
  last_name?: string | null;
  company_name?: string | null;
  street_address_1: string;
  street_address_2?: string | null;
  city: string;
  city_area?: string | null;
  postal_code?: string | null;
  country: string;
  country_area?: string | null;
  phone?: string | null;
  vat_id?: string | null;
  validation_status?: 'unvalidated' | 'valid' | 'invalid' | 'overridden';
};

/** F18 §5.1 `sales_order` (`ord`). Orders are never deleted except per BR-F18-08. */
export const salesOrder = pgTable(
  'sales_order',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    number: text('number'),
    draft_number: text('draft_number'),
    public_token: text('public_token').notNull(),
    status: text('status').$type<OrderStatus>().notNull(),
    origin: text('origin').$type<OrderOrigin>().notNull(),
    reissue_reason: text('reissue_reason').$type<(typeof REISSUE_REASONS)[number]>(),
    original_order_id: uuid('original_order_id').references((): AnyPgColumn => salesOrder.id),
    source_return_id: uuid('source_return_id'),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id),
    checkout_id: uuid('checkout_id'),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    customer_email: citext('customer_email'),
    customer_phone: text('customer_phone'),
    customer_locale: text('customer_locale').notNull(),
    customer_note: text('customer_note'),
    /** F15 details the shopper gave at checkout: the message for the recipient and the PO number. */
    gift_message: text('gift_message'),
    purchase_order_number: text('purchase_order_number'),
    customer_group_ids: uuid('customer_group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    billing_address: jsonb('billing_address').$type<OrderAddress>(),
    shipping_address: jsonb('shipping_address').$type<OrderAddress>(),
    requires_shipping: boolean('requires_shipping').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    prices_entered_with_tax: boolean('prices_entered_with_tax').notNull(),
    display_gross_prices: boolean('display_gross_prices').notNull(),
    tax_exempt: boolean('tax_exempt').notNull().default(false),
    tax_calculation_strategy: text('tax_calculation_strategy')
      .$type<(typeof ORDER_TAX_STRATEGIES)[number]>()
      .notNull(),
    tax_app_id: uuid('tax_app_id'),
    tax_error: text('tax_error'),
    undiscounted_subtotal_net_amount: moneyZero('undiscounted_subtotal_net_amount'),
    undiscounted_subtotal_gross_amount: moneyZero('undiscounted_subtotal_gross_amount'),
    subtotal_net_amount: moneyZero('subtotal_net_amount'),
    subtotal_gross_amount: moneyZero('subtotal_gross_amount'),
    order_discount_amount: moneyZero('order_discount_amount'),
    line_discount_amount: moneyZero('line_discount_amount'),
    undiscounted_shipping_net_amount: moneyZero('undiscounted_shipping_net_amount'),
    undiscounted_shipping_gross_amount: moneyZero('undiscounted_shipping_gross_amount'),
    shipping_net_amount: moneyZero('shipping_net_amount'),
    shipping_gross_amount: moneyZero('shipping_gross_amount'),
    shipping_discount_amount: moneyZero('shipping_discount_amount'),
    shipping_tax_rate: numeric('shipping_tax_rate', { precision: 7, scale: 4 })
      .notNull()
      .default('0'),
    shipping_tax_amount: moneyZero('shipping_tax_amount'),
    shipping_tax_class_id: uuid('shipping_tax_class_id').references(() => taxClass.id, {
      onDelete: 'set null',
    }),
    shipping_tax_class_name: text('shipping_tax_class_name'),
    total_net_amount: moneyZero('total_net_amount'),
    total_gross_amount: moneyZero('total_gross_amount'),
    total_tax_amount: moneyZero('total_tax_amount'),
    undiscounted_total_net_amount: moneyZero('undiscounted_total_net_amount'),
    undiscounted_total_gross_amount: moneyZero('undiscounted_total_gross_amount'),
    total_discount_amount: moneyZero('total_discount_amount'),
    gift_card_tender_amount: moneyZero('gift_card_tender_amount'),
    store_credit_tender_amount: moneyZero('store_credit_tender_amount'),
    /** F18.12: the returned value applied to an exchange order (§8.13), a tender like gift cards. */
    exchange_credit_tender_amount: moneyZero('exchange_credit_tender_amount'),
    total_authorized_amount: moneyZero('total_authorized_amount'),
    total_charged_amount: moneyZero('total_charged_amount'),
    total_refunded_amount: moneyZero('total_refunded_amount'),
    total_refund_pending_amount: moneyZero('total_refund_pending_amount'),
    total_granted_refund_amount: moneyZero('total_granted_refund_amount'),
    charge_basis_amount: moneyZero('charge_basis_amount'),
    amount_due: moneyZero('amount_due'),
    charge_status: text('charge_status').$type<OrderChargeStatus>().notNull().default('none'),
    authorize_status: text('authorize_status')
      .$type<OrderAuthorizeStatus>()
      .notNull()
      .default('none'),
    refund_status: text('refund_status')
      .$type<(typeof REFUND_STATUSES)[number]>()
      .notNull()
      .default('none'),
    shipment_status: text('shipment_status').$type<ShipmentStatus>().notNull().default('none'),
    payment_method_summary: text('payment_method_summary'),
    payment_due_at: timestamptz('payment_due_at'),
    payment_reminders_sent: smallint('payment_reminders_sent').notNull().default(0),
    /** §8.14: when the due date passed with a partial payment (`order.payment_overdue` once). */
    payment_overdue_at: timestamptz('payment_overdue_at'),
    delivery_type: text('delivery_type').$type<OrderDeliveryType>().notNull().default('none'),
    shipping_method_id: uuid('shipping_method_id').references(() => shippingMethod.id, {
      onDelete: 'set null',
    }),
    shipping_method_name: text('shipping_method_name'),
    collection_point_warehouse_id: uuid('collection_point_warehouse_id').references(
      () => warehouse.id,
    ),
    delivery_snapshot: jsonb('delivery_snapshot').$type<Record<string, unknown>>(),
    promised_delivery_min_on: date('promised_delivery_min_on', { mode: 'string' }),
    promised_delivery_max_on: date('promised_delivery_max_on', { mode: 'string' }),
    total_weight_grams: numeric('total_weight_grams', { precision: 12, scale: 3 })
      .notNull()
      .default('0'),
    lines_count: integer('lines_count').notNull().default(0),
    items_quantity: integer('items_quantity').notNull().default(0),
    risk_level: text('risk_level')
      .$type<(typeof RISK_LEVELS)[number]>()
      .notNull()
      .default('unknown'),
    risk_score: numeric('risk_score', { precision: 5, scale: 2 }),
    risk_signals: jsonb('risk_signals')
      .$type<{ code: string; label: string; severity: string; source: string }[]>()
      .notNull()
      .default([]),
    risk_provider: text('risk_provider'),
    is_on_hold: boolean('is_on_hold').notNull().default(false),
    hold_reason: text('hold_reason').$type<HoldReason>(),
    hold_note: text('hold_note'),
    held_at: timestamptz('held_at'),
    held_by_type: text('held_by_type').$type<ActorType>(),
    held_by_id: uuid('held_by_id'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    is_test: boolean('is_test').notNull().default(false),
    client_ip: inet('client_ip'),
    client_user_agent: text('client_user_agent'),
    placed_at: timestamptz('placed_at'),
    confirmed_at: timestamptz('confirmed_at'),
    paid_at: timestamptz('paid_at'),
    fulfilled_at: timestamptz('fulfilled_at'),
    delivered_at: timestamptz('delivered_at'),
    cancelled_at: timestamptz('cancelled_at'),
    cancel_reason: text('cancel_reason').$type<CancelReason>(),
    cancel_note: text('cancel_note'),
    expired_at: timestamptz('expired_at'),
    draft_expires_at: timestamptz('draft_expires_at'),
    prices_frozen_until: timestamptz('prices_frozen_until'),
    draft_complete_on_payment: boolean('draft_complete_on_payment').notNull().default(false),
    /** F18.4 draft inputs and the last pricing result (voucher codes, order manual discount, delivery, warnings). */
    draft_state: jsonb('draft_state').$type<Record<string, unknown>>().notNull().default({}),
    payment_link_sent_at: timestamptz('payment_link_sent_at'),
    next_fulfillment_seq: integer('next_fulfillment_seq').notNull().default(1),
    edit_count: integer('edit_count').notNull().default(0),
    last_edited_at: timestamptz('last_edited_at'),
    anonymized_at: timestamptz('anonymized_at'),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('ord_status_enum', t.status, ORDER_STATUSES),
    oneOf('ord_origin_enum', t.origin, ORDER_ORIGINS),
    oneOf('ord_reissue_reason_enum', t.reissue_reason, REISSUE_REASONS),
    oneOf('ord_tax_strategy_enum', t.tax_calculation_strategy, ORDER_TAX_STRATEGIES),
    oneOf('ord_charge_status_enum', t.charge_status, CHARGE_STATUSES),
    oneOf('ord_authorize_status_enum', t.authorize_status, AUTHORIZE_STATUSES),
    oneOf('ord_refund_status_enum', t.refund_status, REFUND_STATUSES),
    oneOf('ord_shipment_status_enum', t.shipment_status, SHIPMENT_STATUSES),
    oneOf('ord_delivery_type_enum', t.delivery_type, ORDER_DELIVERY_TYPES),
    oneOf('ord_risk_level_enum', t.risk_level, RISK_LEVELS),
    oneOf('ord_hold_reason_enum', t.hold_reason, HOLD_REASONS),
    oneOf('ord_cancel_reason_enum', t.cancel_reason, CANCEL_REASONS),
    check(
      'ord_reissue_reason_required',
      sql`(${t.origin} = 'reissue') = (${t.reissue_reason} IS NOT NULL)`,
    ),
    check('ord_hold_reason_required', sql`NOT ${t.is_on_hold} OR ${t.hold_reason} IS NOT NULL`),
    check(
      'ord_placed_fields',
      sql`${t.status} = 'draft' OR (${t.number} IS NOT NULL AND ${t.placed_at} IS NOT NULL)`,
    ),
    check('ord_number_length', sql`char_length(${t.number}) <= 32`),
    check('ord_draft_number_length', sql`char_length(${t.draft_number}) <= 32`),
    check('ord_customer_note_length', sql`char_length(${t.customer_note}) <= 2000`),
    check('ord_gift_message_length', sql`char_length(${t.gift_message}) <= 1000`),
    check('ord_po_number_length', sql`char_length(${t.purchase_order_number}) <= 64`),
    check('ord_hold_note_length', sql`char_length(${t.hold_note}) <= 1000`),
    check('ord_cancel_note_length', sql`char_length(${t.cancel_note}) <= 1000`),
    check('ord_tags_count', sql`cardinality(${t.tags}) <= 50`),
    check('ord_risk_score_range', sql`${t.risk_score} BETWEEN 0 AND 100`),
    check(
      'ord_tender_non_negative',
      sql`${t.gift_card_tender_amount} >= 0 AND ${t.store_credit_tender_amount} >= 0
        AND ${t.exchange_credit_tender_amount} >= 0
        AND ${t.order_discount_amount} >= 0 AND ${t.line_discount_amount} >= 0`,
    ),
    uniqueIndex('ux_order_number')
      .on(t.environment_id, t.number)
      .where(sql`${t.number} IS NOT NULL`),
    uniqueIndex('ux_order_draft_number')
      .on(t.environment_id, t.draft_number)
      .where(sql`${t.draft_number} IS NOT NULL`),
    uniqueIndex('ux_order_token').on(t.environment_id, t.public_token),
    uniqueIndex('ux_order_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    uniqueIndex('ux_order_checkout')
      .on(t.environment_id, t.checkout_id)
      .where(sql`${t.checkout_id} IS NOT NULL AND ${t.origin} = 'checkout'`),
    index('ix_order_list').on(t.environment_id, t.channel_id, t.placed_at.desc()),
    index('ix_order_status').on(t.environment_id, t.status, t.placed_at.desc()),
    index('ix_order_customer').on(t.environment_id, t.customer_id, t.placed_at.desc()),
    index('ix_order_email').on(t.environment_id, t.customer_email),
    index('ix_order_payment').on(t.environment_id, t.charge_status, t.status),
    index('ix_order_due')
      .on(t.environment_id, t.payment_due_at)
      .where(
        sql`${t.charge_status} IN ('none','partial') AND ${t.status} NOT IN ('cancelled','expired','draft')`,
      ),
    index('ix_order_hold')
      .on(t.environment_id)
      .where(sql`${t.is_on_hold}`),
    index('ix_order_tags').using('gin', t.tags),
    index('ix_order_draft_exp')
      .on(t.environment_id, t.draft_expires_at)
      .where(sql`${t.status} = 'draft'`),
  ],
);
export type SalesOrderRow = typeof salesOrder.$inferSelect;

export const ORDER_LINE_KINDS = ['standard', 'gift_card', 'digital', 'bundle', 'service'] as const;
export const DISCOUNT_VALUE_TYPES = ['fixed', 'percentage', 'fixed_price'] as const;

/** One attribute of a line snapshot (§5.2 `attributes`). */
export type OrderLineAttribute = {
  attribute_id: string | null;
  slug: string;
  name: string;
  values: { id: string | null; slug: string; label: string }[];
};

/** F18 §5.2 `order_line` (`orl`): the immutable snapshot of a purchased variant. */
export const orderLine = pgTable(
  'order_line',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id, { onDelete: 'cascade' }),
    sort: integer('sort').notNull().default(0),
    checkout_line_id: uuid('checkout_line_id'),
    variant_id: uuid('variant_id').references(() => productVariant.id, { onDelete: 'set null' }),
    product_id: uuid('product_id').references(() => product.id, { onDelete: 'set null' }),
    product_type_kind: text('product_type_kind')
      .$type<(typeof ORDER_LINE_KINDS)[number]>()
      .notNull(),
    product_name: text('product_name').notNull(),
    variant_name: text('variant_name').notNull().default(''),
    translated_product_name: text('translated_product_name'),
    translated_variant_name: text('translated_variant_name'),
    sku: text('sku'),
    gtin: text('gtin'),
    attributes: jsonb('attributes').$type<OrderLineAttribute[]>().notNull().default([]),
    category_name: text('category_name'),
    brand_name: text('brand_name'),
    thumbnail_asset_id: uuid('thumbnail_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    is_shipping_required: boolean('is_shipping_required').notNull(),
    is_gift_card: boolean('is_gift_card').notNull().default(false),
    is_gift: boolean('is_gift').notNull().default(false),
    is_preorder: boolean('is_preorder').notNull().default(false),
    preorder_ships_on: date('preorder_ships_on', { mode: 'string' }),
    bundle_parent_line_id: uuid('bundle_parent_line_id').references(
      (): AnyPgColumn => orderLine.id,
    ),
    weight_grams: numeric('weight_grams', { precision: 12, scale: 3 }),
    quantity: integer('quantity').notNull(),
    quantity_cancelled: integer('quantity_cancelled').notNull().default(0),
    quantity_fulfilled: integer('quantity_fulfilled').notNull().default(0),
    quantity_in_pending_fulfillments: integer('quantity_in_pending_fulfillments')
      .notNull()
      .default(0),
    quantity_returned: integer('quantity_returned').notNull().default(0),
    quantity_refunded: integer('quantity_refunded').notNull().default(0),
    quantity_allocated: integer('quantity_allocated').notNull().default(0),
    quantity_backordered: integer('quantity_backordered').notNull().default(0),
    undiscounted_unit_price_net_amount: money('undiscounted_unit_price_net_amount').notNull(),
    undiscounted_unit_price_gross_amount: money('undiscounted_unit_price_gross_amount').notNull(),
    undiscounted_total_price_net_amount: money('undiscounted_total_price_net_amount').notNull(),
    undiscounted_total_price_gross_amount: money('undiscounted_total_price_gross_amount').notNull(),
    base_unit_price_amount: money('base_unit_price_amount').notNull(),
    unit_discount_amount: moneyZero('unit_discount_amount'),
    unit_discount_type: text('unit_discount_type').$type<(typeof DISCOUNT_VALUE_TYPES)[number]>(),
    unit_discount_value: money('unit_discount_value'),
    unit_discount_reason: text('unit_discount_reason'),
    unit_price_net_amount: money('unit_price_net_amount').notNull(),
    unit_price_gross_amount: money('unit_price_gross_amount').notNull(),
    line_subtotal_net_amount: money('line_subtotal_net_amount').notNull(),
    line_subtotal_gross_amount: money('line_subtotal_gross_amount').notNull(),
    order_discount_allocated_amount: moneyZero('order_discount_allocated_amount'),
    total_price_net_amount: money('total_price_net_amount').notNull(),
    total_price_gross_amount: money('total_price_gross_amount').notNull(),
    tax_rate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0'),
    tax_amount: moneyZero('tax_amount'),
    tax_class_id: uuid('tax_class_id').references(() => taxClass.id, { onDelete: 'set null' }),
    tax_class_name: text('tax_class_name'),
    tax_country: char('tax_country', { length: 2 }),
    unit_cost_amount: money('unit_cost_amount'),
    is_price_overridden: boolean('is_price_overridden').notNull().default(false),
    price_override_reason: text('price_override_reason'),
    price_frozen_at: timestamptz('price_frozen_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('orl_kind_enum', t.product_type_kind, ORDER_LINE_KINDS),
    oneOf('orl_discount_type_enum', t.unit_discount_type, DISCOUNT_VALUE_TYPES),
    check('orl_quantity_range', sql`${t.quantity} BETWEEN 1 AND 100000`),
    check(
      'orl_quantities',
      sql`${t.quantity_cancelled} BETWEEN 0 AND ${t.quantity}
        AND ${t.quantity_fulfilled} >= 0
        AND ${t.quantity_fulfilled} <= ${t.quantity} - ${t.quantity_cancelled}
        AND ${t.quantity_in_pending_fulfillments} >= 0
        AND ${t.quantity_returned} BETWEEN 0 AND ${t.quantity_fulfilled}
        AND ${t.quantity_refunded} >= 0`,
    ),
    check(
      'orl_override_reason',
      sql`NOT ${t.is_price_overridden} OR ${t.price_override_reason} IS NOT NULL`,
    ),
    check('orl_product_name_length', sql`char_length(${t.product_name}) <= 250`),
    check('orl_variant_name_length', sql`char_length(${t.variant_name}) <= 255`),
    index('ix_order_line_order').on(t.environment_id, t.order_id, t.sort),
    index('ix_order_line_variant').on(t.environment_id, t.variant_id),
    index('ix_order_line_product').on(t.environment_id, t.product_id),
    index('ix_order_line_sku').on(t.environment_id, t.sku),
    index('ix_order_line_unfulfilled')
      .on(t.environment_id, t.order_id)
      .where(
        sql`${t.quantity} - ${t.quantity_cancelled} - ${t.quantity_fulfilled} - ${t.quantity_in_pending_fulfillments} > 0`,
      ),
  ],
);
export type OrderLineRow = typeof orderLine.$inferSelect;

export const DISCOUNT_SCOPES = ['line', 'order', 'shipping'] as const;
export const DISCOUNT_SOURCES = [
  'promotion',
  'voucher',
  'bundle_offer',
  'loyalty',
  'manual',
  'price_list',
] as const;
export const DISCOUNT_CLASSES = ['catalogue', 'line', 'order', 'shipping'] as const;

/** F18 §5.3 `order_discount`: a persisted AppliedDiscount (01 §6.3). */
export const orderDiscount = pgTable(
  'order_discount',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id, { onDelete: 'cascade' }),
    scope: text('scope').$type<(typeof DISCOUNT_SCOPES)[number]>().notNull(),
    order_line_id: uuid('order_line_id').references(() => orderLine.id, { onDelete: 'cascade' }),
    source: text('source').$type<(typeof DISCOUNT_SOURCES)[number]>().notNull(),
    source_id: uuid('source_id'),
    promotion_rule_id: uuid('promotion_rule_id'),
    voucher_code: text('voucher_code'),
    voucher_code_id: uuid('voucher_code_id'),
    discount_class: text('discount_class').$type<(typeof DISCOUNT_CLASSES)[number]>().notNull(),
    promotion_type: text('promotion_type'),
    name: text('name').notNull(),
    translated_name: text('translated_name'),
    reason: text('reason'),
    value_type: text('value_type').$type<(typeof DISCOUNT_VALUE_TYPES)[number]>().notNull(),
    value: money('value').notNull(),
    amount: money('amount').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    allocations: jsonb('allocations')
      .$type<{ order_line_id: string; amount: string }[]>()
      .notNull()
      .default([]),
    unit_amounts:
      jsonb('unit_amounts').$type<
        { order_line_id: string; units: number; unit_discount: string }[]
      >(),
    quantity_affected: integer('quantity_affected'),
    application_count: integer('application_count'),
    is_gift_reward: boolean('is_gift_reward').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('odi_scope_enum', t.scope, DISCOUNT_SCOPES),
    oneOf('odi_source_enum', t.source, DISCOUNT_SOURCES),
    oneOf('odi_class_enum', t.discount_class, DISCOUNT_CLASSES),
    oneOf('odi_value_type_enum', t.value_type, DISCOUNT_VALUE_TYPES),
    check('odi_line_scope', sql`(${t.scope} = 'line') = (${t.order_line_id} IS NOT NULL)`),
    check('odi_amount_non_negative', sql`${t.amount} >= 0`),
    index('ix_order_discount_order').on(t.environment_id, t.order_id),
    index('ix_order_discount_source').on(t.environment_id, t.source, t.source_id),
  ],
);
export type OrderDiscountRow = typeof orderDiscount.$inferSelect;

/** F18 §5.4.1 event types, grouped as in the spec. */
export const ORDER_EVENT_TYPES = [
  // Lifecycle
  'draft_created',
  'draft_created_from_replace',
  'draft_updated',
  'placed',
  'placed_from_draft',
  'placed_automatically_from_paid_checkout',
  'imported',
  'confirmed',
  'expired',
  'cancelled',
  'status_changed',
  'reissued',
  'channel_migrated',
  // Lines & edits
  'lines_added',
  'lines_removed',
  'line_quantity_changed',
  'line_price_overridden',
  'line_variant_deleted',
  'edit_committed',
  'edit_discarded',
  'address_updated',
  'delivery_changed',
  'customer_changed',
  'email_changed',
  // Discounts
  'discount_added',
  'discount_updated',
  'discount_removed',
  'discount_automatically_updated',
  'voucher_applied',
  'voucher_removed',
  // Payment
  'payment_authorized',
  'payment_charged',
  'payment_charge_requested',
  'payment_failed',
  'payment_voided',
  'payment_cancel_requested',
  'payment_refund_requested',
  'payment_refunded',
  'payment_refund_failed',
  'marked_as_paid',
  'fully_paid',
  'overcharged',
  'payment_link_sent',
  'payment_reminder_sent',
  'payment_due_changed',
  'transaction_event',
  // Stock
  'oversold_items',
  'allocation_changed',
  'backorder_covered',
  // Fulfillment
  'fulfillment_created',
  'fulfillment_awaits_approval',
  'fulfillment_approved',
  'fulfillment_fulfilled',
  'fulfillment_cancelled',
  'fulfillment_restocked_items',
  'tracking_updated',
  'label_purchased',
  'label_voided',
  'shipped',
  'ready_for_pickup',
  'delivered',
  'picked_up',
  'shipment_exception',
  'shipment_returned_to_sender',
  'digital_links_issued',
  'gift_cards_issued',
  // Returns
  'return_requested',
  'return_approved',
  'return_rejected',
  'return_label_issued',
  'return_in_transit',
  'return_arrived',
  'return_received',
  'return_items_restocked',
  'return_completed',
  'return_cancelled',
  'exchange_order_created',
  // Refunds
  'refund_granted',
  'refund_updated',
  'refund_requested',
  'refund_succeeded',
  'refund_failed',
  'refund_cancelled',
  'store_credit_issued',
  'gift_card_refund_issued',
  // Documents
  'invoice_requested',
  'invoice_generated',
  'invoice_failed',
  'invoice_updated',
  'invoice_sent',
  'invoice_voided',
  'packing_slip_generated',
  // Communication
  'email_sent',
  'notification_failed',
  'note_added',
  'note_updated',
  'note_deleted',
  'customer_viewed_order',
  // Risk
  'risk_assessed',
  'hold_placed',
  'hold_released',
  // External
  'external_service_notification',
  'metadata_updated',
] as const;
export type OrderEventType = (typeof ORDER_EVENT_TYPES)[number];

/** F18 §5.4 `order_event`: the order timeline, append-only except notes. */
export const orderEvent = pgTable(
  'order_event',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id, { onDelete: 'cascade' }),
    type: text('type').$type<OrderEventType>().notNull(),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
    actor_type: text('actor_type').$type<ActorType>().notNull(),
    actor_id: uuid('actor_id'),
    message: text('message'),
    is_customer_visible: boolean('is_customer_visible').notNull().default(false),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    fulfillment_id: uuid('fulfillment_id').references(() => orderFulfillment.id, {
      onDelete: 'set null',
    }),
    return_id: uuid('return_id'),
    refund_id: uuid('refund_id'),
    invoice_id: uuid('invoice_id'),
    transaction_id: uuid('transaction_id'),
    message_id: uuid('message_id'),
    related_order_id: uuid('related_order_id').references(() => salesOrder.id, {
      onDelete: 'set null',
    }),
    edited_at: timestamptz('edited_at'),
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('oev_type_enum', t.type, ORDER_EVENT_TYPES),
    check('oev_message_length', sql`char_length(${t.message}) <= 5000`),
    index('ix_order_event_order').on(t.environment_id, t.order_id, t.occurred_at),
    index('ix_order_event_type').on(t.environment_id, t.type, t.occurred_at.desc()),
  ],
);
export type OrderEventRow = typeof orderEvent.$inferSelect;

// F18.6 fulfillments (§5.5, §5.6).
export const FULFILLMENT_STATUSES = [
  'waiting_for_approval',
  'pending',
  'fulfilled',
  'shipped',
  'ready_for_pickup',
  'delivered',
  'cancelled',
] as const;
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];
export const FULFILLMENT_DELIVERY_TYPES = [
  'shipping',
  'collection_point',
  'pickup_point',
  'local_delivery',
  'digital',
  'none',
] as const;
export type FulfillmentDeliveryType = (typeof FULFILLMENT_DELIVERY_TYPES)[number];
export const FULFILLMENT_SOURCES = [
  'manual',
  'auto_digital',
  'auto_gift_card',
  'auto_service',
  'wms',
  'api',
  'import',
] as const;
export type FulfillmentSource = (typeof FULFILLMENT_SOURCES)[number];

export const orderFulfillment = pgTable(
  'order_fulfillment',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id, { onDelete: 'cascade' }),
    number: text('number').notNull(),
    sequence: integer('sequence').notNull(),
    status: text('status').$type<FulfillmentStatus>().notNull(),
    warehouse_id: uuid('warehouse_id').references(() => warehouse.id, { onDelete: 'restrict' }),
    delivery_type: text('delivery_type').$type<FulfillmentDeliveryType>().notNull(),
    source: text('source').$type<FulfillmentSource>().notNull().default('manual'),
    carrier: text('carrier'),
    tracking_number: text('tracking_number'),
    tracking_url: text('tracking_url'),
    shipping_method_name: text('shipping_method_name'),
    pickup_code: text('pickup_code'),
    picked_up_by_name: text('picked_up_by_name'),
    notify_customer: boolean('notify_customer').notNull().default(true),
    stock_exceeded: boolean('stock_exceeded').notNull().default(false),
    total_weight_grams: numeric('total_weight_grams', { precision: 12, scale: 3 }),
    packing_slip_asset_id: uuid('packing_slip_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    approved_at: timestamptz('approved_at'),
    approved_by_type: text('approved_by_type').$type<ActorType>(),
    approved_by_id: uuid('approved_by_id'),
    fulfilled_at: timestamptz('fulfilled_at'),
    shipped_at: timestamptz('shipped_at'),
    ready_for_pickup_at: timestamptz('ready_for_pickup_at'),
    delivered_at: timestamptz('delivered_at'),
    cancelled_at: timestamptz('cancelled_at'),
    cancel_reason: text('cancel_reason'),
    restocked_warehouse_id: uuid('restocked_warehouse_id').references(() => warehouse.id, {
      onDelete: 'set null',
    }),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('ful_status_enum', t.status, FULFILLMENT_STATUSES),
    oneOf('ful_delivery_type_enum', t.delivery_type, FULFILLMENT_DELIVERY_TYPES),
    oneOf('ful_source_enum', t.source, FULFILLMENT_SOURCES),
    check('ful_sequence_positive', sql`${t.sequence} >= 1`),
    check('ful_carrier_length', sql`char_length(${t.carrier}) <= 40`),
    check('ful_tracking_number_length', sql`char_length(${t.tracking_number}) <= 100`),
    check('ful_tracking_url_length', sql`char_length(${t.tracking_url}) <= 2000`),
    check('ful_pickup_code_format', sql`${t.pickup_code} ~ '^[0-9]{6}$'`),
    check('ful_picked_up_by_length', sql`char_length(${t.picked_up_by_name}) <= 200`),
    check('ful_cancel_reason_length', sql`char_length(${t.cancel_reason}) <= 500`),
    uniqueIndex('ux_ful_number').on(t.environment_id, t.number),
    uniqueIndex('ux_ful_sequence').on(t.order_id, t.sequence),
    uniqueIndex('ux_ful_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_ful_order').on(t.environment_id, t.order_id, t.sequence),
    index('ix_ful_status').on(t.environment_id, t.status, t.created_at),
    index('ix_ful_warehouse').on(t.environment_id, t.warehouse_id, t.status),
    index('ix_ful_tracking').on(t.environment_id, t.tracking_number),
  ],
);
export type OrderFulfillmentRow = typeof orderFulfillment.$inferSelect;

export const orderFulfillmentLine = pgTable(
  'order_fulfillment_line',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    fulfillment_id: uuid('fulfillment_id')
      .notNull()
      .references(() => orderFulfillment.id, { onDelete: 'cascade' }),
    order_line_id: uuid('order_line_id')
      .notNull()
      .references(() => orderLine.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
    quantity_returned: integer('quantity_returned').notNull().default(0),
    stock_id: uuid('stock_id'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('fln_quantity_positive', sql`${t.quantity} > 0`),
    check('fln_quantity_returned', sql`${t.quantity_returned} BETWEEN 0 AND ${t.quantity}`),
    uniqueIndex('ux_fln_line').on(t.fulfillment_id, t.order_line_id),
    index('ix_fln_order_line').on(t.environment_id, t.order_line_id),
  ],
);
export type OrderFulfillmentLineRow = typeof orderFulfillmentLine.$inferSelect;

// F18.9 refunds (§5.11, §5.12). `reason_id` (return_reason, F18.11), `return_id`, `edit_id`,
// `gift_card_id`, `store_credit_transaction_id` and `credit_note_id` are plain uuids until their
// tables exist.
export const REFUND_STATES = ['granted', 'pending', 'succeeded', 'failed', 'cancelled'] as const;
export type RefundState = (typeof REFUND_STATES)[number];
export const REFUND_METHODS = ['original_payment', 'store_credit', 'gift_card', 'manual'] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];
export const REFUND_REASON_CODES = [
  'return',
  'cancellation',
  'order_edit',
  'goodwill',
  'shipping_delay',
  'damaged',
  'price_adjustment',
  'duplicate_charge',
  'fraud',
  'other',
] as const;
export type RefundReasonCode = (typeof REFUND_REASON_CODES)[number];

/** One part of a refund executed on a payment transaction (§5.11 `transaction_allocations`). */
export type RefundAllocation = {
  transaction_id: string;
  amount: string;
  status: 'pending' | 'succeeded' | 'failed';
  psp_reference?: string | null;
  transaction_event_id?: string | null;
  failure_reason?: string | null;
};

/** F18 §5.11 `order_refund`: a granted refund and its execution. */
export const orderRefund = pgTable(
  'order_refund',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id, { onDelete: 'cascade' }),
    status: text('status').$type<RefundState>().notNull().default('granted'),
    method: text('method').$type<RefundMethod>().notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    lines_amount: moneyZero('lines_amount'),
    shipping_amount: moneyZero('shipping_amount'),
    fees_amount: moneyZero('fees_amount'),
    adjustment_amount: moneyZero('adjustment_amount'),
    amount: money('amount').notNull(),
    amount_net: money('amount_net').notNull(),
    tax_amount: money('tax_amount').notNull(),
    store_credit_bonus_amount: moneyZero('store_credit_bonus_amount'),
    /** Settles value removed from the order totals (partial cancellation, edit): not counted against `total_gross`. */
    is_settlement: boolean('is_settlement').notNull().default(false),
    reason: text('reason'),
    reason_code: text('reason_code').$type<RefundReasonCode>().notNull().default('other'),
    reason_id: uuid('reason_id'),
    reason_customer_visible: boolean('reason_customer_visible').notNull().default(false),
    return_id: uuid('return_id'),
    edit_id: uuid('edit_id').references((): AnyPgColumn => orderEdit.id, { onDelete: 'set null' }),
    transaction_id: uuid('transaction_id').references(() => paymentTransaction.id, {
      onDelete: 'set null',
    }),
    transaction_allocations: jsonb('transaction_allocations')
      .$type<RefundAllocation[]>()
      .notNull()
      .default([]),
    gift_card_id: uuid('gift_card_id'),
    store_credit_transaction_id: uuid('store_credit_transaction_id'),
    manual_reference: text('manual_reference'),
    credit_note_id: uuid('credit_note_id'),
    notify_customer: boolean('notify_customer').notNull().default(true),
    requested_at: timestamptz('requested_at'),
    completed_at: timestamptz('completed_at'),
    failure_reason: text('failure_reason'),
    idempotency_key: text('idempotency_key'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('rfd_status_enum', t.status, REFUND_STATES),
    oneOf('rfd_method_enum', t.method, REFUND_METHODS),
    oneOf('rfd_reason_code_enum', t.reason_code, REFUND_REASON_CODES),
    check('rfd_amount_positive', sql`${t.amount} > 0`),
    check('rfd_fees_nonpositive', sql`${t.fees_amount} <= 0`),
    check('rfd_shipping_nonnegative', sql`${t.shipping_amount} >= 0`),
    check(
      'rfd_amount_parts',
      sql`${t.amount} = ${t.lines_amount} + ${t.shipping_amount} + ${t.fees_amount} + ${t.adjustment_amount}`,
    ),
    check('rfd_reason_length', sql`char_length(${t.reason}) <= 1000`),
    check('rfd_manual_reference_length', sql`char_length(${t.manual_reference}) <= 200`),
    check('rfd_failure_reason_length', sql`char_length(${t.failure_reason}) <= 1000`),
    uniqueIndex('ux_rfd_idempotency')
      .on(t.environment_id, t.idempotency_key)
      .where(sql`${t.idempotency_key} IS NOT NULL`),
    index('ix_rfd_order').on(t.environment_id, t.order_id, t.created_at),
    index('ix_rfd_status').on(t.environment_id, t.status),
    index('ix_rfd_transaction').on(t.environment_id, t.transaction_id),
    index('ix_rfd_return').on(t.environment_id, t.return_id),
  ],
);
export type OrderRefundRow = typeof orderRefund.$inferSelect;

/** F18 §5.16 `order_edit`: a staged edit of a placed order (slice F18.10). */
export const ORDER_EDIT_STATUSES = ['open', 'committed', 'discarded', 'expired'] as const;
export const orderEdit = pgTable(
  'order_edit',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id, { onDelete: 'cascade' }),
    status: text('status').$type<(typeof ORDER_EDIT_STATUSES)[number]>().notNull().default('open'),
    base_order_version: integer('base_order_version').notNull(),
    operations: jsonb('operations')
      .$type<Record<string, unknown>[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    reevaluate_discounts: boolean('reevaluate_discounts').notNull().default(false),
    recompute_shipping: boolean('recompute_shipping').notNull().default(false),
    preview: jsonb('preview').$type<Record<string, unknown>>(),
    reason: text('reason'),
    notify_customer: boolean('notify_customer').notNull().default(true),
    balance_action: jsonb('balance_action').$type<{
      type: string;
      mode: string | null;
      amount: string;
    }>(),
    expires_at: timestamptz('expires_at')
      .notNull()
      .default(sql`now() + interval '2 hours'`),
    committed_at: timestamptz('committed_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('order_edit_status_enum', t.status, ORDER_EDIT_STATUSES),
    check('order_edit_operations_max', sql`jsonb_array_length(${t.operations}) <= 200`),
    check('order_edit_reason_length', sql`${t.reason} IS NULL OR char_length(${t.reason}) <= 500`),
    uniqueIndex('ux_oed_open')
      .on(t.environment_id, t.order_id)
      .where(sql`${t.status} = 'open'`),
    index('ix_oed_order').on(t.environment_id, t.order_id, t.created_at),
  ],
);
export type OrderEditRow = typeof orderEdit.$inferSelect;

/** F18 §5.12 `order_refund_line`. */
export const orderRefundLine = pgTable(
  'order_refund_line',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    refund_id: uuid('refund_id')
      .notNull()
      .references(() => orderRefund.id, { onDelete: 'cascade' }),
    order_line_id: uuid('order_line_id')
      .notNull()
      .references(() => orderLine.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
    amount: money('amount').notNull(),
    amount_net: money('amount_net').notNull(),
    tax_amount: money('tax_amount').notNull(),
    is_amount_overridden: boolean('is_amount_overridden').notNull().default(false),
    is_cancellation: boolean('is_cancellation').notNull().default(false),
    reason: text('reason'),
    return_line_id: uuid('return_line_id'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('rfl_quantity_nonnegative', sql`${t.quantity} >= 0`),
    check('rfl_amount_nonnegative', sql`${t.amount} >= 0`),
    check('rfl_reason_length', sql`char_length(${t.reason}) <= 500`),
    uniqueIndex('ux_rfl_line').on(t.refund_id, t.order_line_id),
    index('ix_rfl_order_line').on(t.environment_id, t.order_line_id),
  ],
);
export type OrderRefundLineRow = typeof orderRefundLine.$inferSelect;

export const HOLD_RISK_LEVELS = ['none', 'medium', 'high'] as const;
export const EDIT_PAYMENT_MODES = [
  'payment_link',
  'charge_stored_method',
  'increase_authorization',
  'manual',
] as const;
export const EDIT_REFUND_MODES = ['auto_refund', 'grant_only'] as const;
export const RETURN_WINDOW_ANCHORS = ['delivered', 'fulfilled', 'placed'] as const;
export const RETURN_RESOLUTIONS = ['refund', 'store_credit', 'exchange'] as const;
export const RETURN_SHIPPING_PAYERS = ['customer', 'merchant', 'by_reason'] as const;
export const RETURN_LABEL_MODES = ['none', 'manual', 'auto'] as const;
export const INVOICE_PROVIDERS = ['none', 'internal', 'app', 'integration'] as const;
export const AUTO_INVOICE_TRIGGERS = [
  'never',
  'order_placed',
  'order_paid',
  'order_fulfilled',
] as const;
export const CREDIT_NOTE_MODES = ['never', 'auto', 'manual'] as const;

/** F18 §5.14 `channel_order_settings`: 1:1 per channel (S-05 ChannelSettingsProvider). */
export const channelOrderSettings = pgTable(
  'channel_order_settings',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .primaryKey()
      .references(() => channel.id, { onDelete: 'cascade' }),
    auto_confirm_orders: boolean('auto_confirm_orders').notNull().default(true),
    auto_confirm_requires_payment: boolean('auto_confirm_requires_payment')
      .notNull()
      .default(false),
    hold_risk_level: text('hold_risk_level')
      .$type<(typeof HOLD_RISK_LEVELS)[number]>()
      .notNull()
      .default('high'),
    risk_app_id: uuid('risk_app_id'),
    auto_fulfill_digital: boolean('auto_fulfill_digital').notNull().default(true),
    auto_fulfill_gift_cards: boolean('auto_fulfill_gift_cards').notNull().default(true),
    auto_fulfill_services: boolean('auto_fulfill_services').notNull().default(false),
    fulfillment_requires_approval: boolean('fulfillment_requires_approval')
      .notNull()
      .default(false),
    use_pending_fulfillment_step: boolean('use_pending_fulfillment_step').notNull().default(false),
    allow_unpaid_fulfillment: boolean('allow_unpaid_fulfillment').notNull().default(false),
    mark_shipped_on_label_purchase: boolean('mark_shipped_on_label_purchase')
      .notNull()
      .default(true),
    capture_on_fulfillment: boolean('capture_on_fulfillment').notNull().default(false),
    allow_mark_as_paid: boolean('allow_mark_as_paid').notNull().default(true),
    allow_unpaid_orders: boolean('allow_unpaid_orders').notNull().default(false),
    unpaid_order_expiry_minutes: integer('unpaid_order_expiry_minutes'),
    unpaid_reminder_offsets_minutes: integer('unpaid_reminder_offsets_minutes')
      .array()
      .notNull()
      .default(sql`'{1440,4320}'::integer[]`),
    delete_expired_orders_after_days: integer('delete_expired_orders_after_days').default(60),
    draft_order_expiry_days: integer('draft_order_expiry_days').default(30),
    draft_line_price_freeze_hours: integer('draft_line_price_freeze_hours').notNull().default(24),
    include_draft_order_in_voucher_usage: boolean('include_draft_order_in_voucher_usage')
      .notNull()
      .default(false),
    edit_window_minutes: integer('edit_window_minutes'),
    allow_edit_after_payment: boolean('allow_edit_after_payment').notNull().default(true),
    edit_additional_payment_mode: text('edit_additional_payment_mode')
      .$type<(typeof EDIT_PAYMENT_MODES)[number]>()
      .notNull()
      .default('payment_link'),
    edit_refund_mode: text('edit_refund_mode')
      .$type<(typeof EDIT_REFUND_MODES)[number]>()
      .notNull()
      .default('grant_only'),
    customer_cancel_window_minutes: integer('customer_cancel_window_minutes'),
    allow_customer_returns: boolean('allow_customer_returns').notNull().default(true),
    return_window_days: integer('return_window_days').notNull().default(30),
    return_window_anchor: text('return_window_anchor')
      .$type<(typeof RETURN_WINDOW_ANCHORS)[number]>()
      .notNull()
      .default('delivered'),
    return_requires_approval: boolean('return_requires_approval').notNull().default(true),
    require_refund_reason: boolean('require_refund_reason').notNull().default(false),
    allowed_return_resolutions: text('allowed_return_resolutions')
      .array()
      .notNull()
      .default(sql`'{refund,store_credit,exchange}'::text[]`),
    return_shipping_paid_by: text('return_shipping_paid_by')
      .$type<(typeof RETURN_SHIPPING_PAYERS)[number]>()
      .notNull()
      .default('by_reason'),
    return_shipping_fee_amount: money('return_shipping_fee_amount'),
    restocking_fee_percent: numeric('restocking_fee_percent', { precision: 7, scale: 4 })
      .notNull()
      .default('0'),
    return_label_mode: text('return_label_mode')
      .$type<(typeof RETURN_LABEL_MODES)[number]>()
      .notNull()
      .default('manual'),
    return_label_carrier_account_id: uuid('return_label_carrier_account_id'),
    return_label_service_code: text('return_label_service_code'),
    default_return_warehouse_id: uuid('default_return_warehouse_id').references(
      () => warehouse.id,
      { onDelete: 'set null' },
    ),
    return_ship_by_days: integer('return_ship_by_days').notNull().default(14),
    non_returnable_rules: jsonb('non_returnable_rules')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    store_credit_bonus_percent: numeric('store_credit_bonus_percent', { precision: 7, scale: 4 })
      .notNull()
      .default('0'),
    invoice_provider: text('invoice_provider')
      .$type<(typeof INVOICE_PROVIDERS)[number]>()
      .notNull()
      .default('none'),
    invoice_app_id: uuid('invoice_app_id'),
    invoice_integration_connection_id: uuid('invoice_integration_connection_id'),
    auto_issue_invoice_on: text('auto_issue_invoice_on')
      .$type<(typeof AUTO_INVOICE_TRIGGERS)[number]>()
      .notNull()
      .default('never'),
    auto_send_invoice: boolean('auto_send_invoice').notNull().default(true),
    credit_note_on_refund: text('credit_note_on_refund')
      .$type<(typeof CREDIT_NOTE_MODES)[number]>()
      .notNull()
      .default('auto'),
    proforma_for_unpaid: boolean('proforma_for_unpaid').notNull().default(false),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('cos_hold_risk_enum', t.hold_risk_level, HOLD_RISK_LEVELS),
    oneOf('cos_edit_payment_enum', t.edit_additional_payment_mode, EDIT_PAYMENT_MODES),
    oneOf('cos_edit_refund_enum', t.edit_refund_mode, EDIT_REFUND_MODES),
    oneOf('cos_anchor_enum', t.return_window_anchor, RETURN_WINDOW_ANCHORS),
    oneOf('cos_shipping_payer_enum', t.return_shipping_paid_by, RETURN_SHIPPING_PAYERS),
    oneOf('cos_label_mode_enum', t.return_label_mode, RETURN_LABEL_MODES),
    oneOf('cos_invoice_provider_enum', t.invoice_provider, INVOICE_PROVIDERS),
    oneOf('cos_auto_invoice_enum', t.auto_issue_invoice_on, AUTO_INVOICE_TRIGGERS),
    oneOf('cos_credit_note_enum', t.credit_note_on_refund, CREDIT_NOTE_MODES),
    check(
      'cos_ranges',
      sql`(${t.unpaid_order_expiry_minutes} IS NULL OR ${t.unpaid_order_expiry_minutes} BETWEEN 15 AND 43200)
        AND (${t.delete_expired_orders_after_days} IS NULL OR ${t.delete_expired_orders_after_days} BETWEEN 1 AND 3650)
        AND (${t.draft_order_expiry_days} IS NULL OR ${t.draft_order_expiry_days} BETWEEN 1 AND 365)
        AND ${t.draft_line_price_freeze_hours} BETWEEN 0 AND 720
        AND (${t.edit_window_minutes} IS NULL OR ${t.edit_window_minutes} BETWEEN 1 AND 525600)
        AND (${t.customer_cancel_window_minutes} IS NULL OR ${t.customer_cancel_window_minutes} BETWEEN 1 AND 10080)
        AND ${t.return_window_days} BETWEEN 0 AND 3650
        AND ${t.return_ship_by_days} BETWEEN 1 AND 90
        AND ${t.restocking_fee_percent} BETWEEN 0 AND 100
        AND ${t.store_credit_bonus_percent} BETWEEN 0 AND 100`,
    ),
  ],
);
export type ChannelOrderSettingsRow = typeof channelOrderSettings.$inferSelect;

export const ORDER_SEQUENCE_KINDS = [
  'order',
  'draft_order',
  'invoice',
  'credit_note',
  'proforma',
  'return',
  'stock_transfer',
  'stocktake',
] as const;
export type OrderSequenceKind = (typeof ORDER_SEQUENCE_KINDS)[number];

/** F18 §5.15 `order_number_sequence`: generic document sequences (§8.17). */
export const orderNumberSequence = pgTable(
  'order_number_sequence',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<OrderSequenceKind>().notNull(),
    scope_key: text('scope_key').notNull().default('environment'),
    period_key: text('period_key').notNull().default('all'),
    next_value: bigint('next_value', { mode: 'number' }).notNull(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({
      name: 'order_number_sequence_pk',
      columns: [t.environment_id, t.kind, t.scope_key, t.period_key],
    }),
    oneOf('ons_kind_enum', t.kind, ORDER_SEQUENCE_KINDS),
    check('ons_next_value_positive', sql`${t.next_value} >= 1`),
  ],
);
export type OrderNumberSequenceRow = typeof orderNumberSequence.$inferSelect;

// -------------------------------------------------------------------------------------------------
// F18.13 invoices and credit notes (§5.13)

export const INVOICE_KINDS = ['invoice', 'credit_note', 'proforma'] as const;
export const INVOICE_STATUSES = ['requested', 'issued', 'failed', 'voided'] as const;
/** Who produced one document (the channel setting `invoice_provider` adds `none`). */
export const DOCUMENT_PROVIDERS = [
  'internal',
  'app',
  'integration',
  'manual_upload',
  'external_url',
] as const;

/** One line of an invoice document (amounts as 4-decimal strings, negative on credit notes). */
export type InvoiceContentLine = {
  name: string;
  sku: string | null;
  quantity: number;
  unit_net: string;
  tax_rate: string;
  net: string;
  tax: string;
  gross: string;
};

/** What an invoice document contains (§5.13 `content_snapshot`, BR-F18-70). */
export type InvoiceContent = {
  seller: Record<string, unknown>;
  buyer: Record<string, unknown>;
  lines: InvoiceContentLine[];
  shipping: { name: string; net: string; tax: string; gross: string; tax_rate: string } | null;
  discount_amount: string;
  /** Credit notes: fees less the manual adjustment of the refund (0 on invoices). */
  adjustment_amount: string;
  tax_summary: { tax_rate: string; net: string; tax: string; gross: string }[];
  totals: { net: string; tax: string; gross: string };
  payment: { status: string; method: string | null; paid_at: string | null };
  notes: string | null;
};

/** §5.13 `order_invoice` (prefix `oin`): invoices, proformas and credit notes of an order. */
export const orderInvoice = pgTable(
  'order_invoice',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<(typeof INVOICE_KINDS)[number]>().notNull(),
    number: text('number'),
    status: text('status')
      .$type<(typeof INVOICE_STATUSES)[number]>()
      .notNull()
      .default('requested'),
    provider: text('provider').$type<(typeof DOCUMENT_PROVIDERS)[number]>().notNull(),
    // F04 apps have no table yet: a plain uuid.
    app_id: uuid('app_id'),
    integration_connection_id: uuid('integration_connection_id').references(
      () => integrationConnection.id,
      { onDelete: 'set null' },
    ),
    refund_id: uuid('refund_id').references((): AnyPgColumn => orderRefund.id, {
      onDelete: 'set null',
    }),
    corrects_invoice_id: uuid('corrects_invoice_id').references(
      (): AnyPgColumn => orderInvoice.id,
      { onDelete: 'set null' },
    ),
    issued_on: date('issued_on'),
    sale_date: date('sale_date'),
    due_on: date('due_on'),
    currency: char('currency', { length: 3 }).notNull(),
    total_net_amount: moneyZero('total_net_amount'),
    total_tax_amount: moneyZero('total_tax_amount'),
    total_gross_amount: moneyZero('total_gross_amount'),
    content_snapshot: jsonb('content_snapshot').$type<InvoiceContent>(),
    asset_id: uuid('asset_id').references(() => asset.id, { onDelete: 'set null' }),
    external_url: text('external_url'),
    external_id: text('external_id'),
    error_message: text('error_message'),
    attempts: integer('attempts').notNull().default(0),
    sent_at: timestamptz('sent_at'),
    sent_to: citext('sent_to'),
    sent_count: integer('sent_count').notNull().default(0),
    voided_at: timestamptz('voided_at'),
    void_reason: text('void_reason'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('oin_kind_enum', t.kind, INVOICE_KINDS),
    oneOf('oin_status_enum', t.status, INVOICE_STATUSES),
    oneOf('oin_provider_enum', t.provider, DOCUMENT_PROVIDERS),
    check(
      'oin_issued_number',
      sql`${t.status} NOT IN ('issued', 'voided') OR ${t.number} IS NOT NULL`,
    ),
    check(
      'oin_text_lengths',
      sql`(${t.number} IS NULL OR char_length(${t.number}) <= 64)
        AND (${t.external_url} IS NULL OR char_length(${t.external_url}) <= 2000)
        AND (${t.external_id} IS NULL OR char_length(${t.external_id}) <= 200)
        AND (${t.error_message} IS NULL OR char_length(${t.error_message}) <= 2000)
        AND (${t.void_reason} IS NULL OR char_length(${t.void_reason}) <= 500)`,
    ),
    check('oin_counts', sql`${t.sent_count} >= 0 AND ${t.attempts} >= 0`),
    uniqueIndex('ux_inv_number')
      .on(t.environment_id, t.kind, t.number)
      .where(sql`${t.number} IS NOT NULL`),
    index('ix_inv_order').on(t.environment_id, t.order_id),
    index('ix_inv_status').on(t.environment_id, t.status, t.created_at),
  ],
);
export type OrderInvoiceRow = typeof orderInvoice.$inferSelect;
