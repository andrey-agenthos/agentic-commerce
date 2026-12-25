import { z } from 'zod';
import {
  RETURN_LINE_RESOLUTION_VALUES,
  RETURN_METHOD_VALUES,
  RETURN_NOT_ALLOWED_REASONS,
  RETURN_STATUS_VALUES,
} from './order-returns.js';
import { registry } from './registry.js';

// F18 §9.11 the shopper's returns (slice F18.16, returns part): eligibility, request, list, get,
// cancel and the return label, on the F18.11 staff returns (order-returns.ts). A signed-in
// shopper names their order by `order_id` (customer token); a guest gives the order `token` (and
// its `email` to request a return).

const OrderToken = z.string().min(10).max(64);
const Email = z.string().max(254);
const PublicId = z.string().min(1).max(300);

// ---------------------------------------------------------------------------------------------
// Returns (§9.11)

const OrderAccess = {
  /** `ord_…` id or number of the signed-in shopper's order. */
  order_id: z.string().min(1).max(64).optional(),
  /** The order token of a guest. */
  token: OrderToken.optional(),
};

export const StorefrontReturnReasonSchema = z.object({
  code: z.string(),
  /** In the order's locale when translated. */
  name: z.string(),
  description: z.string().nullable(),
  requires_comment: z.boolean(),
  requires_photo: z.boolean(),
});

export const StorefrontReturnEligibilitySchema = z.object({
  order_id: z.string(),
  allowed_resolutions: z.array(z.enum(RETURN_LINE_RESOLUTION_VALUES)),
  return_methods: z.array(z.enum(RETURN_METHOD_VALUES)),
  reasons: z.array(StorefrontReturnReasonSchema),
  lines: z.array(
    z.object({
      order_line_id: z.string(),
      product_name: z.string(),
      variant_name: z.string().nullable(),
      returnable_quantity: z.number().int(),
      window_ends_at: z.iso.datetime().nullable(),
      reasons_not_returnable: z.array(z.enum(RETURN_NOT_ALLOWED_REASONS)),
      /** The bundle parent line, when the bundle only comes back whole (BR-F11-24, F11.14). */
      whole_bundle_line_id: z.string().nullable().optional(),
    }),
  ),
});

export const StorefrontReturnSchema = z.object({
  id: z.string(),
  number: z.string(),
  order_id: z.string(),
  order_number: z.string().nullable(),
  status: z.enum(RETURN_STATUS_VALUES),
  return_method: z.enum(RETURN_METHOD_VALUES),
  currency: z.string(),
  items_value_amount: z.string(),
  return_shipping_fee_amount: z.string(),
  restocking_fee_amount: z.string(),
  customer_comment: z.string().nullable(),
  rejection_reason: z.string().nullable(),
  return_deadline_at: z.iso.datetime().nullable(),
  lines: z.array(
    z.object({
      order_line_id: z.string(),
      product_name: z.string(),
      variant_name: z.string().nullable(),
      quantity_requested: z.number().int(),
      quantity_approved: z.number().int(),
      quantity_received: z.number().int(),
      reason: z.object({ code: z.string(), name: z.string() }).nullable(),
      resolution: z.enum(RETURN_LINE_RESOLUTION_VALUES),
    }),
  ),
  /** True when a return label or drop-off code can be fetched with `return.get_label`. */
  label_available: z.boolean(),
  requested_at: z.iso.datetime(),
  approved_at: z.iso.datetime().nullable(),
  rejected_at: z.iso.datetime().nullable(),
  received_at: z.iso.datetime().nullable(),
  completed_at: z.iso.datetime().nullable(),
  cancelled_at: z.iso.datetime().nullable(),
  available_actions: z.array(z.string()),
});
export type StorefrontReturn = z.infer<typeof StorefrontReturnSchema>;

export const storefrontReturnEligibilityMine = registry.define({
  name: 'return.eligibility_mine',
  surface: 'storefront',
  kind: 'read_action',
  title: 'What I can return',
  summary:
    'For the shopper’s order (`order_id` with a customer token, or the order `token`): per line the quantity that can still be returned and why not, the resolutions and return methods the channel allows and the return reasons a shopper may choose, translated.',
  // Exactly one of `order_id` and `token` (INVALID otherwise).
  input: z.object(OrderAccess),
  output: StorefrontReturnEligibilitySchema,
  permissions: [],
  http: { method: 'POST', path: '/return/eligibility-mine' },
});

export const storefrontReturnRequestMine = registry.define({
  name: 'return.request_mine',
  surface: 'storefront',
  kind: 'create',
  title: 'Request a return',
  summary:
    'The shopper requests a return of delivered items: lines with a customer-selectable reason code, the comment or photos (F09 storefront uploads) the reason requires (RETURN_REASON_DETAILS_REQUIRED), one resolution for all lines and the return method when the channel offers a choice. RETURN_NOT_ALLOWED outside the window or over the returnable quantity (BR-F18-50). Guests give the order `token` and its `email`.',
  input: z.object({
    ...OrderAccess,
    email: Email.optional(),
    lines: z
      .array(
        z.object({
          order_line_id: PublicId,
          quantity: z.number().int().min(1).max(100_000),
          reason_code: z.string().min(1).max(64),
          comment: z.string().max(1000).optional(),
          photo_asset_ids: z.array(PublicId).max(5).optional(),
        }),
      )
      .min(1)
      .max(500),
    resolution: z.enum(RETURN_LINE_RESOLUTION_VALUES).default('refund'),
    return_method: z.enum(RETURN_METHOD_VALUES).optional(),
    comment: z.string().max(2000).optional(),
  }),
  output: StorefrontReturnSchema,
  permissions: [],
  http: { method: 'POST', path: '/return/request-mine' },
});

export const storefrontReturnListMine = registry.define({
  name: 'return.list_mine',
  surface: 'storefront',
  kind: 'read_action',
  title: 'My returns',
  summary:
    'The returns of the signed-in shopper, newest first, or of the order behind `token`; `order_id` narrows a signed-in shopper’s list to one order.',
  input: z.object(OrderAccess),
  output: z.object({ items: z.array(StorefrontReturnSchema) }),
  permissions: [],
  http: { method: 'POST', path: '/return/list-mine' },
});

export const storefrontReturnGetMine = registry.define({
  name: 'return.get_mine',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get my return',
  summary:
    'One return of the signed-in shopper, or of the order behind `token`. NOT_FOUND for anyone else’s.',
  input: z.object({ id: PublicId, token: OrderToken.optional() }),
  output: StorefrontReturnSchema,
  permissions: [],
  http: { method: 'POST', path: '/return/get-mine' },
});

export const storefrontReturnCancelMine = registry.define({
  name: 'return.cancel_mine',
  surface: 'storefront',
  kind: 'action',
  title: 'Cancel my return',
  summary:
    'The shopper withdraws a requested or approved return before anything arrived; later ones get STATE_TRANSITION.',
  input: z.object({ id: PublicId, token: OrderToken.optional() }),
  output: StorefrontReturnSchema,
  permissions: [],
  destructive: true,
  http: { method: 'POST', path: '/return/cancel-mine' },
});

export const storefrontReturnGetLabel = registry.define({
  name: 'return.get_label',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get my return label',
  summary:
    'The return label of an approved return (F17): a signed URL of the label file, valid 15 minutes, and the carrier’s drop-off `return_code` when it gives one (show it as a QR code). LABEL_NOT_AVAILABLE while the return has no label.',
  input: z.object({ id: PublicId, token: OrderToken.optional() }),
  output: z.object({
    url: z.string().nullable(),
    expires_at: z.iso.datetime().nullable(),
    format: z.string().nullable(),
    return_code: z.string().nullable(),
    carrier: z.string(),
    tracking_number: z.string().nullable(),
  }),
  permissions: [],
  http: { method: 'POST', path: '/return/get-label' },
});
