import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { AddressInputSchema } from './customer.js';
import { DeliveryOptionSchema } from './delivery-options.js';
import { OrderSchema } from './orders.js';
import { registry } from './registry.js';

// F18 §9.4 order edits (slice F18.10): a staged edit session on a placed order (§5.16), previewed
// with the draft pricing engine (F15.15 `pricing.calculate_document`, surface `order_edit`) and
// committed in one step with the balance settled (§8.7, BR-F18-27…34).

const Reference = z.string().min(1).max(300);
const Money = z
  .string()
  .regex(/^\d{1,15}(\.\d{1,4})?$/)
  .describe('A non-negative amount in the currency, at most 4 decimals.');
const Reason = z.string().trim().min(1).max(255);
const EditAddress = AddressInputSchema.omit({ label: true });

/** §5.16.1 staged operations. `add_line` gets a `line_id` (`orl_…`) when it is staged. */
export const OrderEditOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_line'),
    variant_id: Reference,
    quantity: z.number().int().min(1).max(10_000),
    price_override: Money.nullish(),
    reason: Reason.nullish(),
    /** Assigned when staged: the id the new order line gets on commit. */
    line_id: Reference.optional(),
  }),
  z.object({
    op: z.literal('update_quantity'),
    order_line_id: Reference,
    /** The new open quantity of the line (ordered minus cancelled). */
    quantity: z.number().int().min(0).max(10_000),
  }),
  z.object({ op: z.literal('remove_line'), order_line_id: Reference }),
  z.object({
    op: z.literal('override_price'),
    order_line_id: Reference,
    unit_price: Money,
    reason: Reason,
  }),
  z.object({
    op: z.literal('add_manual_discount'),
    scope: z.literal('order'),
    value_type: z.enum(['fixed', 'percentage']),
    value: Money,
    reason: Reason,
  }),
  z.object({ op: z.literal('remove_discount'), order_discount_id: Reference }),
  z.object({ op: z.literal('set_shipping_address'), address: EditAddress }),
  z.object({ op: z.literal('set_billing_address'), address: EditAddress }),
  z.object({
    op: z.literal('set_delivery'),
    option_id: Reference,
    /** `<provider>:<external_id>` of `pickup_point.search`, for an option that needs one. */
    pickup_point_id: Reference.optional(),
    price_override: Money.nullish(),
    /** Required with `price_override`. */
    reason: Reason.nullish(),
  }),
  z.object({ op: z.literal('set_customer_email'), email: z.email().max(254) }),
]);
export type OrderEditOperation = z.infer<typeof OrderEditOperationSchema>;

export const ORDER_EDIT_STATUS_VALUES = ['open', 'committed', 'discarded', 'expired'] as const;
export const ORDER_EDIT_LINE_CHANGES = ['added', 'removed', 'changed', 'unchanged'] as const;
export const ORDER_EDIT_BALANCE_TYPES = ['none', 'collect', 'refund'] as const;
export const ORDER_EDIT_BALANCE_MODES = [
  'payment_link',
  'charge_stored_method',
  'increase_authorization',
  'manual',
  'auto_refund',
  'grant_only',
] as const;

const PreviewTotals = z.object({
  subtotal: z.string(),
  discount: z.string(),
  shipping: z.string(),
  tax: z.string(),
  total: z.string(),
});

/** The last computed result of an edit (§5.16 `preview`); amounts are gross, 4 decimals. */
export const OrderEditPreviewSchema = z.object({
  lines: z.array(
    z.object({
      /** `orl_…`; for an added line the id it gets on commit. */
      order_line_id: z.string(),
      variant_id: z.string().nullable(),
      sku: z.string().nullable(),
      product_name: z.string(),
      variant_name: z.string(),
      change: z.enum(ORDER_EDIT_LINE_CHANGES),
      quantity_before: z.number().int(),
      quantity_after: z.number().int(),
      /** Units that cannot be removed (fulfilled or in pending fulfillments, BR-F18-29). */
      quantity_locked: z.number().int(),
      unit_price_before: z.string().nullable(),
      unit_price_after: z.string(),
      total_before: z.string().nullable(),
      total_after: z.string(),
      price_overridden: z.boolean(),
    }),
  ),
  totals_before: PreviewTotals,
  totals_after: PreviewTotals,
  shipping_address_changed: z.boolean(),
  billing_address_changed: z.boolean(),
  delivery_changed: z.boolean(),
  email_changed: z.boolean(),
  /** BR-F18-33: added or increased quantities stock cannot cover (commit needs `allow_oversell`). */
  stock_problems: z.array(
    z.object({
      code: z.string(),
      variant_id: z.string(),
      required: z.number().int(),
      available: z.number().int(),
      order_line_ids: z.array(z.string()),
    }),
  ),
  tax_status: z.enum(['not_calculated', 'calculated', 'estimated', 'error']),
  /** BR-F18-32: new charge basis minus the current one (negative: the customer gets money back). */
  balance: z.string(),
  suggested_balance_action: z.object({
    type: z.enum(ORDER_EDIT_BALANCE_TYPES),
    mode: z.enum(ORDER_EDIT_BALANCE_MODES).nullable(),
    amount: z.string(),
  }),
});
export type OrderEditPreview = z.infer<typeof OrderEditPreviewSchema>;

export const OrderEditSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  status: z.enum(ORDER_EDIT_STATUS_VALUES),
  base_order_version: z.number().int(),
  operations: z.array(OrderEditOperationSchema),
  reevaluate_discounts: z.boolean(),
  recompute_shipping: z.boolean(),
  reason: z.string().nullable(),
  notify_customer: z.boolean(),
  preview: OrderEditPreviewSchema.nullable(),
  balance_action: z
    .object({
      type: z.enum(ORDER_EDIT_BALANCE_TYPES),
      mode: z.enum(ORDER_EDIT_BALANCE_MODES).nullable(),
      amount: z.string(),
    })
    .nullable(),
  expires_at: z.iso.datetime(),
  committed_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type OrderEdit = z.infer<typeof OrderEditSchema>;

export const orderEditBegin = registry.define({
  name: 'order.edit_begin',
  surface: 'admin',
  kind: 'action',
  title: 'Start editing an order',
  summary:
    'Opens a staged edit of a placed order (§8.7): changes are collected and previewed, and nothing changes on the order until `order.edit_commit`. Editable while `unconfirmed`, `unfulfilled` or `partially_fulfilled` and not on a payment-review hold (BR-F18-27); `edit_window_minutes` and `allow_edit_after_payment` apply unless the caller has `orders:edit_override` (BR-F18-28). EDIT_NOT_ALLOWED with `reason` (status, window, payment, hold); EDIT_SESSION_EXISTS with `edit_id` when an edit is already open. The session expires after 2 hours.',
  input: z.object({
    id: Reference,
    reason: z.string().trim().max(500).optional(),
  }),
  output: OrderEditSchema,
  permissions: ['orders:edit'],
  http: { method: 'POST', path: '/order/{id}/edit' },
});

export const orderEditGet = registry.define({
  name: 'order.edit_get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an order edit',
  summary: 'An edit session with its staged operations and its last preview.',
  input: z.object({ edit_id: Reference }),
  output: OrderEditSchema,
  permissions: ['orders:read'],
  http: { method: 'GET', path: '/order-edit/{edit_id}' },
});

export const orderEditStage = registry.define({
  name: 'order.edit_stage',
  surface: 'admin',
  kind: 'action',
  title: 'Stage changes in an order edit',
  summary:
    'Adds operations to an open edit (or, with `replace`, replaces the staged list) and computes the preview: existing lines keep their prices, added lines get the current price, order discounts are rescaled unless `reevaluate_discounts`, shipping is kept unless the delivery changes or `recompute_shipping`, taxes are recalculated (BR-F18-30). Price overrides need `draft_orders:override_price`, manual discounts `discounts:apply_manual`. INVALID_EDIT_OPERATION with `index` and `code` (QUANTITY_BELOW_FULFILLED, LINE_NOT_FOUND, DISCOUNT_NOT_FOUND, VARIANT_NOT_IN_CHANNEL, DELIVERY_OPTION_REQUIRED, ADDRESS_CHANGE_NOT_ALLOWED); EDIT_EXPIRED when the session is closed.',
  input: z.object({
    edit_id: Reference,
    operations: z.array(OrderEditOperationSchema).max(200),
    replace: z.boolean().default(false),
    reevaluate_discounts: z.boolean().optional(),
    recompute_shipping: z.boolean().optional(),
  }),
  output: OrderEditSchema,
  permissions: ['orders:edit'],
  http: { method: 'POST', path: '/order-edit/{edit_id}/stage' },
});

export const orderEditPreview = registry.define({
  name: 'order.edit_preview',
  surface: 'admin',
  kind: 'action',
  title: 'Preview an order edit',
  summary:
    'Computes the preview of the staged operations again against the order as it is now (lines, totals before and after, taxes, stock problems, the balance and the suggested way to settle it).',
  input: z.object({ edit_id: Reference }),
  output: OrderEditPreviewSchema,
  permissions: ['orders:edit'],
  http: { method: 'POST', path: '/order-edit/{edit_id}/preview' },
});

export const orderEditDeliveryOptions = registry.define({
  name: 'order.edit_delivery_options',
  surface: 'admin',
  kind: 'action',
  title: 'List delivery options for an order edit',
  summary:
    'The delivery options F17 offers for the order as edited (shipping address, shippable lines, discounted subtotal), for a `set_delivery` operation. `operations` replaces the staged list for this answer only, e.g. to choose a delivery for a new address before staging both. Empty without a shipping address.',
  input: z.object({
    edit_id: Reference,
    operations: z.array(OrderEditOperationSchema).max(200).optional(),
  }),
  output: z.object({ options: z.array(DeliveryOptionSchema) }),
  permissions: ['orders:edit'],
  http: { method: 'POST', path: '/order-edit/{edit_id}/delivery-options' },
});

export const orderEditCommit = registry.define({
  name: 'order.edit_commit',
  surface: 'admin',
  kind: 'action',
  title: 'Commit an order edit',
  summary:
    'Applies the staged operations (§8.7): new lines are added, decreases and removals cancel units (`quantity` never goes down), prices, discounts, shipping, addresses and totals are replaced by the preview, stock is allocated for added units and released for removed ones (INSUFFICIENT_STOCK unless `allow_oversell`, which needs `inventory:adjust`), and the payment is recomputed. The balance is settled by `balance_action` (default: the channel settings): an amount owed stays due for 72 hours, an amount to give back becomes a refund to the original payment — executed (`auto_refund`, needs `orders:refund`) or granted for review (`grant_only`). CONFLICT when the order changed since the edit began (preview again in a new edit); EDIT_EXPIRED when the session is closed. Emits `order.updated` (with `changes.lines`) and `order.edited`.',
  input: z.object({
    edit_id: Reference,
    balance_action: z
      .object({ type: z.enum(ORDER_EDIT_BALANCE_TYPES), mode: z.enum(ORDER_EDIT_BALANCE_MODES) })
      .optional(),
    allow_oversell: z.boolean().default(false),
    notify_customer: z.boolean().optional(),
  }),
  output: OrderSchema.extend({
    edit_id: z.string(),
    refund_id: z.string().nullable(),
    payment_link: z.string().nullable(),
  }),
  permissions: ['orders:edit'],
  http: { method: 'POST', path: '/order-edit/{edit_id}/commit' },
});

export const orderEditDiscard = registry.define({
  name: 'order.edit_discard',
  surface: 'admin',
  kind: 'action',
  title: 'Discard an order edit',
  summary: 'Closes an open edit without changing the order (timeline `edit_discarded`).',
  input: z.object({ edit_id: Reference }),
  output: OrderEditSchema,
  permissions: ['orders:edit'],
  http: { method: 'POST', path: '/order-edit/{edit_id}/discard' },
});

const EditedEventSchema = z.object({
  order_id: z.string(),
  order_number: z.string().nullable(),
  edit_id: z.string(),
  operations: z.record(z.string(), z.number().int()),
  totals_before: PreviewTotals,
  totals_after: PreviewTotals,
  balance: z.string(),
  currency: z.string(),
});

export const orderEdited = eventRegistry.define({
  type: 'order.edited',
  emitterModule: 'F18',
  subjectType: 'order',
  description:
    'A staged order edit was committed: the count of each operation, the totals before and after and the balance (§7.1).',
  data: EditedEventSchema,
  sample: {
    order_id: 'ord_7GmQ2nWc9RtYb1KzLpE3xA',
    order_number: '1042',
    edit_id: 'oed_3HnR4pXd0SuZc2LaMqF4yB',
    operations: { add_line: 1 },
    totals_before: {
      subtotal: '100.0000',
      discount: '0.0000',
      shipping: '10.0000',
      tax: '20.5600',
      total: '110.0000',
    },
    totals_after: {
      subtotal: '149.0000',
      discount: '0.0000',
      shipping: '10.0000',
      tax: '29.7300',
      total: '159.0000',
    },
    balance: '49.0000',
    currency: 'BAM',
  },
  requiredPermission: 'orders:read',
  containsPii: false,
  channelScoped: true,
});
