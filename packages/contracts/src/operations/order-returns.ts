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

export const ReturnReasonSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  applies_to: z.enum(['return', 'refund', 'both']),
  fault: z.enum(RETURN_REASON_FAULT_VALUES),
  requires_comment: z.boolean(),
  requires_photo: z.boolean(),
  default_restock_decision: z.enum(RESTOCK_DECISION_VALUES),
  is_customer_selectable: z.boolean(),
  is_active: z.boolean(),
  sort: z.number().int(),
  version: z.number().int(),
});
export type ReturnReason = z.infer<typeof ReturnReasonSchema>;

const reasonFields = {
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullable().optional(),
  applies_to: z.enum(['return', 'refund', 'both']).optional(),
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

// ---------------------------------------------------------------------------------------------
// Returns (§5.7, §5.8)

export const ReturnLineSchema = z.object({
  id: z.string(),
  order_line_id: z.string(),
  product_name: z.string(),
  sku: z.string().nullable(),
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
});

export const ReturnEligibilitySchema = z.object({
  order_line_id: z.string(),
  returnable_quantity: z.number().int(),
  window_ends_at: Timestamp.nullable(),
  reasons_not_returnable: z.array(z.enum(RETURN_NOT_ALLOWED_REASONS)),
});

export const returnList = registry.define({
  name: 'return.list',
  surface: 'admin',
  kind: 'list',
  title: 'List returns',
  summary:
    'Returns, newest request first. Filter by `status`, `order_id`, `warehouse_id` and `reason_id`.',
  input: listInput({
    status: z.array(z.enum(RETURN_STATUS_VALUES)).max(7).optional(),
    order_id: Reference.optional(),
    warehouse_id: Reference.optional(),
    reason_id: Reference.optional(),
  }),
  output: listOutput(ReturnSchema),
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
    'Opens a return for delivered units of an order (BR-F18-50..52). With `approve_now`, or when the channel does not require approval, it is approved at once. `override_policy` (needs `returns:override_policy`) ignores the window and the non-returnable rules. RETURN_NOT_ALLOWED carries `details.reason` and `details.order_line_id`.',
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
    'Executes the resolutions of a received return (or an approved `keep_item` one): refund lines become a refund to the original payment of the received units minus the fees, through `order_refund.create`. Store credit and exchange resolutions arrive with F13 and F18.12.',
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
  lines: [
    {
      id: 'rtl_2KqX7mQ2nWc9RtYb1KzLpE',
      order_line_id: 'orl_2KqX7mQ2nWc9RtYb1KzLpE',
      product_name: 'Linen shirt',
      sku: 'LS-M',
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

// ---------------------------------------------------------------------------------------------
// Storefront (§9.11): the shopper's returns, with the customer token and the order `id`, or with
// the order link `token` and the order's `email`.

const STOREFRONT = {
  surface: 'storefront' as const,
  permissions: [] as string[],
  mcp: { exclude: true },
};

const OrderAccess = {
  order_id: z.string().min(1).max(100).optional(),
  token: z.string().min(16).max(200).optional(),
  email: z.string().max(320).optional(),
};

export const StorefrontReturnSchema = ReturnSchema.omit({
  staff_note: true,
  return_warehouse_id: true,
  refund_ids: true,
  version: true,
});

const PublicReasonSchema = z.object({
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  requires_comment: z.boolean(),
  requires_photo: z.boolean(),
});

export const returnEligibilityMine = registry.define({
  ...STOREFRONT,
  name: 'return.eligibility_mine',
  kind: 'read_action',
  http: { method: 'POST', path: '/returns/eligibility', success: 200 },
  title: 'What can I return',
  summary:
    'The lines of my order with the units I can still return and until when, the reasons I can pick and the resolutions the shop offers.',
  input: z.object(OrderAccess),
  output: z.object({
    lines: z.array(ReturnEligibilitySchema),
    reasons: z.array(PublicReasonSchema),
    resolutions: z.array(z.enum(RETURN_LINE_RESOLUTION_VALUES)),
  }),
});

export const returnRequestMine = registry.define({
  ...STOREFRONT,
  name: 'return.request_mine',
  kind: 'action',
  http: { method: 'POST', path: '/returns', success: 201 },
  title: 'Request a return',
  summary:
    'Requests a return of delivered units of my order (BR-F18-50..52): RETURN_NOT_ALLOWED with `details.reason`, RETURN_REASON_DETAILS_REQUIRED when the reason needs a comment or a photo.',
  input: z.object({
    ...OrderAccess,
    lines: z.array(ReturnRequestLine).min(1).max(250),
    return_method: z.enum(RETURN_METHOD_VALUES).optional(),
    customer_comment: z.string().max(2000).optional(),
  }),
  output: StorefrontReturnSchema,
});

export const returnListMine = registry.define({
  ...STOREFRONT,
  name: 'return.list_mine',
  kind: 'read_action',
  http: { method: 'POST', path: '/returns/list', success: 200 },
  title: 'My returns',
  summary: 'The returns of my order, newest first.',
  input: z.object(OrderAccess),
  output: z.object({ items: z.array(StorefrontReturnSchema) }),
});

export const returnGetMine = registry.define({
  ...STOREFRONT,
  name: 'return.get_mine',
  kind: 'read_action',
  http: { method: 'POST', path: '/returns/get', success: 200 },
  title: 'One of my returns',
  summary: 'A return of my order by its `id`.',
  input: z.object({ ...OrderAccess, id: Reference }),
  output: StorefrontReturnSchema,
});

export const returnCancelMine = registry.define({
  ...STOREFRONT,
  name: 'return.cancel_mine',
  kind: 'action',
  http: { method: 'POST', path: '/returns/cancel', success: 200 },
  title: 'Cancel my return',
  summary: 'Cancels a return of mine that is still requested or approved (STATE_TRANSITION later).',
  input: z.object({ ...OrderAccess, id: Reference }),
  output: StorefrontReturnSchema,
});
