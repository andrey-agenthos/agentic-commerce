// F18 returns (slice F18.11, §5.7–5.10, §7.3, §8.11, §9.6): return reasons, staff returns
// (request, approval, receiving with F10 restock, completion through F18.9 refunds) and the
// `order.return.*` events. Handlers: apps/api/src/orders/returns.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
const Timestamp = z.iso.datetime({ offset: true });
const Decimal = z.string();
/** A list of plain values; a query string sends it comma-separated. */
const queryList = <T extends z.ZodType>(items: T, max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.split(',') : value),
    z.array(items).max(max),
  );

export const RETURN_STATUS_VALUES = [
  'requested',
  'approved',
  'rejected',
  'in_transit',
  'received',
  'completed',
  'cancelled',
] as const;
export const RETURN_METHOD_VALUES = [
  'label',
  'paperless_code',
  'own_shipping',
  'in_store',
  'courier_pickup',
  'keep_item',
] as const;
export const RETURN_CONDITION_VALUES = [
  'unopened',
  'like_new',
  'used',
  'damaged',
  'defective',
  'wrong_item',
  'missing_parts',
  'not_received',
] as const;
export const RETURN_LINE_RESOLUTION_VALUES = [
  'refund',
  'store_credit',
  'exchange',
  'none',
] as const;
export const RESTOCK_DECISION_VALUES = ['restock', 'do_not_restock'] as const;
export const RETURN_REASON_APPLIES_TO_VALUES = ['return', 'refund', 'both'] as const;
export const RETURN_REASON_FAULT_VALUES = ['customer', 'merchant', 'carrier', 'neutral'] as const;
export const RETURN_NOT_ALLOWED_REASONS = [
  'returns_disabled',
  'order_cancelled',
  'not_delivered',
  'window_expired',
  'non_returnable',
  'quantity_exceeded',
  'resolution_not_allowed',
] as const;

// ---------------------------------------------------------------------------------------------
// Return reasons (§5.9)

export const ReturnReasonTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  translated_by: z.enum(['human', 'machine']),
  status: z.enum(['draft', 'published']),
  /** The default-language text changed since. */
  is_outdated: z.boolean(),
});

export const ReturnReasonSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  applies_to: z.enum(RETURN_REASON_APPLIES_TO_VALUES),
  fault: z.enum(RETURN_REASON_FAULT_VALUES),
  requires_comment: z.boolean(),
  requires_photo: z.boolean(),
  default_restock_decision: z.enum(RESTOCK_DECISION_VALUES),
  is_customer_selectable: z.boolean(),
  is_active: z.boolean(),
  sort: z.number().int(),
  translations: z.array(ReturnReasonTranslationSchema),
  version: z.number().int(),
});
export type ReturnReason = z.infer<typeof ReturnReasonSchema>;

const reasonFields = {
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullable().optional(),
  applies_to: z.enum(RETURN_REASON_APPLIES_TO_VALUES).optional(),
  fault: z.enum(RETURN_REASON_FAULT_VALUES).optional(),
  requires_comment: z.boolean().optional(),
  requires_photo: z.boolean().optional(),
  default_restock_decision: z.enum(RESTOCK_DECISION_VALUES).optional(),
  is_customer_selectable: z.boolean().optional(),
  is_active: z.boolean().optional(),
  sort: z.number().int().min(0).max(100_000).optional(),
};

export const returnReasonList = registry.define({
  name: 'return_reason.list',
  surface: 'admin',
  kind: 'list',
  title: 'List return reasons',
  summary:
    'The reasons customers and staff pick when returning items (seeded with the defaults on first use), by `sort`. Filter by `is_active` and `applies_to`.',
  input: listInput({
    is_active: z.boolean().optional(),
    applies_to: z.enum(['return', 'refund']).optional(),
  }),
  output: listOutput(ReturnReasonSchema),
  permissions: ['returns:read'],
});

export const returnReasonCreate = registry.define({
  name: 'return_reason.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a return reason',
  summary: 'Adds a reason with a unique `code` (`^[a-z0-9_]{2,64}$`).',
  input: z.object({ code: z.string().regex(/^[a-z0-9_]{2,64}$/), ...reasonFields }),
  output: ReturnReasonSchema,
  permissions: ['returns:settings'],
});

export const returnReasonUpdate = registry.define({
  name: 'return_reason.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a return reason',
  summary: 'Changes the fields of a reason; the `code` stays.',
  input: z.object({ id: Reference, ...reasonFields, name: reasonFields.name.optional() }),
  output: ReturnReasonSchema,
  permissions: ['returns:settings'],
});

export const returnReasonDelete = registry.define({
  name: 'return_reason.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a return reason',
  summary:
    'Deletes an unused reason. A reason used by a return is refused (DEPENDENCY): deactivate it instead.',
  input: z.object({ id: Reference }),
  output: z.object({ id: z.string() }),
  permissions: ['returns:settings'],
  destructive: true,
});

export const returnReasonTranslate = registry.define({
  name: 'return_reason.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate a return reason',
  summary:
    'Sets the name and description of a reason in one enabled locale; omitted fields stay, null clears. A translation left without texts is removed. Shoppers see the published translation of the order’s locale.',
  input: z.object({
    id: Reference,
    locale: z.string().min(2).max(35),
    name: z.string().trim().min(1).max(100).nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    status: z.enum(['draft', 'published']).optional(),
    translated_by: z.enum(['human', 'machine']).optional(),
  }),
  output: ReturnReasonSchema,
  permissions: ['returns:settings'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Returns (§5.7, §5.8)

export const ReturnLineSchema = z.object({
  id: z.string(),
  order_line_id: z.string(),
  product_id: z.string().nullable(),
  product_name: z.string(),
  variant_name: z.string().nullable(),
  sku: z.string().nullable(),
  /** Photos the customer or staff added (F09 assets). */
  photo_asset_ids: z.array(z.string()),
  quantity_requested: z.number().int(),
  quantity_approved: z.number().int(),
  quantity_received: z.number().int(),
  quantity_restocked: z.number().int(),
  reason: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  reason_comment: z.string().nullable(),
  condition: z.enum(RETURN_CONDITION_VALUES).nullable(),
  inspection_note: z.string().nullable(),
  restock_decision: z.enum(RESTOCK_DECISION_VALUES).nullable(),
  restock_warehouse_id: z.string().nullable(),
  resolution: z.enum(RETURN_LINE_RESOLUTION_VALUES),
  value_amount: Decimal,
  /** F18.12: the variant and quantity an `exchange` line gets instead, and its exchange order line. */
  exchange_variant_id: z.string().nullable(),
  exchange_quantity: z.number().int().nullable(),
  exchange_order_line_id: z.string().nullable(),
});

export const ReturnSchema = z.object({
  id: z.string(),
  number: z.string(),
  order_id: z.string(),
  order_number: z.string().nullable(),
  status: z.enum(RETURN_STATUS_VALUES),
  requested_by: z.enum(['customer', 'staff', 'api']),
  return_method: z.enum(RETURN_METHOD_VALUES),
  return_warehouse_id: z.string().nullable(),
  return_shipping_paid_by: z.enum(['customer', 'merchant']),
  return_shipping_fee_amount: Decimal,
  restocking_fee_amount: Decimal,
  fees_waived: z.boolean(),
  currency: z.string(),
  items_value_amount: Decimal,
  customer_comment: z.string().nullable(),
  staff_note: z.string().nullable(),
  rejection_reason: z.string().nullable(),
  cancellation_reason: z.string().nullable(),
  return_deadline_at: Timestamp.nullable(),
  tracking_number: z.string().nullable(),
  carrier: z.string().nullable(),
  refund_ids: z.array(z.string()),
  /** F18.12: the exchange order `return.complete` created (§8.13). */
  exchange_order_id: z.string().nullable(),
  lines: z.array(ReturnLineSchema),
  requested_at: Timestamp,
  approved_at: Timestamp.nullable(),
  rejected_at: Timestamp.nullable(),
  in_transit_at: Timestamp.nullable(),
  received_at: Timestamp.nullable(),
  completed_at: Timestamp.nullable(),
  cancelled_at: Timestamp.nullable(),
  version: z.number().int(),
});
export type Return = z.infer<typeof ReturnSchema>;

const ReturnRequestLine = z.object({
  order_line_id: Reference,
  quantity: z.number().int().min(1).max(100_000),
  reason_code: z
    .string()
    .regex(/^[a-z0-9_]{2,64}$/)
    .optional(),
  comment: z.string().max(1000).optional(),
  photo_asset_ids: z.array(Reference).max(5).optional(),
  resolution: z.enum(RETURN_LINE_RESOLUTION_VALUES).default('refund'),
  /** F18.12: required with `resolution = exchange`; a variant of the same product (BR-F18-51). */
  exchange_variant_id: Reference.optional(),
  /** F18.12: default the returned quantity. */
  exchange_quantity: z.number().int().min(1).max(100_000).optional(),
});

export const ReturnEligibilitySchema = z.object({
  order_line_id: z.string(),
  returnable_quantity: z.number().int(),
  window_ends_at: Timestamp.nullable(),
  reasons_not_returnable: z.array(z.enum(RETURN_NOT_ALLOWED_REASONS)),
  /** The bundle parent line, when the bundle only comes back whole (BR-F11-24, F11.14). */
  whole_bundle_line_id: z.string().nullable().optional(),
});

/** A row of the returns list: the return and whose order it is. */
export const ReturnListItemSchema = ReturnSchema.extend({
  channel_id: z.string(),
  customer: z.object({
    /** Null for a guest order. */
    id: z.string().nullable(),
    name: z.string().nullable(),
    email: z.string().nullable(),
  }),
});
export type ReturnListItem = z.infer<typeof ReturnListItemSchema>;

export const returnList = registry.define({
  name: 'return.list',
  surface: 'admin',
  kind: 'list',
  title: 'List returns',
  summary:
    'Returns, newest request first. Filter by `status`, `order_id`, `customer_id`, `warehouse_id`, `reason_id` and `resolution` (any line), or with `filter` on `number`, `status`, `return_method`, `requested_at`, `channel_id`, `warehouse_id` and `overdue` (open and requested more than 7 days ago).',
  input: listInput({
    status: queryList(z.enum(RETURN_STATUS_VALUES), 7).optional(),
    order_id: Reference.optional(),
    customer_id: Reference.optional(),
    warehouse_id: Reference.optional(),
    reason_id: queryList(Reference, 100).optional(),
    resolution: queryList(z.enum(RETURN_LINE_RESOLUTION_VALUES), 4).optional(),
  }),
  output: listOutput(ReturnListItemSchema),
  permissions: ['returns:read'],
});

export const returnGet = registry.define({
  name: 'return.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a return',
  summary: 'A return with its lines, values, fees and the refunds that resolved it.',
  input: z.object({ id: Reference }),
  output: ReturnSchema,
  permissions: ['returns:read'],
});

export const returnEligibility = registry.define({
  name: 'return.eligibility',
  surface: 'admin',
  kind: 'read_action',
  title: 'Check what can be returned',
  summary:
    'Per order line: how many units can still be returned, until when, and why not (BR-F18-50).',
  input: z.object({ order_id: Reference }),
  output: z.object({ lines: z.array(ReturnEligibilitySchema) }),
  permissions: ['returns:read'],
});

export const returnCreate = registry.define({
  name: 'return.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a return',
  summary:
    'Opens a return for delivered units of an order (BR-F18-50..52). With `approve_now`, or when the channel does not require approval, it is approved at once. `override_policy` (needs `returns:override_policy`) ignores the window and the non-returnable rules. RETURN_NOT_ALLOWED carries `details.reason` and `details.order_line_id`. An `exchange` line names `exchange_variant_id` (same product, sold in the channel; RESOLUTION_NOT_ALLOWED `exchange_other_product` / `exchange_unavailable` otherwise). A bundle sold with the return policy `whole_bundle_only` comes back with all its components (BUNDLE_RETURN_INCOMPLETE), unless `override_policy`.',
  input: z.object({
    order_id: Reference,
    lines: z.array(ReturnRequestLine).min(1).max(250),
    return_method: z.enum(RETURN_METHOD_VALUES).optional(),
    return_warehouse_id: Reference.optional(),
    customer_comment: z.string().max(2000).optional(),
    staff_note: z.string().max(2000).optional(),
    approve_now: z.boolean().default(false),
    override_policy: z.boolean().default(false),
  }),
  output: ReturnSchema,
  permissions: ['returns:write'],
});

export const returnApprove = registry.define({
  name: 'return.approve',
  surface: 'admin',
  kind: 'action',
  title: 'Approve a return',
  summary:
    'Approves a requested return, all requested units or fewer per line, sets the ship-by deadline and the fees (restocking fee for customer-fault reasons, return shipping by policy). `waive_fees` clears them.',
  input: z.object({
    id: Reference,
    lines: z
      .array(z.object({ return_line_id: Reference, quantity_approved: z.number().int().min(0) }))
      .max(250)
      .optional(),
    return_method: z.enum(RETURN_METHOD_VALUES).optional(),
    return_warehouse_id: Reference.optional(),
    waive_fees: z.boolean().default(false),
  }),
  output: ReturnSchema,
  permissions: ['returns:approve'],
});

export const returnReject = registry.define({
  name: 'return.reject',
  surface: 'admin',
  kind: 'action',
  title: 'Reject a return',
  summary: 'Rejects a requested return; the reason is shown to the customer.',
  input: z.object({
    id: Reference,
    rejection_reason: z.string().min(1).max(1000),
    notify_customer: z.boolean().default(true),
  }),
  output: ReturnSchema,
  permissions: ['returns:approve'],
});

export const returnMarkInTransit = registry.define({
  name: 'return.mark_in_transit',
  surface: 'admin',
  kind: 'action',
  title: 'Mark a return as shipped back',
  summary: 'The approved return is on its way, optionally with the tracking the customer gave.',
  input: z.object({
    id: Reference,
    tracking_number: z.string().min(1).max(100).optional(),
    carrier: z.string().min(1).max(100).optional(),
  }),
  output: ReturnSchema,
  permissions: ['returns:write'],
});

export const returnReceive = registry.define({
  name: 'return.receive',
  surface: 'admin',
  kind: 'action',
  title: 'Receive returned items',
  summary:
    'Records inspected units per line with their condition and restock decision (default from the reason). Restocked units go back on hand through F10 at once (`return_restock`). The return is `received` when every approved unit arrived, or with `close_remaining`.',
  input: z.object({
    id: Reference,
    items: z
      .array(
        z.object({
          return_line_id: Reference,
          quantity_received: z.number().int().min(0).max(100_000),
          condition: z.enum(RETURN_CONDITION_VALUES).optional(),
          restock_decision: z.enum(RESTOCK_DECISION_VALUES).optional(),
          restock_warehouse_id: Reference.optional(),
          note: z.string().max(1000).optional(),
        }),
      )
      .max(250),
    close_remaining: z.boolean().default(false),
  }),
  output: ReturnSchema,
  permissions: ['returns:receive'],
});

export const returnComplete = registry.define({
  name: 'return.complete',
  surface: 'admin',
  kind: 'action',
  title: 'Complete a return',
  summary:
    'Executes the resolutions of a received return (or an approved `keep_item` one): refund lines become a refund to the original payment of the received units minus the fees, through `order_refund.create`. Exchange lines (F18.12) create the exchange order, paid with the returned value as exchange credit; a difference is due in 7 days, unused credit goes back to the original payment. Store credit arrives with F13.',
  input: z.object({ id: Reference }),
  output: ReturnSchema,
  permissions: ['returns:write', 'orders:refund'],
});

export const returnCancel = registry.define({
  name: 'return.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a return',
  summary: 'Cancels a requested or approved return (STATE_TRANSITION once received).',
  input: z.object({ id: Reference, reason: z.string().min(1).max(1000) }),
  output: ReturnSchema,
  permissions: ['returns:write'],
});

export const returnUpdateLines = registry.define({
  name: 'return.update_lines',
  surface: 'admin',
  kind: 'action',
  title: 'Change how a return is resolved',
  summary:
    'Changes the resolution of lines (refund, store credit, exchange with its variant and quantity, none) and their restock decision, until the return is completed. RESOLUTION_NOT_ALLOWED when the channel does not offer the resolution or the exchange variant is of another product or not sold; STORE_CREDIT_REQUIRES_CUSTOMER for a guest order. The restock decision can change until units of the line are received.',
  input: z.object({
    id: Reference,
    lines: z
      .array(
        z.object({
          return_line_id: Reference,
          resolution: z.enum(RETURN_LINE_RESOLUTION_VALUES).optional(),
          exchange_variant_id: Reference.optional(),
          exchange_quantity: z.number().int().min(1).max(100_000).optional(),
          restock_decision: z.enum(RESTOCK_DECISION_VALUES).optional(),
        }),
      )
      .min(1)
      .max(250),
  }),
  output: ReturnSchema,
  permissions: ['returns:write'],
});

export const RETURN_PREVIEW_PROBLEMS = [
  'nothing_to_refund',
  'amount_not_available',
  'customer_required',
  'exchange_unavailable',
  'not_refundable',
] as const;

export const ReturnResolutionPreviewSchema = z.object({
  currency: z.string(),
  /** Which units the figures count: received ones, else the approved, else the requested. */
  basis: z.enum(['received', 'approved', 'requested']),
  refunds: z.array(
    z.object({
      /** `manual`: a payment taken outside the store (cash on delivery); staff pay it back. */
      method: z.enum(['original_payment', 'manual']),
      amount: Decimal,
      fees: Decimal,
      lines: z.array(
        z.object({ order_line_id: z.string(), quantity: z.number().int(), amount: Decimal }),
      ),
    }),
  ),
  store_credit: z.object({ amount: Decimal, bonus: Decimal, fees: Decimal }).nullable(),
  exchange: z
    .object({
      lines: z.array(
        z.object({
          return_line_id: z.string(),
          variant_id: z.string(),
          product_name: z.string(),
          variant_name: z.string().nullable(),
          quantity: z.number().int(),
          total: Decimal,
        }),
      ),
      /** What the exchange order costs. */
      total: Decimal,
      /** The returned value after the fees left for it. */
      credit: Decimal,
      /** `total − credit`: positive is due from the customer, negative goes back to them. */
      difference: Decimal,
      fees: Decimal,
    })
    .nullable(),
  /** What `return.complete` would refuse, before anyone presses it. */
  problems: z.array(z.enum(RETURN_PREVIEW_PROBLEMS)),
});
export type ReturnResolutionPreview = z.infer<typeof ReturnResolutionPreviewSchema>;

export const returnPreviewResolution = registry.define({
  name: 'return.preview_resolution',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview the resolution of a return',
  summary:
    'What completing the return does, without doing it: the refund to the original payment, the store credit with its bonus and the exchange order with the price difference, each after its share of the fees. Counts the received units, else the approved, else the requested ones. STATE_TRANSITION for a completed, rejected or cancelled return.',
  input: z.object({ id: Reference }),
  output: ReturnResolutionPreviewSchema,
  permissions: ['returns:read'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10)

const ReturnEventSchema = z.object({
  return: ReturnSchema,
  order: z.object({ id: z.string(), number: z.string().nullable() }),
});
const SAMPLE_RETURN = {
  id: 'ret_2KqX7mQ2nWc9RtYb1KzLpE',
  number: 'R-0001',
  order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
  order_number: '1042',
  status: 'requested' as const,
  requested_by: 'customer' as const,
  return_method: 'label' as const,
  return_warehouse_id: 'wh_2KqX7mQ2nWc9RtYb1KzLpE',
  return_shipping_paid_by: 'customer' as const,
  return_shipping_fee_amount: '0.00',
  restocking_fee_amount: '0.00',
  fees_waived: false,
  currency: 'BAM',
  items_value_amount: '40.00',
  customer_comment: null,
  staff_note: null,
  rejection_reason: null,
  cancellation_reason: null,
  return_deadline_at: null,
  tracking_number: null,
  carrier: null,
  refund_ids: [],
  exchange_order_id: null,
  lines: [
    {
      id: 'rtl_2KqX7mQ2nWc9RtYb1KzLpE',
      order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE',
      product_id: 'prd_2KqX7mQ2nWc9RtYb1KzLpE',
      product_name: 'Linen shirt',
      variant_name: 'M',
      sku: 'LS-M',
      photo_asset_ids: [],
      quantity_requested: 1,
      quantity_approved: 0,
      quantity_received: 0,
      quantity_restocked: 0,
      reason: { id: 'rrs_2KqX7mQ2nWc9RtYb1KzLpE', code: 'size_too_small', name: 'Size too small' },
      reason_comment: null,
      condition: null,
      inspection_note: null,
      restock_decision: null,
      restock_warehouse_id: null,
      resolution: 'refund' as const,
      value_amount: '40.00',
      exchange_variant_id: null,
      exchange_quantity: null,
      exchange_order_line_id: null,
    },
  ],
  requested_at: '2026-12-01T10:00:00.000Z',
  approved_at: null,
  rejected_at: null,
  in_transit_at: null,
  received_at: null,
  completed_at: null,
  cancelled_at: null,
  version: 1,
};

const returnEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F18',
    subjectType: 'order_return',
    description,
    data: ReturnEventSchema,
    sample: { return: SAMPLE_RETURN, order: { id: SAMPLE_RETURN.order_id, number: '1042' } },
    requiredPermission: 'returns:read',
    containsPii: false,
    channelScoped: true,
  });

export const orderReturnRequested = returnEvent(
  'order.return.requested',
  'A return was requested by the customer or created by staff.',
);
export const orderReturnApproved = returnEvent(
  'order.return.approved',
  'A return was approved; the customer can send the items back.',
);
export const orderReturnRejected = returnEvent('order.return.rejected', 'A return was rejected.');
export const orderReturnInTransit = returnEvent(
  'order.return.in_transit',
  'The returned items are on their way back.',
);
export const orderReturnReceived = returnEvent(
  'order.return.received',
  'Every approved unit of a return was received and inspected (or the rest closed).',
);
export const orderReturnCompleted = returnEvent(
  'order.return.completed',
  'The resolutions of a return were executed (refunds granted).',
);
export const orderReturnCancelled = returnEvent(
  'order.return.cancelled',
  'A return was cancelled.',
);
export const orderReturnDeadlineApproaching = returnEvent(
  'order.return.deadline_approaching',
  'The customer has 3 days left to send an approved return back; it is cancelled after `return_deadline_at`.',
);
