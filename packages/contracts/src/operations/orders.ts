// F18 §9 orders: the order resource and its read API, notes, tags and metadata (slice F18.1),
// channel order settings (§9.9) and number sequences, with their events (§10.1). Later slices add
// payment, cancellation and fulfillment operations. Handlers: apps/api/src/orders.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MAX_ORDER_TAGS = 50;
export const ORDER_TAG_PATTERN = /^[\p{L}\p{N} _:-]{1,64}$/u;
export const MAX_NOTE_LENGTH = 5000;
/** BR §5.4: notes are editable by their author for 24 hours. */
export const NOTE_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

export const ORDER_STATUS_VALUES = [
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
export const ORDER_ORIGIN_VALUES = ['checkout', 'draft', 'reissue', 'import', 'api'] as const;
export const ORDER_CHARGE_STATUS_VALUES = ['none', 'partial', 'full', 'overcharged'] as const;
export const ORDER_AUTHORIZE_STATUS_VALUES = ['none', 'partial', 'full'] as const;
export const ORDER_REFUND_STATUS_VALUES = ['none', 'partial', 'full'] as const;
export const ORDER_SHIPMENT_STATUS_VALUES = [
  'not_applicable',
  'none',
  'partially_shipped',
  'shipped',
  'partially_delivered',
  'delivered',
] as const;
export const ORDER_DELIVERY_TYPE_VALUES = [
  'shipping',
  'collection_point',
  'pickup_point',
  'local_delivery',
  'external',
  'none',
] as const;
export const ORDER_RISK_LEVEL_VALUES = ['unknown', 'low', 'medium', 'high'] as const;
export const ORDER_HOLD_REASON_VALUES = [
  'risk_review',
  'payment_review',
  'address_verification',
  'customer_request',
  'stock_issue',
  'manual',
] as const;
export const ORDER_CANCEL_REASON_VALUES = [
  'customer_request',
  'payment_failed',
  'payment_expired',
  'fraud',
  'out_of_stock',
  'duplicate',
  'staff_other',
  'edit_removed_all',
] as const;
export const FULFILLMENT_STATUS_VALUES = [
  'waiting_for_approval',
  'pending',
  'fulfilled',
  'shipped',
  'ready_for_pickup',
  'delivered',
  'cancelled',
] as const;
/** §9.1 `available_actions`: what the dashboard renders buttons from. */
export const ORDER_ACTION_VALUES = [
  'confirm',
  'fulfill',
  'capture',
  'void',
  'mark_as_paid',
  'send_payment_link',
  'refund',
  'return',
  'cancel',
  'cancel_items',
  'edit',
  'add_note',
  'hold',
  'release_hold',
  'request_invoice',
  'reactivate',
] as const;

const Json = z.record(z.string(), z.unknown());
/** `ord_…`, `#1042`, `number:1042` or `ext:<external_reference>`. */
const OrderReference = z.string().min(1).max(300);
const Reference = z.string().min(1).max(100);
const queryList = <T extends z.ZodType>(items: T, max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.split(',') : value),
    z.array(items).max(max),
  );
const Decimal = z.string();
const NetGross = z.object({ net: Decimal, gross: Decimal });
const Actor = z.object({ type: z.string(), id: z.string().nullable() });

export const OrderAddressSchema = z.object({
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  company_name: z.string().nullable(),
  street_address_1: z.string(),
  street_address_2: z.string().nullable(),
  city: z.string(),
  city_area: z.string().nullable(),
  postal_code: z.string().nullable(),
  country: z.string(),
  country_area: z.string().nullable(),
  phone: z.string().nullable(),
  vat_id: z.string().nullable(),
});
export type OrderAddress = z.infer<typeof OrderAddressSchema>;

export const OrderLineSchema = z.object({
  id: z.string(),
  sort: z.number().int(),
  variant_id: z.string().nullable(),
  product_id: z.string().nullable(),
  product_type_kind: z.string(),
  product_name: z.string(),
  variant_name: z.string(),
  translated_product_name: z.string().nullable(),
  translated_variant_name: z.string().nullable(),
  sku: z.string().nullable(),
  gtin: z.string().nullable(),
  attributes: z.array(
    z.object({ slug: z.string(), name: z.string(), values: z.array(z.string()) }),
  ),
  category_name: z.string().nullable(),
  brand_name: z.string().nullable(),
  thumbnail_asset_id: z.string().nullable(),
  is_shipping_required: z.boolean(),
  quantity: z.number().int(),
  quantity_cancelled: z.number().int(),
  quantity_fulfilled: z.number().int(),
  quantity_in_pending_fulfillments: z.number().int(),
  quantity_to_fulfill: z.number().int(),
  quantity_returned: z.number().int(),
  quantity_refunded: z.number().int(),
  quantity_allocated: z.number().int(),
  quantity_backordered: z.number().int(),
  undiscounted_unit_price: NetGross,
  unit_price: NetGross,
  unit_discount: z
    .object({
      amount: Decimal,
      type: z.string().nullable(),
      value: Decimal.nullable(),
      reason: z.string().nullable(),
    })
    .nullable(),
  line_subtotal: NetGross,
  order_discount_allocated: Decimal,
  total_price: NetGross,
  tax: z.object({
    rate: Decimal,
    amount: Decimal,
    class: z.string().nullable(),
    country: z.string().nullable(),
  }),
  is_gift: z.boolean(),
  is_gift_card: z.boolean(),
  is_preorder: z.boolean(),
  preorder_ships_on: z.string().nullable(),
  bundle_parent_line_id: z.string().nullable(),
  fulfillment_status: z.enum(['unfulfilled', 'partially_fulfilled', 'fulfilled', 'cancelled']),
  unit_cost: z.object({ amount: Decimal }).nullable(),
  is_price_overridden: z.boolean(),
  price_override_reason: z.string().nullable(),
  metadata: Json,
});
export type OrderLine = z.infer<typeof OrderLineSchema>;

export const OrderDiscountSchema = z.object({
  id: z.string(),
  scope: z.enum(['line', 'order', 'shipping']),
  line_id: z.string().nullable(),
  source: z.string(),
  source_id: z.string().nullable(),
  voucher_code: z.string().nullable(),
  name: z.string(),
  translated_name: z.string().nullable(),
  reason: z.string().nullable(),
  value_type: z.string(),
  value: Decimal,
  amount: Decimal,
  currency: z.string(),
  allocations: z.array(z.object({ line_id: z.string(), amount: Decimal })),
});

export const FulfillmentSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  number: z.string(),
  sequence: z.number().int(),
  status: z.enum(FULFILLMENT_STATUS_VALUES),
  warehouse: z.object({ id: z.string(), name: z.string() }).nullable(),
  delivery_type: z.string(),
  source: z.string(),
  lines: z.array(
    z.object({
      order_line_id: z.string(),
      quantity: z.number().int(),
      quantity_returned: z.number().int(),
    }),
  ),
  carrier: z.string().nullable(),
  tracking_number: z.string().nullable(),
  tracking_url: z.string().nullable(),
  shipping_method_name: z.string().nullable(),
  pickup_code_hint: z.string().nullable(),
  picked_up_by_name: z.string().nullable(),
  notify_customer: z.boolean(),
  stock_exceeded: z.boolean(),
  approved_at: z.string().nullable(),
  fulfilled_at: z.string().nullable(),
  shipped_at: z.string().nullable(),
  ready_for_pickup_at: z.string().nullable(),
  delivered_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  cancel_reason: z.string().nullable(),
  external_reference: z.string().nullable(),
  created_at: z.string(),
  version: z.number().int(),
});
export type Fulfillment = z.infer<typeof FulfillmentSchema>;

/** §5.11 refund values. */
export const REFUND_STATUS_VALUES = [
  'granted',
  'pending',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export const REFUND_METHOD_VALUES = [
  'original_payment',
  'store_credit',
  'gift_card',
  'manual',
] as const;
export const REFUND_REASON_CODE_VALUES = [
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
export const REFUND_SPLIT_MODE_VALUES = ['latest_first', 'proportional', 'manual'] as const;

export const RefundSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  status: z.enum(REFUND_STATUS_VALUES),
  method: z.enum(REFUND_METHOD_VALUES),
  currency: z.string(),
  lines_amount: Decimal,
  shipping_amount: Decimal,
  fees_amount: Decimal,
  adjustment_amount: Decimal,
  amount: Decimal,
  amount_net: Decimal,
  tax_amount: Decimal,
  store_credit_bonus_amount: Decimal,
  is_settlement: z.boolean(),
  reason: z.string().nullable(),
  reason_code: z.enum(REFUND_REASON_CODE_VALUES),
  reason_customer_visible: z.boolean(),
  lines: z.array(
    z.object({
      order_line_id: z.string(),
      quantity: z.number().int(),
      amount: Decimal,
      amount_net: Decimal,
      tax_amount: Decimal,
      is_amount_overridden: z.boolean(),
      is_cancellation: z.boolean(),
      reason: z.string().nullable(),
    }),
  ),
  transaction_allocations: z.array(
    z.object({
      transaction_id: z.string(),
      amount: Decimal,
      status: z.enum(['pending', 'succeeded', 'failed']),
      psp_reference: z.string().nullable(),
      failure_reason: z.string().nullable(),
    }),
  ),
  gift_card_id: z.string().nullable(),
  store_credit_transaction_id: z.string().nullable(),
  manual_reference: z.string().nullable(),
  notify_customer: z.boolean(),
  requested_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  failure_reason: z.string().nullable(),
  created_by: Actor.nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  version: z.number().int(),
});
export type Refund = z.infer<typeof RefundSchema>;

export const OrderTotalsSchema = z.object({
  undiscounted_subtotal: NetGross,
  subtotal: NetGross,
  order_discount: Decimal,
  line_discount: Decimal,
  shipping: z.object({
    net: Decimal,
    gross: Decimal,
    undiscounted_gross: Decimal,
    tax_rate: Decimal,
    tax: Decimal,
    discount: Decimal,
  }),
  total: NetGross,
  undiscounted_total: NetGross,
  tax: Decimal,
  total_discount: Decimal,
});

export const OrderPaymentSchema = z.object({
  charge_status: z.enum(ORDER_CHARGE_STATUS_VALUES),
  authorize_status: z.enum(ORDER_AUTHORIZE_STATUS_VALUES),
  refund_status: z.enum(ORDER_REFUND_STATUS_VALUES),
  total_authorized: Decimal,
  total_charged: Decimal,
  total_refunded: Decimal,
  total_refund_pending: Decimal,
  total_granted_refund: Decimal,
  gift_card_tender: Decimal,
  store_credit_tender: Decimal,
  /** F18.12: exchange credit applied to an exchange order (§8.13). */
  exchange_credit_tender: Decimal.default('0'),
  charge_basis: Decimal,
  amount_due: Decimal,
  payment_method_summary: z.string().nullable(),
  payment_due_at: z.string().nullable(),
  /** §8.14 reminders sent for the current due date. */
  payment_reminders_sent: z.number().int(),
  /** §8.14 the due date passed with a partial payment (staff were alerted). */
  payment_overdue_at: z.string().nullable(),
});

export const OrderSchema = z.object({
  id: z.string(),
  number: z.string().nullable(),
  draft_number: z.string().nullable(),
  status: z.enum(ORDER_STATUS_VALUES),
  origin: z.enum(ORDER_ORIGIN_VALUES),
  reissue_reason: z.string().nullable(),
  original_order_id: z.string().nullable(),
  channel: z.object({
    id: z.string(),
    slug: z.string(),
    code: z.string(),
    currency: z.string(),
    color: z.string().nullable(),
  }),
  customer: z
    .object({
      id: z.string().nullable(),
      email: z.string().nullable(),
      first_name: z.string().nullable(),
      last_name: z.string().nullable(),
      is_guest: z.boolean(),
    })
    .nullable(),
  customer_email: z.string().nullable(),
  customer_phone: z.string().nullable(),
  customer_locale: z.string(),
  customer_note: z.string().nullable(),
  /** What the shopper entered at checkout (F15): the message for the recipient, the PO number. */
  gift_message: z.string().nullable(),
  purchase_order_number: z.string().nullable(),
  billing_address: OrderAddressSchema.nullable(),
  shipping_address: OrderAddressSchema.nullable(),
  requires_shipping: z.boolean(),
  currency: z.string(),
  prices_entered_with_tax: z.boolean(),
  display_gross_prices: z.boolean(),
  lines: z.array(OrderLineSchema),
  discounts: z.array(OrderDiscountSchema),
  delivery: z.object({
    type: z.enum(ORDER_DELIVERY_TYPE_VALUES),
    method: z.object({ id: z.string().nullable(), name: z.string().nullable() }).nullable(),
    collection_point_warehouse_id: z.string().nullable(),
    snapshot: Json.nullable(),
    estimate: z.object({ min_date: z.string().nullable(), max_date: z.string().nullable() }),
    total_weight_grams: Decimal,
  }),
  totals: OrderTotalsSchema,
  payment: OrderPaymentSchema,
  shipment_status: z.enum(ORDER_SHIPMENT_STATUS_VALUES),
  fulfillments: z.array(FulfillmentSchema),
  refunds: z.array(RefundSchema),
  risk: z.object({
    level: z.enum(ORDER_RISK_LEVEL_VALUES),
    score: Decimal.nullable(),
    signals: z.array(Json),
  }),
  is_on_hold: z.boolean(),
  hold: z
    .object({
      reason: z.enum(ORDER_HOLD_REASON_VALUES),
      note: z.string().nullable(),
      held_at: z.string().nullable(),
      held_by: Actor.nullable(),
    })
    .nullable(),
  tags: z.array(z.string()),
  is_test: z.boolean(),
  public_token: z.string(),
  external_reference: z.string().nullable(),
  lines_count: z.number().int(),
  items_quantity: z.number().int(),
  placed_at: z.string().nullable(),
  confirmed_at: z.string().nullable(),
  paid_at: z.string().nullable(),
  fulfilled_at: z.string().nullable(),
  delivered_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  cancel_reason: z.enum(ORDER_CANCEL_REASON_VALUES).nullable(),
  cancel_note: z.string().nullable(),
  expired_at: z.string().nullable(),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
  available_actions: z.array(z.enum(ORDER_ACTION_VALUES)),
});
export type Order = z.infer<typeof OrderSchema>;

export const OrderSummarySchema = z.object({
  id: z.string(),
  number: z.string().nullable(),
  status: z.enum(ORDER_STATUS_VALUES),
  origin: z.enum(ORDER_ORIGIN_VALUES),
  placed_at: z.string().nullable(),
  customer: z.object({
    id: z.string().nullable(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    is_guest: z.boolean(),
  }),
  channel: z.object({
    id: z.string(),
    code: z.string(),
    slug: z.string(),
    color: z.string().nullable(),
  }),
  charge_status: z.enum(ORDER_CHARGE_STATUS_VALUES),
  authorize_status: z.enum(ORDER_AUTHORIZE_STATUS_VALUES),
  refund_status: z.enum(ORDER_REFUND_STATUS_VALUES),
  shipment_status: z.enum(ORDER_SHIPMENT_STATUS_VALUES),
  total: z.object({ amount: Decimal, currency: z.string() }),
  items_quantity: z.number().int(),
  delivery_type: z.enum(ORDER_DELIVERY_TYPE_VALUES),
  shipping_method_name: z.string().nullable(),
  tags: z.array(z.string()),
  risk_level: z.enum(ORDER_RISK_LEVEL_VALUES),
  is_on_hold: z.boolean(),
  is_test: z.boolean(),
  promised_delivery_max_on: z.string().nullable(),
  external_reference: z.string().nullable(),
  metadata: Json,
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type OrderSummary = z.infer<typeof OrderSummarySchema>;

export const OrderEventSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  type: z.string(),
  occurred_at: z.string(),
  actor: Actor,
  message: z.string().nullable(),
  is_customer_visible: z.boolean(),
  data: Json,
  fulfillment_id: z.string().nullable(),
  refund_id: z.string().nullable(),
  transaction_id: z.string().nullable(),
  related_order_id: z.string().nullable(),
  edited_at: z.string().nullable(),
});
export type OrderEvent = z.infer<typeof OrderEventSchema>;

// ---------------------------------------------------------------------------------------------
// §9.2 read & general

const StatusFilter = queryList(z.enum(ORDER_STATUS_VALUES), ORDER_STATUS_VALUES.length);

export const orderList = registry.define({
  name: 'order.list',
  surface: 'admin',
  kind: 'list',
  title: 'List orders',
  summary:
    'Orders (drafts excluded unless `status` asks for them), newest placed first by default. `search` matches number, email, customer name, phone, SKU, city, postal code and external reference; `#1042` matches the number exactly. Filter (predicate) by number, status, origin, channel_id, customer_id, customer_email, charge_status, authorize_status, refund_status, shipment_status, delivery_type, risk_level, is_on_hold, is_test, total_gross, placed_at and currency; `status`, `channel_ids`, `tags_any`, `tags_all`, `tags_none` and `country` are separate arguments. Channel-restricted callers see only their channels. Sort by number, placed_at, total_gross, customer, status or updated_at.',
  input: listInput({
    status: StatusFilter.optional(),
    channel_ids: queryList(Reference, 50).optional(),
    tags_any: queryList(z.string().max(64), 50).optional(),
    tags_all: queryList(z.string().max(64), 50).optional(),
    tags_none: queryList(z.string().max(64), 50).optional(),
    country: queryList(z.string().length(2), 50).optional(),
  }),
  output: listOutput(OrderSummarySchema),
  permissions: ['orders:read'],
  channelScoped: true,
});

export const orderGet = registry.define({
  name: 'order.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an order',
  summary:
    'One order with its lines, discounts, totals, payment and shipment state, fulfillments and the actions available to the caller. `id` is `ord_…`, `#1042`, `number:1042` or `ext:<external_reference>`. An order of a channel the caller may not see is NOT_FOUND.',
  input: z.object({ id: OrderReference }),
  output: OrderSchema,
  permissions: ['orders:read'],
  channelScoped: true,
});

export const orderTimeline = registry.define({
  name: 'order.timeline',
  surface: 'admin',
  kind: 'list',
  title: 'Order timeline',
  summary:
    'The business history of an order (payment, fulfillment, note, status and system events), newest first. `types` keeps only these event types. The timeline of a draft order needs `draft_orders:read` as well.',
  input: listInput({
    id: OrderReference,
    types: queryList(z.string().max(64), 60).optional(),
  }),
  output: listOutput(OrderEventSchema),
  permissions: ['orders:read'],
  channelScoped: true,
  http: { method: 'GET', path: '/order/{id}/timeline' },
});

export const orderAddNote = registry.define({
  name: 'order.add_note',
  surface: 'admin',
  kind: 'create',
  title: 'Add a note to an order',
  summary:
    'A note of 1 to 5000 characters on the order timeline. `is_customer_visible` shows it in the storefront order timeline; `notify_customer` (visible notes only) asks for an email. A note on a draft order needs `draft_orders:write` as well; it stays on the order after completion and no event is emitted for it.',
  input: z.object({
    id: OrderReference,
    message: z.string().min(1).max(MAX_NOTE_LENGTH),
    is_customer_visible: z.boolean().default(false),
    notify_customer: z.boolean().default(false),
  }),
  output: OrderEventSchema,
  permissions: ['orders:write'],
  channelScoped: true,
  http: { method: 'POST', path: '/order/{id}/notes' },
});

export const orderUpdateNote = registry.define({
  name: 'order.update_note',
  surface: 'admin',
  kind: 'update',
  title: 'Update an order note',
  summary:
    'Edits a note within 24 hours of adding it (NOTE_EDIT_WINDOW_PASSED). Only the author can edit; `orders:manage_notes` also covers notes of others.',
  input: z.object({
    event_id: Reference,
    message: z.string().min(1).max(MAX_NOTE_LENGTH),
    is_customer_visible: z.boolean().optional(),
  }),
  output: OrderEventSchema,
  permissions: ['orders:write'],
  channelScoped: true,
  supportsExpectedVersion: false,
  http: { method: 'PATCH', path: '/order-note/{event_id}' },
});

export const orderDeleteNote = registry.define({
  name: 'order.delete_note',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an order note',
  summary:
    'Deletes a note within 24 hours of adding it (kept for the audit trail). Notes of other staff need `orders:manage_notes`.',
  input: z.object({ event_id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['orders:write'],
  channelScoped: true,
  destructive: true,
  http: { method: 'DELETE', path: '/order-note/{event_id}' },
});

export const orderUpdateMeta = registry.define({
  name: 'order.update_meta',
  surface: 'admin',
  kind: 'update',
  title: 'Update order tags and metadata',
  summary:
    'Changes what is not part of the commercial record: metadata keys (`null` deletes a key), tags (lowercased, at most 50), the external reference (unique) and the customer note. Accepts `expected_version`.',
  input: z.object({
    id: OrderReference,
    metadata: Json.optional(),
    private_metadata: Json.optional(),
    tags_add: z.array(z.string().min(1).max(64)).max(MAX_ORDER_TAGS).optional(),
    tags_remove: z.array(z.string().min(1).max(64)).max(MAX_ORDER_TAGS).optional(),
    external_reference: z.string().min(1).max(255).nullable().optional(),
    customer_note: z.string().max(2000).nullable().optional(),
  }),
  output: OrderSchema,
  permissions: ['orders:write'],
  channelScoped: true,
  supportsExpectedVersion: true,
  http: { method: 'PATCH', path: '/order/{id}' },
});

// ---------------------------------------------------------------------------------------------
// §9.2 payment (slice F18.3): capture, void and mark as paid through the F16 contracts

const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);

export const orderCapture = registry.define({
  name: 'order.capture',
  surface: 'admin',
  kind: 'action',
  title: 'Capture an order payment',
  summary:
    'Captures authorized payments of the order at the provider, oldest authorization first. `amount` defaults to what is authorized, up to the amount due. ORDER_ON_HOLD while the order is on hold; NOTHING_TO_CAPTURE without an authorization. The order payment status follows the provider result.',
  input: z.object({ id: OrderReference, amount: Money.optional() }),
  output: OrderSchema,
  permissions: ['payments:capture'],
  channelScoped: true,
  destructive: true,
  externalEffects: true,
});

export const orderVoid = registry.define({
  name: 'order.void',
  surface: 'admin',
  kind: 'action',
  title: 'Void order payment authorizations',
  summary:
    'Releases every remaining authorization of the order at the provider (void). NOTHING_TO_VOID when nothing is authorized.',
  input: z.object({ id: OrderReference }),
  output: OrderSchema,
  permissions: ['payments:capture'],
  channelScoped: true,
  destructive: true,
  externalEffects: true,
});

export const orderMarkAsPaid = registry.define({
  name: 'order.mark_as_paid',
  surface: 'admin',
  kind: 'action',
  title: 'Mark an order as paid',
  summary:
    'Records an offline payment (bank transfer, cash on delivery) on the order: `amount` defaults to the amount due, `reference` is the payment reference from the bank statement. MARK_AS_PAID_DISABLED when the channel does not allow it, NOTHING_DUE when nothing is due.',
  input: z.object({
    id: OrderReference,
    amount: Money.optional(),
    reference: z.string().min(1).max(255),
    note: z.string().max(1000).optional(),
  }),
  output: OrderSchema,
  permissions: ['payments:mark_as_paid'],
  channelScoped: true,
  destructive: true,
  http: { method: 'POST', path: '/order/{id}/mark-as-paid' },
});

// ---------------------------------------------------------------------------------------------
// §9.2 confirm, §9.4 cancellation (slice F18.5)

/** BR-F04-41 optimistic lock on order actions (§9: every mutation accepts it). */
const ExpectedVersion = z.number().int().min(1).optional();

export const orderConfirm = registry.define({
  name: 'order.confirm',
  surface: 'admin',
  kind: 'action',
  title: 'Confirm an order',
  summary:
    'Confirms an unconfirmed order: it becomes unfulfilled (or further, when it was already fulfilled by an import). STATE_TRANSITION when the order is not unconfirmed, ORDER_ON_HOLD while it is on hold.',
  input: z.object({ id: OrderReference, expected_version: ExpectedVersion }),
  output: OrderSchema,
  permissions: ['orders:write'],
  channelScoped: true,
  supportsExpectedVersion: true,
});

/** §8.8 what happens to captured funds of a cancellation. */
export const CANCEL_REFUND_MODES = ['auto', 'grant', 'none'] as const;
/** Cancel reasons a caller may give (`edit_removed_all` is set by the status engine only). */
const CancelReason = z.enum(ORDER_CANCEL_REASON_VALUES).exclude(['edit_removed_all']);

export const orderCancel = registry.define({
  name: 'order.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel an order',
  summary:
    'Cancels the whole order: pending fulfillments are cancelled, stock is released, vouchers and gift card or store credit tenders are released, open authorizations are voided and captured payments are refunded (`refund`: `auto` executes the refund, `grant` creates it for review, `none` leaves it to you; `auto` and `grant` need orders:refund). ORDER_HAS_FULFILLMENTS while a fulfillment is fulfilled, shipped, ready for pickup or delivered; STATE_TRANSITION when the order is already cancelled or expired.',
  input: z.object({
    id: OrderReference,
    reason: CancelReason,
    note: z.string().max(1000).optional(),
    refund: z.enum(CANCEL_REFUND_MODES).default('auto'),
    notify_customer: z.boolean().default(true),
    expected_version: ExpectedVersion,
  }),
  output: OrderSchema,
  permissions: ['orders:cancel'],
  channelScoped: true,
  destructive: true,
  externalEffects: true,
  moneyMoving: true,
  supportsExpectedVersion: true,
});

export const orderCancelLines = registry.define({
  name: 'order.cancel_lines',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel order items',
  summary:
    'Cancels unfulfilled units of order lines. The cancelled units’ exact share of the line total, tax and order discount is removed; other lines are not re-priced. The resulting overpayment is refunded per `refund` (`auto`, `grant` or `none`; the first two need orders:refund). QUANTITY_EXCEEDS_UNFULFILLED when a quantity is more than the line still has to fulfill.',
  input: z.object({
    id: OrderReference,
    lines: z
      .array(z.object({ order_line_id: z.string().min(1), quantity: z.number().int().min(1) }))
      .min(1)
      .max(1000),
    refund: z.enum(CANCEL_REFUND_MODES).default('auto'),
    notify_customer: z.boolean().default(true),
    expected_version: ExpectedVersion,
  }),
  output: OrderSchema,
  permissions: ['orders:cancel'],
  channelScoped: true,
  destructive: true,
  externalEffects: true,
  moneyMoving: true,
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/order/{id}/cancel-lines' },
});

// ---------------------------------------------------------------------------------------------
// §9.2 reactivation, §8.14 unpaid order lifecycle (slice F18.14)

export const orderReactivate = registry.define({
  name: 'order.reactivate',
  surface: 'admin',
  kind: 'action',
  title: 'Reactivate an expired order',
  summary:
    'Brings an expired order back after a late payment (bank transfer that arrived after the due date): stock is allocated again and the order continues as unfulfilled (or unconfirmed). STATE_TRANSITION when the order is not expired, ORDER_NOT_PAID when its payments do not cover the total, INSUFFICIENT_STOCK when a line cannot be allocated (refund the payment instead).',
  input: z.object({ id: OrderReference, expected_version: ExpectedVersion }),
  output: OrderSchema,
  permissions: ['orders:write'],
  channelScoped: true,
  supportsExpectedVersion: true,
});

// ---------------------------------------------------------------------------------------------
// §9.2 holds, §8.15 risk (slice F18.15)

export const orderPlaceHold = registry.define({
  name: 'order.place_hold',
  surface: 'admin',
  kind: 'action',
  title: 'Put an order on hold',
  summary:
    'Puts the order on hold: it cannot be confirmed, fulfilled or captured until the hold is released (cancellation, refunds, edits and notes still work). STATE_TRANSITION when the order is already on hold or closed (cancelled, expired, returned).',
  input: z.object({
    id: OrderReference,
    reason: z.enum(ORDER_HOLD_REASON_VALUES),
    note: z.string().max(1000).optional(),
    expected_version: ExpectedVersion,
  }),
  output: OrderSchema,
  permissions: ['orders:write'],
  channelScoped: true,
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/order/{id}/place-hold' },
});

export const orderReleaseHold = registry.define({
  name: 'order.release_hold',
  surface: 'admin',
  kind: 'action',
  title: 'Release an order hold',
  summary:
    'Releases the hold of the order; automatic confirmation resumes. STATE_TRANSITION when the order is not on hold.',
  input: z.object({
    id: OrderReference,
    note: z.string().max(1000).optional(),
    expected_version: ExpectedVersion,
  }),
  output: OrderSchema,
  permissions: ['orders:release_hold'],
  channelScoped: true,
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/order/{id}/release-hold' },
});

// ---------------------------------------------------------------------------------------------
// §9.5 fulfillment (slice F18.6)

const FulfillLines = z
  .array(z.object({ order_line_id: z.string().min(1), quantity: z.number().int().min(1) }))
  .min(1)
  .max(1000);
const Tracking = {
  tracking_number: z.string().min(1).max(100).optional(),
  tracking_url: z.url().max(2000).optional(),
  carrier: z.string().min(1).max(40).optional(),
};

export const orderFulfill = registry.define({
  name: 'order.fulfill',
  surface: 'admin',
  kind: 'action',
  title: 'Fulfill order items',
  summary:
    'Creates fulfillments for unfulfilled units: one per warehouse (`fulfillments[]`, or `warehouse_id` + `lines` for one; the warehouse defaults to where the lines are allocated). Each starts waiting for approval, pending or fulfilled per the channel settings; entering fulfilled deducts stock (F10) and, with `capture_on_fulfillment`, captures the payment. Errors: ORDER_NOT_PAID, ORDER_ON_HOLD, QUANTITY_EXCEEDS_UNFULFILLED, INSUFFICIENT_STOCK (unless `allow_stock_to_be_exceeded`), PREORDER_NOT_RELEASED, MIXED_FULFILLMENT_TYPES, BUNDLE_INCOMPLETE (a bundle that ships together leaves in whole bundles unless `allow_partial_bundle`).',
  input: z.object({
    id: OrderReference,
    warehouse_id: z.string().min(1).optional(),
    lines: FulfillLines.optional(),
    fulfillments: z
      .array(z.object({ warehouse_id: z.string().min(1).nullable(), lines: FulfillLines }))
      .min(1)
      .max(20)
      .optional(),
    ...Tracking,
    notify_customer: z.boolean().default(true),
    allow_stock_to_be_exceeded: z.boolean().default(false),
    mark_as_shipped: z.boolean().default(false),
    /** BR-F18-39: fulfil an unconfirmed order, confirming it. */
    confirm_order: z.boolean().default(false),
    /** BR-F18-41: fulfil components of a bundle separately. */
    allow_partial_bundle: z.boolean().default(false),
    external_reference: z.string().min(1).max(100).optional(),
    expected_version: ExpectedVersion,
  }),
  output: z.object({ fulfillments: z.array(FulfillmentSchema), order: OrderSchema }),
  permissions: ['orders:fulfill'],
  channelScoped: true,
  externalEffects: true,
  supportsExpectedVersion: true,
});

const fulfillmentAction = <I extends z.ZodRawShape, O extends z.ZodType = typeof FulfillmentSchema>(
  name: string,
  title: string,
  summary: string,
  input: I,
  output?: O,
) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: z.string().min(1) }).extend(input),
    output: (output ?? FulfillmentSchema) as O,
    permissions: ['orders:fulfill'],
    channelScoped: true,
  });

export const fulfillmentApprove = fulfillmentAction(
  'fulfillment.approve',
  'Approve a fulfillment',
  'Approves a fulfillment waiting for approval: it becomes pending, or fulfilled (stock deducted). STATE_TRANSITION when it is not waiting for approval, ORDER_ON_HOLD while the order is on hold.',
  { allow_stock_to_be_exceeded: z.boolean().default(false) },
);
export const fulfillmentConfirmPacked = fulfillmentAction(
  'fulfillment.confirm_packed',
  'Confirm a fulfillment as packed',
  'Moves a pending fulfillment to fulfilled (stock deducted), optionally with tracking. STATE_TRANSITION when it is not pending.',
  { ...Tracking, allow_stock_to_be_exceeded: z.boolean().default(false) },
);
export const fulfillmentSetTracking = fulfillmentAction(
  'fulfillment.set_tracking',
  'Set fulfillment tracking',
  'Sets the tracking number, URL and carrier of a fulfillment that is not cancelled. `tracking_number: null` clears it (F17 does so when the label that set it is voided).',
  {
    tracking_number: z.string().min(1).max(100).nullable(),
    tracking_url: z.url().max(2000).optional(),
    carrier: z.string().min(1).max(40).optional(),
    notify_customer: z.boolean().optional(),
  },
);
export const fulfillmentMarkShipped = fulfillmentAction(
  'fulfillment.mark_shipped',
  'Mark a fulfillment as shipped',
  'A fulfilled fulfillment was handed to the carrier. STATE_TRANSITION from any other status. `source: carrier` when carrier tracking reports it (F17).',
  {
    shipped_at: z.iso.datetime().optional(),
    notify_customer: z.boolean().optional(),
    source: z.enum(['manual', 'carrier']).optional(),
  },
);
export const fulfillmentMarkReadyForPickup = fulfillmentAction(
  'fulfillment.mark_ready_for_pickup',
  'Mark a fulfillment ready for pickup',
  'A click & collect fulfillment is ready at the pickup warehouse: a 6-digit pickup code is generated and returned (`pickup_code`). STATE_TRANSITION unless it is fulfilled with delivery type collection point.',
  {},
  FulfillmentSchema.extend({ pickup_code: z.string() }),
);
export const fulfillmentMarkDelivered = fulfillmentAction(
  'fulfillment.mark_delivered',
  'Mark a fulfillment as delivered',
  'The fulfillment reached the customer. A pickup (ready for pickup) needs the customer’s `pickup_code` (INVALID_PICKUP_CODE otherwise) and may record who picked it up.',
  {
    delivered_at: z.iso.datetime().optional(),
    pickup_code: z.string().max(6).optional(),
    picked_up_by_name: z.string().min(1).max(200).optional(),
    /** `carrier` when carrier tracking reports the delivery (F17 BR-F17-42). */
    source: z.enum(['manual', 'carrier']).optional(),
  },
);
export const fulfillmentCancel = registry.define({
  name: 'fulfillment.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a fulfillment',
  summary:
    'Cancels a fulfillment; its units become unfulfilled again and are allocated again. Units already deducted go back on hand when `restock` (into `restock_warehouse_id`, default the fulfillment warehouse). A shipped fulfillment needs `force` (lost or intercepted parcel); a delivered one cannot be cancelled (FULFILLMENT_DELIVERED, use a return).',
  input: z.object({
    id: z.string().min(1),
    restock: z.boolean().default(true),
    restock_warehouse_id: z.string().min(1).optional(),
    reason: z.string().max(500).optional(),
    force: z.boolean().default(false),
  }),
  output: FulfillmentSchema,
  permissions: ['orders:fulfill'],
  channelScoped: true,
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// §9.7 refunds (slice F18.9)

const SignedMoney = z.string().regex(/^-?\d{1,15}(\.\d{1,4})?$/);

/** The refund a caller asks for (§8.12): lines, shipping, fees, adjustment, method and split. */
const RefundRequest = {
  order_id: OrderReference,
  lines: z
    .array(
      z.object({
        order_line_id: z.string().min(1),
        /** 0 = an amount-only refund of the line (price adjustment). */
        quantity: z.number().int().min(0).max(100000),
        /** Overrides the computed amount (≤ what the line still has to refund). */
        amount: Money.optional(),
        reason: z.string().max(500).optional(),
      }),
    )
    .max(1000)
    .default([]),
  include_shipping: z.boolean().default(false),
  /** Shipping to refund; defaults to all refundable shipping with `include_shipping`. */
  shipping_amount: Money.optional(),
  /** Deductions (restocking, return shipping), a positive amount subtracted from the refund. */
  fees: Money.optional(),
  adjustment_amount: SignedMoney.optional(),
  method: z.enum(REFUND_METHOD_VALUES).default('original_payment'),
  split_mode: z.enum(REFUND_SPLIT_MODE_VALUES).default('latest_first'),
  /** `split_mode = manual`: the amount per transaction. */
  allocations: z
    .array(z.object({ transaction_id: z.string().min(1), amount: Money }))
    .max(50)
    .optional(),
  /** `method = gift_card`: credit the card(s) the order was paid with, or issue a new card. */
  gift_card_target: z.enum(['original', 'new']).optional(),
};

const RefundInstrumentSchema = z.object({
  type: z.enum(['transaction', 'gift_card', 'store_credit', 'manual']),
  transaction_id: z.string().nullable(),
  name: z.string().nullable(),
});

export const RefundCalculationSchema = z.object({
  currency: z.string(),
  lines: z.array(
    z.object({
      order_line_id: z.string(),
      quantity: z.number().int(),
      amount: Decimal,
      net: Decimal,
      tax: Decimal,
      is_amount_overridden: z.boolean(),
      remaining: Decimal,
    }),
  ),
  shipping: Decimal,
  fees: Decimal,
  adjustment: Decimal,
  amount: Decimal,
  net: Decimal,
  tax: Decimal,
  store_credit_bonus: Decimal,
  allocations: z.array(
    z.object({
      instrument: RefundInstrumentSchema,
      amount: Decimal,
      available: Decimal.nullable(),
    }),
  ),
  caps: z.object({
    remaining_refundable: Decimal,
    refundable_shipping: Decimal,
    original_payment_available: Decimal,
  }),
  warnings: z.array(z.enum(['ITEMS_NOT_RETURNED'])),
});
export type RefundCalculation = z.infer<typeof RefundCalculationSchema>;

export const orderRefundCalculate = registry.define({
  name: 'order_refund.calculate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Calculate a refund',
  summary:
    'Previews a refund without saving it: each line’s exact share (refunding all units over any number of refunds sums to the line total), shipping, fees, adjustment, tax and how the amount is split over the payment transactions (`latest_first`, `proportional` or `manual` per transaction). Only fulfilled units can be refunded by quantity (REFUND_UNFULFILLED_USE_CANCEL: cancel unfulfilled units instead); `quantity = 0` with an `amount` refunds part of a line. AMOUNT_GREATER_THAN_AVAILABLE (with `available`) when the refund exceeds what is left to refund or what the payments can return; SHIPPING_COSTS_ALREADY_GRANTED when no shipping is left.',
  input: z.object(RefundRequest),
  output: RefundCalculationSchema,
  permissions: ['orders:refund'],
  channelScoped: true,
  http: { method: 'POST', path: '/order-refund/calculate' },
});

export const orderRefundCreate = registry.define({
  name: 'order_refund.create',
  surface: 'admin',
  kind: 'create',
  title: 'Refund an order',
  summary:
    'Grants a refund (as `order_refund.calculate` computes it) and, with `execute` (default), executes it: to the original payment through the provider per transaction (the refund is pending until every part succeeded), to store credit or a gift card (needs store_credit:write or gift_cards:write), or recorded as a manual (offline) refund. `execute = false` saves it as granted for someone else to execute. NOTHING_TO_REFUND when nothing was paid with the original payment, STORE_CREDIT_REQUIRES_CUSTOMER for a guest order. Use `order.cancel_lines` for unfulfilled units.',
  input: z.object({
    ...RefundRequest,
    reason: z.string().max(1000).optional(),
    reason_code: z.enum(REFUND_REASON_CODE_VALUES).exclude(['cancellation']).default('other'),
    reason_customer_visible: z.boolean().default(false),
    notify_customer: z.boolean().default(true),
    manual_reference: z.string().min(1).max(200).optional(),
    execute: z.boolean().default(true),
    idempotency_key: z.string().min(1).max(200).optional(),
  }),
  output: RefundSchema,
  permissions: ['orders:refund'],
  channelScoped: true,
  externalEffects: true,
  moneyMoving: true,
  http: { method: 'POST', path: '/order-refund' },
});

export const orderRefundUpdate = registry.define({
  name: 'order_refund.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a granted refund',
  summary:
    'Changes the reason, reason code, customer visibility, notification or manual reference of a refund that is still granted (STATE_TRANSITION otherwise). Amounts cannot change: cancel the refund and grant a new one.',
  input: z.object({
    id: Reference,
    reason: z.string().max(1000).nullable().optional(),
    reason_code: z.enum(REFUND_REASON_CODE_VALUES).exclude(['cancellation']).optional(),
    reason_customer_visible: z.boolean().optional(),
    notify_customer: z.boolean().optional(),
    manual_reference: z.string().min(1).max(200).nullable().optional(),
  }),
  output: RefundSchema,
  permissions: ['orders:refund'],
  channelScoped: true,
});

const refundAction = <I extends z.ZodRawShape>(
  name: string,
  title: string,
  summary: string,
  input: I,
  extra: { destructive?: boolean; money?: boolean } = {},
) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: Reference }).extend(input),
    output: RefundSchema,
    permissions: ['orders:refund'],
    channelScoped: true,
    ...(extra.destructive ? { destructive: true } : {}),
    ...(extra.money ? { externalEffects: true, moneyMoving: true } : {}),
  });

export const orderRefundExecute = refundAction(
  'order_refund.execute',
  'Execute a granted refund',
  'Executes a granted refund with its method (STATE_TRANSITION unless it is granted). Original payment refunds are split over the transactions again with what is available now.',
  {},
  { money: true },
);
export const orderRefundRetry = refundAction(
  'order_refund.retry',
  'Retry a failed refund',
  'Requests the failed part of a failed original-payment refund again, or with `reroute_failed_to` executes the whole refund with another method instead (only when no part succeeded). STATE_TRANSITION unless the refund failed.',
  { reroute_failed_to: z.enum(['store_credit', 'manual', 'gift_card']).optional() },
  { money: true },
);
export const orderRefundCancel = refundAction(
  'order_refund.cancel',
  'Cancel a refund',
  'Cancels a granted refund, or abandons a failed one (its succeeded parts stay refunded). STATE_TRANSITION otherwise.',
  {},
  { destructive: true },
);

export const orderRefundRecordManual = registry.define({
  name: 'order_refund.record_manual',
  surface: 'admin',
  kind: 'action',
  title: 'Record a manual refund',
  summary:
    'Records money returned outside the platform (bank transfer, cash) as a succeeded manual refund of `amount`, with the transfer reference. Optional `lines` attribute it to order lines (their computed shares; `amount` must then cover them).',
  input: z.object({
    order_id: OrderReference,
    amount: Money,
    manual_reference: z.string().min(1).max(200),
    lines: RefundRequest.lines,
    include_shipping: z.boolean().default(false),
    reason: z.string().max(1000).optional(),
    reason_code: z.enum(REFUND_REASON_CODE_VALUES).exclude(['cancellation']).default('other'),
    reason_customer_visible: z.boolean().default(false),
    notify_customer: z.boolean().default(true),
  }),
  output: RefundSchema,
  permissions: ['orders:refund'],
  channelScoped: true,
  http: { method: 'POST', path: '/order-refund/record-manual' },
});

// ---------------------------------------------------------------------------------------------
// §9.9 settings

const Minutes = (min: number, max: number) => z.number().int().min(min).max(max);
const Percent = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/);

export const ChannelOrderSettingsSchema = z.object({
  channel_id: z.string(),
  auto_confirm_orders: z.boolean(),
  auto_confirm_requires_payment: z.boolean(),
  hold_risk_level: z.enum(['none', 'medium', 'high']),
  auto_fulfill_digital: z.boolean(),
  auto_fulfill_gift_cards: z.boolean(),
  auto_fulfill_services: z.boolean(),
  fulfillment_requires_approval: z.boolean(),
  use_pending_fulfillment_step: z.boolean(),
  allow_unpaid_fulfillment: z.boolean(),
  mark_shipped_on_label_purchase: z.boolean(),
  capture_on_fulfillment: z.boolean(),
  allow_mark_as_paid: z.boolean(),
  allow_unpaid_orders: z.boolean(),
  unpaid_order_expiry_minutes: z.number().int().nullable(),
  unpaid_reminder_offsets_minutes: z.array(z.number().int()),
  delete_expired_orders_after_days: z.number().int().nullable(),
  draft_order_expiry_days: z.number().int().nullable(),
  draft_line_price_freeze_hours: z.number().int(),
  include_draft_order_in_voucher_usage: z.boolean(),
  edit_window_minutes: z.number().int().nullable(),
  allow_edit_after_payment: z.boolean(),
  edit_additional_payment_mode: z.enum([
    'payment_link',
    'charge_stored_method',
    'increase_authorization',
    'manual',
  ]),
  edit_refund_mode: z.enum(['auto_refund', 'grant_only']),
  customer_cancel_window_minutes: z.number().int().nullable(),
  allow_customer_returns: z.boolean(),
  return_window_days: z.number().int(),
  return_window_anchor: z.enum(['delivered', 'fulfilled', 'placed']),
  return_requires_approval: z.boolean(),
  require_refund_reason: z.boolean(),
  allowed_return_resolutions: z.array(z.enum(['refund', 'store_credit', 'exchange'])),
  return_shipping_paid_by: z.enum(['customer', 'merchant', 'by_reason']),
  return_shipping_fee_amount: Decimal.nullable(),
  restocking_fee_percent: Decimal,
  return_label_mode: z.enum(['none', 'manual', 'auto']),
  return_ship_by_days: z.number().int(),
  store_credit_bonus_percent: Decimal,
  invoice_provider: z.enum(['none', 'internal', 'app', 'integration']),
  /** F18.13: the invoice app (`app_…`) and the F24 connection (`con_…`) of the provider. */
  invoice_app_id: z.string().nullable(),
  invoice_integration_connection_id: z.string().nullable(),
  auto_issue_invoice_on: z.enum(['never', 'order_placed', 'order_paid', 'order_fulfilled']),
  auto_send_invoice: z.boolean(),
  credit_note_on_refund: z.enum(['never', 'auto', 'manual']),
  proforma_for_unpaid: z.boolean(),
  version: z.number().int(),
  updated_at: z.string().nullable(),
});
export type ChannelOrderSettings = z.infer<typeof ChannelOrderSettingsSchema>;

export const channelOrderSettingsGet = registry.define({
  name: 'channel_order_settings.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get channel order settings',
  summary: 'The order policies of a channel (§5.14); defaults when the channel has no row yet.',
  input: z.object({ channel_id: Reference }),
  output: ChannelOrderSettingsSchema,
  permissions: ['channels:read'],
  http: { method: 'GET', path: '/channel/{channel_id}/order-settings' },
});

export const channelOrderSettingsUpdate = registry.define({
  name: 'channel_order_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update channel order settings',
  summary:
    'Changes order policies of a channel. Reminder offsets must be earlier than the unpaid order expiry. Accepts `expected_version`.',
  input: z.object({
    channel_id: Reference,
    auto_confirm_orders: z.boolean().optional(),
    auto_confirm_requires_payment: z.boolean().optional(),
    hold_risk_level: z.enum(['none', 'medium', 'high']).optional(),
    auto_fulfill_digital: z.boolean().optional(),
    auto_fulfill_gift_cards: z.boolean().optional(),
    auto_fulfill_services: z.boolean().optional(),
    fulfillment_requires_approval: z.boolean().optional(),
    use_pending_fulfillment_step: z.boolean().optional(),
    allow_unpaid_fulfillment: z.boolean().optional(),
    mark_shipped_on_label_purchase: z.boolean().optional(),
    capture_on_fulfillment: z.boolean().optional(),
    allow_mark_as_paid: z.boolean().optional(),
    allow_unpaid_orders: z.boolean().optional(),
    unpaid_order_expiry_minutes: Minutes(15, 43_200).nullable().optional(),
    unpaid_reminder_offsets_minutes: z.array(Minutes(1, 43_200)).max(10).optional(),
    delete_expired_orders_after_days: Minutes(1, 3650).nullable().optional(),
    draft_order_expiry_days: Minutes(1, 365).nullable().optional(),
    draft_line_price_freeze_hours: Minutes(0, 720).optional(),
    include_draft_order_in_voucher_usage: z.boolean().optional(),
    edit_window_minutes: Minutes(1, 525_600).nullable().optional(),
    allow_edit_after_payment: z.boolean().optional(),
    edit_additional_payment_mode: z
      .enum(['payment_link', 'charge_stored_method', 'increase_authorization', 'manual'])
      .optional(),
    edit_refund_mode: z.enum(['auto_refund', 'grant_only']).optional(),
    customer_cancel_window_minutes: Minutes(1, 10_080).nullable().optional(),
    allow_customer_returns: z.boolean().optional(),
    return_window_days: Minutes(0, 3650).optional(),
    return_window_anchor: z.enum(['delivered', 'fulfilled', 'placed']).optional(),
    return_requires_approval: z.boolean().optional(),
    require_refund_reason: z.boolean().optional(),
    allowed_return_resolutions: z
      .array(z.enum(['refund', 'store_credit', 'exchange']))
      .max(3)
      .optional(),
    return_shipping_paid_by: z.enum(['customer', 'merchant', 'by_reason']).optional(),
    return_shipping_fee_amount: z
      .string()
      .regex(/^\d{1,15}(\.\d{1,4})?$/)
      .nullable()
      .optional(),
    restocking_fee_percent: Percent.optional(),
    return_label_mode: z.enum(['none', 'manual', 'auto']).optional(),
    return_ship_by_days: Minutes(1, 90).optional(),
    store_credit_bonus_percent: Percent.optional(),
    invoice_provider: z.enum(['none', 'internal', 'app', 'integration']).optional(),
    invoice_app_id: Reference.nullable().optional(),
    invoice_integration_connection_id: Reference.nullable().optional(),
    auto_issue_invoice_on: z
      .enum(['never', 'order_placed', 'order_paid', 'order_fulfilled'])
      .optional(),
    auto_send_invoice: z.boolean().optional(),
    credit_note_on_refund: z.enum(['never', 'auto', 'manual']).optional(),
    proforma_for_unpaid: z.boolean().optional(),
  }),
  output: ChannelOrderSettingsSchema,
  permissions: ['orders:settings'],
  supportsExpectedVersion: true,
  http: { method: 'PATCH', path: '/channel/{channel_id}/order-settings' },
});

/** Kinds with a sequence of their own (fulfillments count per order, §8.17). */
export const ORDER_SEQUENCE_KIND_VALUES = [
  'order',
  'draft_order',
  'invoice',
  'credit_note',
  'return',
] as const;

export const orderNumberSequenceGet = registry.define({
  name: 'order_number_sequence.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get a number sequence',
  summary:
    'Where the sequence of a document kind stands for the current period: the next value and how the next number will look. `channel_id` is needed for channel-scoped formats.',
  input: z.object({
    kind: z.enum(ORDER_SEQUENCE_KIND_VALUES),
    channel_id: Reference.optional(),
  }),
  output: z.object({
    kind: z.string(),
    scope_key: z.string(),
    current_period: z.string(),
    next_value: z.number().int(),
    preview: z.string(),
  }),
  permissions: ['settings:read'],
  http: { method: 'GET', path: '/order-number-sequence/{kind}' },
});

// ---------------------------------------------------------------------------------------------
// §10.1 events

export const OrderEventDataSchema = OrderSchema.omit({
  private_metadata: true,
  public_token: true,
  available_actions: true,
});

const SAMPLE_MONEY = { net: '100.00', gross: '123.00' };
export const SAMPLE_ORDER_EVENT_DATA: z.input<typeof OrderEventDataSchema> = {
  id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
  number: '1042',
  draft_number: null,
  status: 'unfulfilled',
  origin: 'checkout',
  reissue_reason: null,
  original_order_id: null,
  channel: {
    id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    slug: 'ba',
    code: 'BA',
    currency: 'BAM',
    color: null,
  },
  customer: null,
  customer_email: 'anna@example.com',
  customer_phone: null,
  customer_locale: 'bs',
  customer_note: null,
  gift_message: null,
  purchase_order_number: null,
  billing_address: null,
  shipping_address: null,
  requires_shipping: true,
  currency: 'BAM',
  prices_entered_with_tax: true,
  display_gross_prices: true,
  lines: [],
  discounts: [],
  delivery: {
    type: 'shipping',
    method: null,
    collection_point_warehouse_id: null,
    snapshot: null,
    estimate: { min_date: null, max_date: null },
    total_weight_grams: '0.000',
  },
  totals: {
    undiscounted_subtotal: SAMPLE_MONEY,
    subtotal: SAMPLE_MONEY,
    order_discount: '0.00',
    line_discount: '0.00',
    shipping: {
      net: '0.00',
      gross: '0.00',
      undiscounted_gross: '0.00',
      tax_rate: '0.0000',
      tax: '0.00',
      discount: '0.00',
    },
    total: SAMPLE_MONEY,
    undiscounted_total: SAMPLE_MONEY,
    tax: '23.00',
    total_discount: '0.00',
  },
  payment: {
    charge_status: 'none',
    authorize_status: 'none',
    refund_status: 'none',
    total_authorized: '0.00',
    total_charged: '0.00',
    total_refunded: '0.00',
    total_refund_pending: '0.00',
    total_granted_refund: '0.00',
    gift_card_tender: '0.00',
    store_credit_tender: '0.00',
    exchange_credit_tender: '0.00',
    charge_basis: '123.00',
    amount_due: '123.00',
    payment_method_summary: null,
    payment_due_at: null,
    payment_reminders_sent: 0,
    payment_overdue_at: null,
  },
  shipment_status: 'none',
  fulfillments: [],
  refunds: [],
  risk: { level: 'unknown', score: null, signals: [] },
  is_on_hold: false,
  hold: null,
  tags: [],
  is_test: false,
  external_reference: null,
  lines_count: 0,
  items_quantity: 0,
  placed_at: '2026-12-02T10:15:00.000Z',
  confirmed_at: '2026-12-02T10:15:00.000Z',
  paid_at: null,
  fulfilled_at: null,
  delivered_at: null,
  cancelled_at: null,
  cancel_reason: null,
  cancel_note: null,
  expired_at: null,
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:15:00.000Z',
  updated_at: '2026-12-02T10:15:00.000Z',
};

/** An `order.*` event whose payload is the order snapshot (§10.1). */
export const orderEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F18',
    subjectType: 'order',
    description,
    data: OrderEventDataSchema,
    sample: SAMPLE_ORDER_EVENT_DATA,
    requiredPermission: 'orders:read',
    containsPii: true,
    channelScoped: true,
  });

export const orderUpdated = orderEvent(
  'order.updated',
  'An order changed (status, addresses, tags, metadata, customer link, payment status); `changes` lists the changed fields.',
);

export const orderCreated = orderEvent(
  'order.created',
  'An order was placed (checkout completion, draft completion or import); the snapshot of the new order.',
);

export const orderConfirmed = orderEvent(
  'order.confirmed',
  'An order was confirmed, manually or automatically (auto-confirmation, payment received).',
);
export const orderPaid = orderEvent(
  'order.paid',
  'The charged amount of an order first covered its charge basis (emitted once per order).',
);

export const orderCancelled = orderEvent(
  'order.cancelled',
  'An order was cancelled as a whole (`data.cancel_reason`, `data.cancel_note`).',
);
export const orderFulfilled = orderEvent(
  'order.fulfilled',
  'Every unit of an order that was not cancelled is fulfilled (status became fulfilled).',
);

export const orderExpired = orderEvent(
  'order.expired',
  'An unpaid order passed its payment due date and expired: stock and discounts were released (§8.14).',
);
export const orderReactivated = orderEvent(
  'order.reactivated',
  'An expired order was reactivated after a late payment; its stock is allocated again.',
);
export const orderPaymentOverdue = orderEvent(
  'order.payment_overdue',
  'The payment due date of a partially paid order passed (it does not expire); for staff alerts.',
);
export const orderPaidAfterExpiry = orderEvent(
  'order.paid_after_expiry',
  'A payment arrived for an expired order (late bank transfer); staff reactivate the order or refund the payment.',
);

export const orderHoldPlaced = orderEvent(
  'order.hold_placed',
  'An order was put on hold (`data.hold.reason`, `data.hold.note`): by staff or by the risk assessment.',
);
export const orderHoldReleased = orderEvent(
  'order.hold_released',
  'The hold of an order was released.',
);

export const orderRiskAssessed = eventRegistry.define({
  type: 'order.risk_assessed',
  emitterModule: 'F18',
  subjectType: 'order',
  description:
    'The fraud risk of a new order was assessed (§8.15) by the built-in scoring or the channel risk app.',
  data: z.object({
    order_id: z.string(),
    number: z.string().nullable(),
    level: z.enum(['low', 'medium', 'high']),
    score: Decimal,
    provider: z.string(),
    recommendation: z.enum(['accept', 'review', 'cancel']).nullable(),
    signals: z.array(
      z.object({ code: z.string(), label: z.string(), severity: z.string(), source: z.string() }),
    ),
  }),
  sample: {
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    number: '1042',
    level: 'medium',
    score: '35.00',
    provider: 'built_in',
    recommendation: null,
    signals: [
      {
        code: 'velocity_email',
        label: 'More than 3 orders from this email address in the last hour.',
        severity: 'high',
        source: 'built_in',
      },
    ],
  },
  requiredPermission: 'orders:read',
  channelScoped: true,
});

export const orderPaymentReminderDue = eventRegistry.define({
  type: 'order.payment_reminder_due',
  emitterModule: 'F18',
  subjectType: 'order',
  description:
    'A payment reminder of an unpaid order is due (§8.14, offsets of `unpaid_reminder_offsets_minutes` before `payment_due_at`); F19 sends the `order_payment_reminder` message. `payment_url` is null until order payment links exist.',
  data: z.object({
    order_id: z.string(),
    number: z.string().nullable(),
    customer_email: z.string().nullable(),
    customer_locale: z.string(),
    currency: z.string(),
    reminder_index: z.number().int(),
    payment_due_at: z.string(),
    amount_due: Decimal,
    payment_url: z.string().nullable(),
  }),
  sample: {
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    number: '1042',
    customer_email: 'ana@example.com',
    customer_locale: 'bs',
    currency: 'BAM',
    reminder_index: 1,
    payment_due_at: '2026-12-09T10:15:00.000Z',
    amount_due: '123.00',
    payment_url: null,
  },
  requiredPermission: 'orders:read',
  containsPii: true,
  channelScoped: true,
});

export const orderDeleted = eventRegistry.define({
  type: 'order.deleted',
  emitterModule: 'F18',
  subjectType: 'order',
  description:
    'An expired order without payments was deleted after `delete_expired_orders_after_days` (BR-F18-08).',
  data: z.object({ id: z.string(), number: z.string().nullable() }),
  sample: { id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE', number: '1042' },
  requiredPermission: 'orders:read',
  channelScoped: true,
});

export const draftOrderDeleted = eventRegistry.define({
  type: 'draft_order.deleted',
  emitterModule: 'F18',
  subjectType: 'order',
  description:
    'A draft order was deleted: by staff, or by the expiry job when `draft_expires_at` passed (`reason = expired`).',
  data: z.object({
    id: z.string(),
    draft_number: z.string().nullable(),
    reason: z.enum(['expired', 'deleted']),
  }),
  sample: { id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE', draft_number: 'D-17', reason: 'expired' },
  requiredPermission: 'draft_orders:read',
  channelScoped: true,
});

export const orderLinesCancelled = eventRegistry.define({
  type: 'order.lines_cancelled',
  emitterModule: 'F18',
  subjectType: 'order',
  description:
    'Units of order lines were cancelled (partial cancellation); `amount` is the gross amount removed from each line.',
  data: z.object({
    order_id: z.string(),
    number: z.string().nullable(),
    currency: z.string(),
    lines: z.array(
      z.object({ order_line_id: z.string(), quantity: z.number().int(), amount: Decimal }),
    ),
  }),
  sample: {
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    number: '1042',
    currency: 'BAM',
    lines: [{ order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE', quantity: 1, amount: '50.00' }],
  },
  requiredPermission: 'orders:read',
  channelScoped: true,
});

const SAMPLE_REFUND: z.input<typeof RefundSchema> = {
  id: 'rfd_2KqX7mQ2nWc9RtYb1KzLpE',
  order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
  status: 'succeeded',
  method: 'original_payment',
  currency: 'BAM',
  lines_amount: '33.33',
  shipping_amount: '0.00',
  fees_amount: '0.00',
  adjustment_amount: '0.00',
  amount: '33.33',
  amount_net: '28.49',
  tax_amount: '4.84',
  store_credit_bonus_amount: '0.00',
  is_settlement: false,
  reason: null,
  reason_code: 'damaged',
  reason_customer_visible: false,
  lines: [
    {
      order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE',
      quantity: 1,
      amount: '33.33',
      amount_net: '28.49',
      tax_amount: '4.84',
      is_amount_overridden: false,
      is_cancellation: false,
      reason: null,
    },
  ],
  transaction_allocations: [
    {
      transaction_id: 'txn_2KqX7mQ2nWc9RtYb1KzLpE',
      amount: '33.33',
      status: 'succeeded',
      psp_reference: 'RF-1',
      failure_reason: null,
    },
  ],
  gift_card_id: null,
  store_credit_transaction_id: null,
  manual_reference: null,
  notify_customer: true,
  requested_at: '2026-12-02T10:15:00.000Z',
  completed_at: '2026-12-02T10:15:01.000Z',
  failure_reason: null,
  created_by: { type: 'user', id: 'usr_2KqX7mQ2nWc9RtYb1KzLpE' },
  created_at: '2026-12-02T10:15:00.000Z',
  updated_at: '2026-12-02T10:15:01.000Z',
  version: 2,
};
const RefundEventSchema = z.object({
  refund: RefundSchema,
  order: z.object({ id: z.string(), number: z.string().nullable() }),
});
const refundEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F18',
    subjectType: 'order',
    description,
    data: RefundEventSchema,
    sample: { refund: SAMPLE_REFUND, order: { id: SAMPLE_REFUND.order_id, number: '1042' } },
    requiredPermission: 'orders:read',
    channelScoped: true,
  });
export const orderRefundGranted = refundEvent(
  'order.refund.granted',
  'A refund was granted (created), executed at once or kept for review.',
);
export const orderRefundUpdated = refundEvent(
  'order.refund.updated',
  'A granted refund changed (reason, notification, reference).',
);
export const orderRefundRequested = refundEvent(
  'order.refund.requested',
  'A refund was sent for execution (payment provider, store credit, gift card or manual record).',
);
export const orderRefundFailed = refundEvent(
  'order.refund.failed',
  'A part of a refund failed at the payment provider; it can be retried or rerouted.',
);
export const orderRefundCancelled = refundEvent(
  'order.refund.cancelled',
  'A granted refund was cancelled, or a failed one abandoned.',
);
export const orderRefunded = eventRegistry.define({
  type: 'order.refunded',
  emitterModule: 'F18',
  subjectType: 'order',
  description:
    'A refund succeeded (all its parts). `is_full` is true when everything the order cost has been refunded.',
  data: z.object({
    refund: RefundSchema,
    is_full: z.boolean(),
    amount: Decimal,
    method: z.enum(REFUND_METHOD_VALUES),
    lines: RefundSchema.shape.lines,
    totals: z.object({ total_gross: Decimal, total_refunded: Decimal }),
    order: z.object({ id: z.string(), number: z.string().nullable() }),
  }),
  sample: {
    refund: SAMPLE_REFUND,
    is_full: false,
    amount: '33.33',
    method: 'original_payment',
    lines: SAMPLE_REFUND.lines,
    totals: { total_gross: '100.00', total_refunded: '33.33' },
    order: { id: SAMPLE_REFUND.order_id, number: '1042' },
  },
  requiredPermission: 'orders:read',
  containsPii: false,
  channelScoped: true,
});

const FulfillmentEventSchema = z.object({
  fulfillment: FulfillmentSchema,
  order: z.object({
    id: z.string(),
    number: z.string().nullable(),
    status: z.enum(ORDER_STATUS_VALUES),
  }),
});
const SAMPLE_FULFILLMENT = {
  id: 'ful_2KqX7mQ2nWc9RtYb1KzLpE',
  order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
  number: '1042-1',
  sequence: 1,
  status: 'fulfilled' as const,
  warehouse: { id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE', name: 'Banja Luka' },
  delivery_type: 'shipping',
  source: 'manual',
  lines: [{ order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE', quantity: 1, quantity_returned: 0 }],
  carrier: null,
  tracking_number: null,
  tracking_url: null,
  shipping_method_name: 'Courier',
  pickup_code_hint: null,
  picked_up_by_name: null,
  notify_customer: true,
  stock_exceeded: false,
  approved_at: null,
  fulfilled_at: '2026-12-02T10:15:00.000Z',
  shipped_at: null,
  ready_for_pickup_at: null,
  delivered_at: null,
  cancelled_at: null,
  cancel_reason: null,
  external_reference: null,
  created_at: '2026-12-02T10:15:00.000Z',
  version: 1,
};
const fulfillmentEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F18',
    subjectType: 'order',
    description,
    data: FulfillmentEventSchema,
    sample: {
      fulfillment: SAMPLE_FULFILLMENT,
      order: { id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE', number: '1042', status: 'fulfilled' },
    },
    requiredPermission: 'orders:read',
    channelScoped: true,
  });
export const orderFulfillmentCreated = fulfillmentEvent(
  'order.fulfillment.created',
  'A fulfillment was created (any initial status).',
);
export const orderFulfillmentApproved = fulfillmentEvent(
  'order.fulfillment.approved',
  'A fulfillment waiting for approval was approved.',
);
export const orderFulfillmentFulfilled = fulfillmentEvent(
  'order.fulfillment.fulfilled',
  'A fulfillment entered fulfilled: its stock was deducted.',
);
export const orderFulfillmentShipped = fulfillmentEvent(
  'order.fulfillment.shipped',
  'A fulfillment was handed to the carrier.',
);
export const orderFulfillmentReadyForPickup = fulfillmentEvent(
  'order.fulfillment.ready_for_pickup',
  'A click & collect fulfillment is ready for pickup.',
);
export const orderFulfillmentDelivered = fulfillmentEvent(
  'order.fulfillment.delivered',
  'A fulfillment was delivered or picked up.',
);
export const orderFulfillmentCancelled = fulfillmentEvent(
  'order.fulfillment.cancelled',
  'A fulfillment was cancelled; its units are unfulfilled again.',
);
export const orderFulfillmentTrackingUpdated = fulfillmentEvent(
  'order.fulfillment.tracking_updated',
  'The tracking number, URL or carrier of a fulfillment changed.',
);

const NoteEventSchema = z.object({
  order_id: z.string(),
  event_id: z.string(),
  message: z.string().optional(),
  is_customer_visible: z.boolean(),
  notify_customer: z.boolean().optional(),
  author: Actor,
});
const noteEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F18',
    subjectType: 'order',
    description,
    data: NoteEventSchema,
    sample: {
      order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
      event_id: 'oev_2KqX7mQ2nWc9RtYb1KzLpE',
      message: 'Customer asked to deliver after 5 pm.',
      is_customer_visible: false,
      author: { type: 'user', id: null },
    },
    requiredPermission: 'orders:read',
    containsPii: true,
    channelScoped: true,
  });
export const orderNoteAdded = noteEvent('order.note_added', 'A note was added to an order.');
export const orderNoteUpdated = noteEvent('order.note_updated', 'A note of an order changed.');

export const channelOrderSettingsUpdated = eventRegistry.define({
  type: 'channel.order_settings_updated',
  emitterModule: 'F18',
  subjectType: 'channel',
  description: 'The order settings of a channel changed; `changes` lists the fields.',
  data: ChannelOrderSettingsSchema,
  sample: {
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    auto_confirm_orders: true,
    auto_confirm_requires_payment: false,
    hold_risk_level: 'high',
    auto_fulfill_digital: true,
    auto_fulfill_gift_cards: true,
    auto_fulfill_services: false,
    fulfillment_requires_approval: false,
    use_pending_fulfillment_step: false,
    allow_unpaid_fulfillment: false,
    mark_shipped_on_label_purchase: true,
    capture_on_fulfillment: false,
    allow_mark_as_paid: true,
    allow_unpaid_orders: false,
    unpaid_order_expiry_minutes: null,
    unpaid_reminder_offsets_minutes: [1440, 4320],
    delete_expired_orders_after_days: 60,
    draft_order_expiry_days: 30,
    draft_line_price_freeze_hours: 24,
    include_draft_order_in_voucher_usage: false,
    edit_window_minutes: null,
    allow_edit_after_payment: true,
    edit_additional_payment_mode: 'payment_link',
    edit_refund_mode: 'grant_only',
    customer_cancel_window_minutes: null,
    allow_customer_returns: true,
    return_window_days: 30,
    return_window_anchor: 'delivered',
    return_requires_approval: true,
    require_refund_reason: false,
    allowed_return_resolutions: ['refund', 'store_credit', 'exchange'],
    return_shipping_paid_by: 'by_reason',
    return_shipping_fee_amount: null,
    restocking_fee_percent: '0.0000',
    return_label_mode: 'manual',
    return_ship_by_days: 14,
    store_credit_bonus_percent: '0.0000',
    invoice_provider: 'none',
    invoice_app_id: null,
    invoice_integration_connection_id: null,
    auto_issue_invoice_on: 'never',
    auto_send_invoice: true,
    credit_note_on_refund: 'auto',
    proforma_for_unpaid: false,
    version: 1,
    updated_at: null,
  },
  requiredPermission: 'channels:read',
});

// F18.17 §8.19: moving orders to a customer and removing the personal data of an order.

export const orderReassignCustomer = registry.define({
  name: 'order.reassign_customer',
  surface: 'admin',
  kind: 'action',
  title: 'Move orders to a customer',
  summary:
    'Links up to 100 orders to a customer (§8.19, BR-F18-05): a guest claim or a merge of customers. Each order records `customer_changed` and emits `order.updated` with `changes.customer_id`; per-item results, an unknown order gives NOT_FOUND for that item.',
  input: z.object({
    order_ids: z.array(OrderReference).min(1).max(100),
    customer_id: OrderReference,
  }),
  output: z.object({
    results: z.array(
      z.object({ id: z.string(), ok: z.boolean(), error_code: z.string().nullable() }),
    ),
  }),
  permissions: ['orders:write', 'customers:write'],
  http: { method: 'POST', path: '/order/reassign-customer' },
});

export const orderAnonymize = registry.define({
  name: 'order.anonymize',
  surface: 'admin',
  kind: 'action',
  title: 'Anonymize an order',
  summary:
    'Removes the personal data of an order (§8.19) for an erasure request or the retention setting: the email becomes `anon-<hash>@anonymized.invalid`, phone, IP and user agent are cleared, the addresses keep country, region, city and the first two characters of the postal code, note text is redacted. Amounts, lines and invoices stay. Emits `order.anonymized`; an anonymized order stays anonymized.',
  input: z.object({ id: OrderReference }),
  output: OrderSchema,
  permissions: ['customers:erase'],
  destructive: true,
  http: { method: 'POST', path: '/order/{id}/anonymize' },
});

export const orderAnonymized = eventRegistry.define({
  type: 'order.anonymized',
  emitterModule: 'F18',
  subjectType: 'order',
  description: 'The personal data of an order was removed (§8.19); `data.id` is the order.',
  data: z.object({ id: z.string() }),
  sample: { id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE' },
  requiredPermission: 'orders:read',
  channelScoped: true,
});
