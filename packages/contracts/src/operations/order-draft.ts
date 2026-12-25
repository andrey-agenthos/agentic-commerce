import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { AddressInputSchema } from './customer.js';
import { DeliveryOptionSchema } from './delivery-options.js';
import { OrderInvoiceSchema } from './order-invoice.js';
import {
  OrderEventDataSchema,
  OrderSchema,
  OrderSummarySchema,
  SAMPLE_ORDER_EVENT_DATA,
} from './orders.js';
import { registry } from './registry.js';

// F18 §9.3 draft orders (slice F18.4): staff-built orders priced by the checkout pipeline in
// draft mode (F15.15 `pricing.calculate_document`, §8.6), with price overrides, manual discounts,
// vouchers and a delivery method, completed into a real order (BR-F18-20…26).

const Reference = z.string().min(1).max(300);
const ExpectedVersion = z.number().int().min(1).optional();
const Money = z
  .string()
  .regex(/^\d{1,15}(\.\d{1,4})?$/)
  .describe('A non-negative amount in the currency, at most 4 decimals.');
const Reason = z.string().trim().min(1).max(255);
const Metadata = z.record(z.string(), z.unknown());
const DraftAddress = AddressInputSchema.omit({ label: true });

export const DRAFT_ORDER_MISSING_VALUES = [
  'email',
  'billing_address',
  'shipping_address',
  'delivery',
  'lines',
  'taxes',
] as const;

export const DRAFT_ORDER_WARNING_VALUES = [
  'VARIANT_NOT_AVAILABLE_IN_CHANNEL',
  'VARIANT_DELETED',
  'DELIVERY_METHOD_INVALID',
  'VOUCHER_NOT_APPLICABLE',
] as const;

const DraftLineInput = z.object({
  variant_id: Reference,
  quantity: z.number().int().min(1).max(10_000),
  price_override: Money.optional(),
  price_override_reason: Reason.optional(),
  metadata: Metadata.optional(),
});

const ManualDiscountInput = z.object({
  scope: z.enum(['order', 'line']),
  line_id: Reference.optional(),
  value_type: z.enum(['fixed', 'percentage']),
  value: Money,
  reason: Reason,
});

const DeliveryInput = z.object({
  /** An F17 option id from `draft_order.delivery_options` (shipping, local delivery, collection point). */
  option_id: Reference,
  /** `<provider>:<external_id>` of `pickup_point.search`, for an option that needs one. */
  pickup_point_id: Reference.optional(),
  price_override: Money.optional(),
  reason: Reason.optional(),
});

/** The draft parts of an order (§9.3): what completion still needs and what the pricing found. */
export const DraftStateSchema = z.object({
  expires_at: z.iso.datetime().nullable(),
  prices_frozen_until: z.iso.datetime().nullable(),
  voucher_codes: z.array(
    z.object({
      code: z.string(),
      status: z.enum(['applied', 'inactive', 'invalid']),
      error_code: z.string().nullable(),
    }),
  ),
  /** Staff chose "No shipping required". */
  no_shipping: z.boolean(),
  /** BR-F18-23: empty when the draft can be completed. */
  missing: z.array(z.enum(DRAFT_ORDER_MISSING_VALUES)),
  warnings: z.array(
    z.object({
      code: z.enum(DRAFT_ORDER_WARNING_VALUES),
      line_id: z.string().nullable(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
  tax_status: z.enum(['not_calculated', 'calculated', 'estimated', 'error']),
  tax_error: z.string().nullable(),
  payment_link_outstanding: z.boolean(),
});

export const DraftOrderSchema = OrderSchema.extend({ draft: DraftStateSchema });
export type DraftOrder = z.output<typeof DraftOrderSchema>;

/** A row of the drafts list: the order summary with the draft number and expiry. */
export const DraftOrderSummarySchema = OrderSummarySchema.extend({
  draft_number: z.string().nullable(),
  draft_expires_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});
export type DraftOrderSummary = z.infer<typeof DraftOrderSummarySchema>;

const DraftReference = z.object({ id: Reference, expected_version: ExpectedVersion });

export const draftOrderList = registry.define({
  name: 'draft_order.list',
  surface: 'admin',
  kind: 'list',
  title: 'List draft orders',
  summary:
    'Draft orders newest first. `search` matches the draft number, email and customer name; filter by channel, customer, creator, creation time and expiry.',
  input: listInput({
    channel_ids: z.array(Reference).max(50).optional(),
    customer_id: Reference.optional(),
    created_by: Reference.optional(),
    expires_before: z.iso.datetime().optional(),
  }),
  output: listOutput(DraftOrderSummarySchema),
  permissions: ['draft_orders:read'],
  channelScoped: true,
});

export const draftOrderGet = registry.define({
  name: 'draft_order.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a draft order',
  summary:
    'One draft order with its lines, totals and what completion still needs (`draft.missing`).',
  input: z.object({ id: Reference }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:read'],
});

export const draftOrderCreate = registry.define({
  name: 'draft_order.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a draft order',
  summary:
    'Starts a draft order in a channel (§8.6) for a customer or an email, with optional addresses, lines (price overrides need a reason and `draft_orders:override_price`), voucher codes, manual discounts (need `discounts:apply_manual`) and a delivery method. `from_order_id` copies the lines of an order. Prices come from the checkout pipeline in draft mode; a variant without a channel listing is refused (VARIANT_NOT_IN_CHANNEL).',
  input: z.object({
    channel_id: Reference,
    customer_id: Reference.optional(),
    customer_email: z.email().max(254).optional(),
    customer_phone: z.string().max(40).optional(),
    billing_address: DraftAddress.optional(),
    shipping_address: DraftAddress.optional(),
    lines: z.array(DraftLineInput).max(250).default([]),
    voucher_codes: z.array(z.string().trim().min(1).max(100)).max(5).default([]),
    manual_discounts: z.array(ManualDiscountInput).max(50).default([]),
    delivery: DeliveryInput.optional(),
    customer_note: z.string().max(3000).optional(),
    customer_locale: z.string().min(2).max(35).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    metadata: Metadata.optional(),
    from_order_id: Reference.optional(),
  }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  http: { method: 'POST', path: '/draft-order' },
});

export const draftOrderUpdate = registry.define({
  name: 'draft_order.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a draft order',
  summary:
    'Changes the customer, email, phone, addresses, note, locale, tags or metadata of a draft; null clears an address. With `save_addresses_to_customer` the addresses go to the customer’s address book. Prices are recalculated.',
  input: DraftReference.extend({
    customer_id: Reference.nullable().optional(),
    customer_email: z.email().max(254).nullable().optional(),
    customer_phone: z.string().max(40).nullable().optional(),
    billing_address: DraftAddress.nullable().optional(),
    shipping_address: DraftAddress.nullable().optional(),
    customer_note: z.string().max(3000).nullable().optional(),
    customer_locale: z.string().min(2).max(35).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    metadata: Metadata.optional(),
    save_addresses_to_customer: z.boolean().optional(),
  }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'PATCH', path: '/draft-order/{id}' },
});

export const draftOrderLinesAdd = registry.define({
  name: 'draft_order.lines_add',
  surface: 'admin',
  kind: 'action',
  title: 'Add lines to a draft order',
  summary:
    'Adds lines to a draft; a variant already in the draft without an override adds to that line.',
  input: DraftReference.extend({ lines: z.array(DraftLineInput).min(1).max(100) }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/lines' },
});

export const draftOrderLineUpdate = registry.define({
  name: 'draft_order.line_update',
  surface: 'admin',
  kind: 'action',
  title: 'Change a draft order line',
  summary:
    'Changes the quantity, staff price or metadata of a draft line. A price override needs `reason` (PRICE_OVERRIDE_REASON_REQUIRED) and `draft_orders:override_price`; `price_override: null` returns to the catalogue price.',
  input: DraftReference.extend({
    line_id: Reference,
    quantity: z.number().int().min(1).max(10_000).optional(),
    price_override: Money.nullable().optional(),
    reason: Reason.optional(),
    metadata: Metadata.optional(),
  }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/line-update' },
});

export const draftOrderLineRemove = registry.define({
  name: 'draft_order.line_remove',
  surface: 'admin',
  kind: 'action',
  title: 'Remove a draft order line',
  summary: 'Removes a line and any manual discount on it.',
  input: DraftReference.extend({ line_id: Reference }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/line-remove' },
});

export const draftOrderApplyVoucher = registry.define({
  name: 'draft_order.apply_voucher',
  surface: 'admin',
  kind: 'action',
  title: 'Apply a voucher code to a draft order',
  summary:
    'Attaches a code (at most 5). A code F13 does not know or cannot apply is refused with VOUCHER_NOT_APPLICABLE and its reason code; a code that is valid but not yet reached stays attached as `inactive`.',
  input: DraftReference.extend({ code: z.string().trim().min(1).max(100) }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/voucher' },
});

export const draftOrderRemoveVoucher = registry.define({
  name: 'draft_order.remove_voucher',
  surface: 'admin',
  kind: 'action',
  title: 'Remove a voucher code from a draft order',
  summary: 'Detaches a code; NOT_FOUND when it is not attached.',
  input: DraftReference.extend({ code: z.string().trim().min(1).max(100) }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/voucher-remove' },
});

export const draftOrderSetManualDiscount = registry.define({
  name: 'draft_order.set_manual_discount',
  surface: 'admin',
  kind: 'action',
  title: 'Set a manual discount on a draft order',
  summary:
    'Sets the one manual discount of the order or of a line (BR-F18-22), replacing the previous one; F13 applies it last. INVALID for a percentage above 100 or a fixed amount above the discounted subtotal (or the line total).',
  input: DraftReference.extend(ManualDiscountInput.shape),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write', 'discounts:apply_manual'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/manual-discount' },
});

export const draftOrderRemoveManualDiscount = registry.define({
  name: 'draft_order.remove_manual_discount',
  surface: 'admin',
  kind: 'action',
  title: 'Remove a manual discount from a draft order',
  summary: 'Removes the manual discount of the order or of a line.',
  input: DraftReference.extend({
    scope: z.enum(['order', 'line']),
    line_id: Reference.optional(),
  }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/manual-discount-remove' },
});

export const draftOrderDeliveryOptions = registry.define({
  name: 'draft_order.delivery_options',
  surface: 'admin',
  kind: 'action',
  title: 'List delivery options for a draft order',
  summary:
    'The delivery options F17 offers for the draft’s shipping address, shippable lines and discounted subtotal (as `checkout.delivery_options` lists them); one with `requires_pickup_point` is chosen with a point of `pickup_point.search`. Empty without a shipping address.',
  input: z.object({ id: Reference }),
  output: z.object({ options: z.array(DeliveryOptionSchema) }),
  permissions: ['draft_orders:read'],
  http: { method: 'POST', path: '/draft-order/{id}/delivery-options' },
});

export const draftOrderSetDelivery = registry.define({
  name: 'draft_order.set_delivery',
  surface: 'admin',
  kind: 'action',
  title: 'Choose the delivery of a draft order',
  summary:
    'Chooses a delivery option for the draft (OPTION_NO_LONGER_AVAILABLE when F17 does not offer it for the address and lines). An option with `requires_pickup_point` needs `pickup_point_id` (PICKUP_POINT_REQUIRED, PICKUP_POINT_INCOMPATIBLE), one with `requires_phone` a phone on the draft or its shipping address (PHONE_REQUIRED). A staff price needs `reason` and `draft_orders:override_price`. `option_id: null` removes the delivery; with `no_shipping: true` nothing is shipped (staff hand the goods over), so the draft needs no delivery and no shipping address (`draft_orders:override_price`).',
  input: DraftReference.extend({
    option_id: Reference.nullable(),
    /** "No shipping required" (BR-F18-23), only with `option_id: null`. */
    no_shipping: z.boolean().optional(),
    pickup_point_id: Reference.optional(),
    price_override: Money.optional(),
    reason: Reason.optional(),
  }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/delivery' },
});

export const draftOrderRefreshPrices = registry.define({
  name: 'draft_order.refresh_prices',
  surface: 'admin',
  kind: 'action',
  title: 'Refresh the prices of a draft order',
  summary:
    'Drops the frozen line prices (BR-F18-20) and prices every line without an override at today’s catalogue price.',
  input: DraftReference,
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/refresh-prices' },
});

export const draftOrderCalculate = registry.define({
  name: 'draft_order.calculate',
  surface: 'admin',
  kind: 'action',
  title: 'Calculate a draft order',
  summary:
    'Prices the draft as it is now without saving anything (the totals a completion would use).',
  input: z.object({ id: Reference }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:read'],
  http: { method: 'POST', path: '/draft-order/{id}/calculate' },
});

export const draftOrderSendInvoice = registry.define({
  name: 'draft_order.send_invoice',
  surface: 'admin',
  kind: 'create',
  title: 'Send a proforma or invoice of a draft',
  summary:
    'Issues a proforma (or invoice) of the draft through the channel’s invoice provider, as `order_invoice.request` does for an order, and e-mails it to the draft’s customer. DRAFT_INCOMPLETE `{missing}` until the draft could be completed; INVOICE_PROVIDER_NOT_CONFIGURED without a provider; INVOICE_ALREADY_EXISTS for a second issued invoice. The document stays on the order when the draft is completed; later changes of the draft do not change it.',
  input: z.object({ id: Reference, kind: z.enum(['proforma', 'invoice']).default('proforma') }),
  output: OrderInvoiceSchema,
  permissions: ['draft_orders:complete'],
  externalEffects: true,
  http: { method: 'POST', path: '/draft-order/{id}/send-invoice' },
});

export const draftOrderComplete = registry.define({
  name: 'draft_order.complete',
  surface: 'admin',
  kind: 'action',
  title: 'Complete a draft order',
  summary:
    'Turns the draft into an order (BR-F18-23/24): DRAFT_INCOMPLETE `{missing}` while an email, billing address, line, shipping address, delivery or the taxes are missing; INSUFFICIENT_STOCK unless `allow_oversell`. The order gets a number, `origin = draft`, its stock allocated and its discounts committed, and is confirmed unless held.',
  input: DraftReference.extend({
    allow_oversell: z.boolean().default(false),
    notify_customer: z.boolean().default(true),
  }),
  output: OrderSchema,
  permissions: ['draft_orders:complete'],
  supportsExpectedVersion: true,
  http: { method: 'POST', path: '/draft-order/{id}/complete' },
});

// ---------------------------------------------------------------------------------------------
// F18.17 API orders, reissues and imports (§9.2)

export const ORDER_REISSUE_REASON_VALUES = ['replacement', 'reship'] as const;
export const ORDER_REISSUE_CHARGE_VALUES = ['free', 'full_price'] as const;

export const orderCreate = registry.define({
  name: 'order.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an order',
  summary:
    'Places an order in one call (`origin = api`), priced like a draft (§8.6) from the same input as `draft_order.create` and completed at once (BR-F18-23/24): DRAFT_INCOMPLETE `{missing}` when an email, address, line, delivery or the taxes are missing; INSUFFICIENT_STOCK unless `allow_oversell`. Emits `order.created` (and `order.confirmed`), no draft events.',
  input: z.object({
    channel_id: Reference,
    customer_id: Reference.optional(),
    customer_email: z.email().max(254).optional(),
    customer_phone: z.string().max(40).optional(),
    billing_address: DraftAddress.optional(),
    shipping_address: DraftAddress.optional(),
    lines: z.array(DraftLineInput).min(1).max(250),
    voucher_codes: z.array(z.string().trim().min(1).max(100)).max(5).default([]),
    manual_discounts: z.array(ManualDiscountInput).max(50).default([]),
    delivery: DeliveryInput.optional(),
    customer_note: z.string().max(3000).optional(),
    customer_locale: z.string().min(2).max(35).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    metadata: Metadata.optional(),
    allow_oversell: z.boolean().default(false),
    notify_customer: z.boolean().default(true),
  }),
  output: OrderSchema,
  permissions: ['orders:write', 'draft_orders:write'],
  http: { method: 'POST', path: '/order' },
});

export const orderReissue = registry.define({
  name: 'order.reissue',
  surface: 'admin',
  kind: 'action',
  title: 'Reissue order items',
  summary:
    'Starts a draft (`origin = reissue`, `original_order_id`) that sends units of an order again: `replacement` for damaged or wrong items, `reship` for lost parcels. `charge = free` prices the lines and the delivery at 0, `full_price` the lines at what the customer paid per unit. Quantities up to the fulfilled units of each line (INVALID `{reason: quantity_exceeded}`). Complete the draft to place it.',
  input: z.object({
    id: Reference,
    reason: z.enum(ORDER_REISSUE_REASON_VALUES),
    lines: z
      .array(z.object({ order_line_id: Reference, quantity: z.number().int().min(1).max(10_000) }))
      .min(1)
      .max(250),
    charge: z.enum(ORDER_REISSUE_CHARGE_VALUES).default('free'),
  }),
  output: DraftOrderSchema,
  permissions: ['draft_orders:write'],
  http: { method: 'POST', path: '/order/{id}/reissue' },
});

const TaxRate = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,4})?$/)
  .default('0');

/** One historical order line of `order.import` (F18.17): a snapshot, no repricing. */
const ImportedOrderLine = z.object({
  variant_id: Reference.optional(),
  sku: z.string().max(255).optional(),
  product_name: z.string().trim().min(1).max(250),
  variant_name: z.string().max(255).optional(),
  quantity: z.number().int().min(1).max(10_000),
  quantity_fulfilled: z.number().int().min(0).max(10_000).default(0),
  unit_price_gross: Money,
  tax_rate: TaxRate,
  is_shipping_required: z.boolean().default(true),
});

const ImportedOrder = z.object({
  channel_id: Reference,
  number: z.string().trim().min(1).max(32).optional(),
  external_reference: z.string().trim().min(1).max(255).optional(),
  placed_at: z.iso.datetime({ offset: true }),
  cancelled: z.boolean().default(false),
  customer_id: Reference.optional(),
  customer_email: z.email().max(254),
  customer_phone: z.string().max(40).optional(),
  customer_locale: z.string().min(2).max(35).optional(),
  customer_note: z.string().max(2000).optional(),
  billing_address: DraftAddress,
  shipping_address: DraftAddress.optional(),
  lines: z.array(ImportedOrderLine).min(1).max(250),
  shipping_gross: Money.default('0'),
  shipping_tax_rate: TaxRate,
  shipping_method_name: z.string().max(255).optional(),
  paid_amount: Money.default('0'),
  tags: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  metadata: Metadata.optional(),
});

export const ORDER_IMPORT_STOCK_POLICY_VALUES = ['skip'] as const;

export const orderImport = registry.define({
  name: 'order.import',
  surface: 'admin',
  kind: 'action',
  title: 'Import historical orders',
  summary:
    'Imports up to 50 orders from another system (`origin = import`): lines keep the given names and prices (no repricing), `quantity_fulfilled` and `cancelled` give the status, `paid_amount` the payment status, `number` is kept when given (UNIQUE per item) or allocated. `stock_policy = skip`: stock is not touched (E21). Per-item results; each imported order records `imported` and emits `order.imported` (and `order.created` only with `emit_created`).',
  input: z.object({
    orders: z.array(ImportedOrder).min(1).max(50),
    stock_policy: z.enum(ORDER_IMPORT_STOCK_POLICY_VALUES).default('skip'),
    emit_created: z.boolean().default(false),
    source: z.string().trim().min(1).max(100).default('api'),
  }),
  output: z.object({
    results: z.array(
      z.object({
        index: z.number().int(),
        ok: z.boolean(),
        id: z.string().nullable(),
        number: z.string().nullable(),
        error: z.object({ code: z.string(), field: z.string().nullable() }).nullable(),
      }),
    ),
  }),
  permissions: ['imports:run', 'orders:write'],
  http: { method: 'POST', path: '/order/import' },
});

export const orderImported = eventRegistry.define({
  type: 'order.imported',
  emitterModule: 'F18',
  subjectType: 'order',
  description:
    'An order was imported (`order.import`, origin `import`); `data` is the order snapshot. Not followed by `order.created` unless the import asked for it.',
  data: OrderEventDataSchema,
  sample: SAMPLE_ORDER_EVENT_DATA,
  requiredPermission: 'orders:read',
  containsPii: true,
  channelScoped: true,
});

export const draftOrderDelete = registry.define({
  name: 'draft_order.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a draft order',
  summary: 'Deletes a draft for good (BR-F18-08).',
  input: z.object({ id: Reference }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ['draft_orders:delete'],
  http: { method: 'DELETE', path: '/draft-order/{id}' },
});

export const draftOrderBulkDelete = registry.define({
  name: 'draft_order.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete draft orders',
  summary: 'Deletes up to 100 drafts; ids that are not drafts are reported, not deleted.',
  input: z.object({ ids: z.array(Reference).min(1).max(100) }),
  output: z.object({
    deleted: z.array(z.string()),
    failed: z.array(z.object({ id: z.string(), code: z.string() })),
  }),
  permissions: ['draft_orders:delete'],
  http: { method: 'POST', path: '/draft-order/bulk-delete' },
});

// ---------------------------------------------------------------------------------------------
// Events (§7.1); `draft_order.deleted` is defined with the F18.14 expiry in `orders.ts`.

const DraftEventSchema = z.object({
  draft_order_id: z.string(),
  draft_number: z.string().nullable(),
  channel_id: z.string(),
  customer_id: z.string().nullable(),
  total_gross: z.string(),
  currency: z.string(),
});
const DRAFT_SAMPLE = {
  draft_order_id: 'ord_01JDRAFT0000000000000000',
  draft_number: 'D-1001',
  channel_id: 'chn_01JCHANNEL00000000000000',
  customer_id: null,
  total_gross: '120.00',
  currency: 'BAM',
};
const draftEvent = <S extends z.ZodType>(
  type: string,
  description: string,
  data: S,
  sample: z.input<S>,
) =>
  eventRegistry.define({
    type,
    emitterModule: 'F18',
    subjectType: 'order',
    description,
    data,
    sample,
    requiredPermission: 'draft_orders:read',
    containsPii: false,
    channelScoped: true,
  });

export const draftOrderCreated = draftEvent(
  'draft_order.created',
  'A draft order was created by staff, the API or from an order.',
  DraftEventSchema,
  DRAFT_SAMPLE,
);
export const draftOrderUpdated = draftEvent(
  'draft_order.updated',
  'A draft order changed (customer, addresses, lines, discounts, codes or delivery).',
  DraftEventSchema,
  DRAFT_SAMPLE,
);
export const draftOrderCompleted = draftEvent(
  'draft_order.completed',
  'A draft order became an order; `order_number` is its new number.',
  DraftEventSchema.extend({ order_number: z.string() }),
  { ...DRAFT_SAMPLE, order_number: '1043' },
);
