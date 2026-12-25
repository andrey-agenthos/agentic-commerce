import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F18 §9 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const ORDER_ERRORS = {
  NOTE_EDIT_WINDOW_PASSED: {
    status: 409,
    message: defineMessage({
      key: 'errors.NOTE_EDIT_WINDOW_PASSED',
      source: 'Notes can only be edited or deleted within 24 hours of being added.',
      description:
        'Message of the orders error code NOTE_EDIT_WINDOW_PASSED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NUMBER_FORMAT_COLLISION: {
    status: 409,
    message: defineMessage({
      key: 'errors.NUMBER_FORMAT_COLLISION',
      source:
        'The number format produced numbers that already exist. Change the format in the numbering settings.',
      description:
        'Message of the orders error code NUMBER_FORMAT_COLLISION, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CANCEL_WINDOW_CLOSED: {
    status: 409,
    message: defineMessage({
      key: 'errors.CANCEL_WINDOW_CLOSED',
      source: 'This order can no longer be cancelled online. Please contact the shop.',
      description:
        'Message of the orders error code CANCEL_WINDOW_CLOSED, shown to shoppers when they try to cancel an order after the cancellation window has passed.',
      ui_element: 'message',
    }),
  },
  CANNOT_CANCEL: {
    status: 409,
    message: defineMessage({
      key: 'errors.CANNOT_CANCEL',
      source: 'This order cannot be cancelled online. Please contact the shop.',
      description:
        'Message of the orders error code CANNOT_CANCEL, shown to shoppers when the shop does not allow online cancellation or the order is already being prepared.',
      ui_element: 'message',
    }),
  },
  ORDER_ON_HOLD: {
    status: 409,
    message: defineMessage({
      key: 'errors.ORDER_ON_HOLD',
      source: 'The order is on hold. Release the hold first.',
      description:
        'Message of the orders error code ORDER_ON_HOLD, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ORDER_NOT_PAID: {
    status: 409,
    message: defineMessage({
      key: 'errors.ORDER_NOT_PAID',
      source: 'The order must be paid before it can be fulfilled.',
      description:
        'Message of the orders error code ORDER_NOT_PAID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOTHING_DUE: {
    status: 409,
    message: defineMessage({
      key: 'errors.NOTHING_DUE',
      source: 'Nothing is due on this order.',
      description:
        'Message of the orders error code NOTHING_DUE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOTHING_TO_CAPTURE: {
    status: 409,
    message: defineMessage({
      key: 'errors.NOTHING_TO_CAPTURE',
      source: 'The order has no authorized payment to capture.',
      description:
        'Message of the orders error code NOTHING_TO_CAPTURE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOTHING_TO_VOID: {
    status: 409,
    message: defineMessage({
      key: 'errors.NOTHING_TO_VOID',
      source: 'The order has no authorized payment to void.',
      description:
        'Message of the orders error code NOTHING_TO_VOID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  MARK_AS_PAID_DISABLED: {
    status: 409,
    message: defineMessage({
      key: 'errors.MARK_AS_PAID_DISABLED',
      source: 'Marking orders as paid is turned off for this channel.',
      description:
        'Message of the orders error code MARK_AS_PAID_DISABLED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ORDER_HAS_FULFILLMENTS: {
    status: 409,
    message: defineMessage({
      key: 'errors.ORDER_HAS_FULFILLMENTS',
      source: 'Cancel the fulfillments of this order before cancelling it.',
      description:
        'Message of the orders error code ORDER_HAS_FULFILLMENTS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  QUANTITY_EXCEEDS_UNFULFILLED: {
    status: 422,
    message: defineMessage({
      key: 'errors.QUANTITY_EXCEEDS_UNFULFILLED',
      source: 'The quantity is more than the unfulfilled quantity of the line.',
      description:
        'Message of the orders error code QUANTITY_EXCEEDS_UNFULFILLED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  FULFILLMENT_DELIVERED: {
    status: 409,
    message: defineMessage({
      key: 'errors.FULFILLMENT_DELIVERED',
      source: 'A delivered fulfillment cannot be cancelled. Create a return instead.',
      description:
        'Message of the orders error code FULFILLMENT_DELIVERED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_PICKUP_CODE: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_PICKUP_CODE',
      source: 'The pickup code is not correct.',
      description:
        'Message of the orders error code INVALID_PICKUP_CODE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BUNDLE_INCOMPLETE: {
    status: 422,
    message: defineMessage({
      key: 'errors.BUNDLE_INCOMPLETE',
      source: 'Fulfill all components of a bundle in their bundle quantities.',
      description:
        'Message of the orders error code BUNDLE_INCOMPLETE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BUNDLE_RETURN_INCOMPLETE: {
    status: 422,
    message: defineMessage({
      key: 'errors.BUNDLE_RETURN_INCOMPLETE',
      source: 'This bundle can only be returned whole, with all its items.',
      description:
        'Message of the orders error code BUNDLE_RETURN_INCOMPLETE, shown to shoppers, developers and in the dashboard when a return holds only some items of a bundle.',
      ui_element: 'message',
    }),
  },
  MIXED_FULFILLMENT_TYPES: {
    status: 422,
    message: defineMessage({
      key: 'errors.MIXED_FULFILLMENT_TYPES',
      source: 'Shippable and digital lines cannot be in one fulfillment.',
      description:
        'Message of the orders error code MIXED_FULFILLMENT_TYPES, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ORDER_INVARIANT_VIOLATED: {
    status: 500,
    message: defineMessage({
      key: 'errors.ORDER_INVARIANT_VIOLATED',
      source: 'The order totals do not add up. Nothing was changed.',
      description:
        'Message of the orders error code ORDER_INVARIANT_VIOLATED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SHIPPING_COSTS_ALREADY_GRANTED: {
    status: 409,
    message: defineMessage({
      key: 'errors.SHIPPING_COSTS_ALREADY_GRANTED',
      source: 'The shipping of this order was already refunded.',
      description:
        'Message of the orders error code SHIPPING_COSTS_ALREADY_GRANTED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFUND_UNFULFILLED_USE_CANCEL: {
    status: 422,
    message: defineMessage({
      key: 'errors.REFUND_UNFULFILLED_USE_CANCEL',
      source: 'Only fulfilled items can be refunded. Cancel unfulfilled items instead.',
      description:
        'Message of the orders error code REFUND_UNFULFILLED_USE_CANCEL, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOTHING_TO_REFUND: {
    status: 409,
    message: defineMessage({
      key: 'errors.NOTHING_TO_REFUND',
      source: 'Nothing was paid with the original payment that could be refunded.',
      description:
        'Message of the orders error code NOTHING_TO_REFUND, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  STORE_CREDIT_REQUIRES_CUSTOMER: {
    status: 422,
    message: defineMessage({
      key: 'errors.STORE_CREDIT_REQUIRES_CUSTOMER',
      source: 'Store credit needs a customer account. This order was placed by a guest.',
      description:
        'Message of the orders error code STORE_CREDIT_REQUIRES_CUSTOMER, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  RETURN_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.RETURN_NOT_ALLOWED',
      source: 'This item cannot be returned.',
      description:
        'Message of the orders error code RETURN_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  RETURN_REASON_DETAILS_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.RETURN_REASON_DETAILS_REQUIRED',
      source: 'This return reason needs a comment or a photo.',
      description:
        'Message of the orders error code RETURN_REASON_DETAILS_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  RECEIVE_EXCEEDS_APPROVED: {
    status: 422,
    message: defineMessage({
      key: 'errors.RECEIVE_EXCEEDS_APPROVED',
      source: 'More items were received than the return approved.',
      description:
        'Message of the orders error code RECEIVE_EXCEEDS_APPROVED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  RESOLUTION_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.RESOLUTION_NOT_ALLOWED',
      source: 'This sales channel does not offer that return resolution.',
      description:
        'Message of the orders error code RESOLUTION_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LABEL_NOT_AVAILABLE: {
    status: 404,
    message: defineMessage({
      key: 'errors.LABEL_NOT_AVAILABLE',
      source: 'The return label is not ready yet.',
      description:
        'Message of the order error code LABEL_NOT_AVAILABLE (a shopper asks for the label of a return that has none yet), shown to shoppers in the storefront.',
      ui_element: 'message',
    }),
  },
  INVOICE_ALREADY_EXISTS: {
    status: 409,
    message: defineMessage({
      key: 'errors.INVOICE_ALREADY_EXISTS',
      source: 'This order already has an invoice.',
      description:
        'Message of the order error code INVOICE_ALREADY_EXISTS (requesting an invoice for an order that has an issued invoice; void it first, BR-F18-68), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVOICE_PROVIDER_NOT_CONFIGURED: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVOICE_PROVIDER_NOT_CONFIGURED',
      source: 'No invoice provider is set up for this channel.',
      description:
        'Message of the order error code INVOICE_PROVIDER_NOT_CONFIGURED (requesting an invoice in a channel whose invoice provider is none), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NO_INVOICE_TO_CORRECT: {
    status: 422,
    message: defineMessage({
      key: 'errors.NO_INVOICE_TO_CORRECT',
      source: 'There is no issued invoice to correct.',
      description:
        'Message of the order error code NO_INVOICE_TO_CORRECT (a credit note for an order without an issued invoice, BR-F18-69), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVOICE_NOT_ISSUED: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVOICE_NOT_ISSUED',
      source: 'The invoice has not been issued yet.',
      description:
        'Message of the order error code INVOICE_NOT_ISSUED (sending a document that is not issued), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  DRAFT_INCOMPLETE: {
    status: 422,
    message: defineMessage({
      key: 'errors.DRAFT_INCOMPLETE',
      source: 'The draft order is not complete yet. Add what is missing before completing it.',
      description:
        'Message of the order error code DRAFT_INCOMPLETE (completing a draft order that misses an email, address, line, delivery or taxes; `details.missing` lists them), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRICE_OVERRIDE_REASON_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRICE_OVERRIDE_REASON_REQUIRED',
      source: 'Give a reason for the custom price.',
      description:
        'Message of the order error code PRICE_OVERRIDE_REASON_REQUIRED (a draft line or delivery gets a staff price without a reason, BR-F18-21), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VARIANT_NOT_IN_CHANNEL: {
    status: 422,
    message: defineMessage({
      key: 'errors.VARIANT_NOT_IN_CHANNEL',
      source: 'This product variant is not sold in the channel of the order.',
      description:
        'Message of the order error code VARIANT_NOT_IN_CHANNEL (adding a variant without a listing in the draft order channel, BR-F18-20), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_NOT_APPLICABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_NOT_APPLICABLE',
      source: 'This code cannot be used on this order.',
      description:
        'Message of the order error code VOUCHER_NOT_APPLICABLE (a voucher code that is unknown or cannot apply to the draft order; `details.reason_codes` gives the discount engine reason), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  EDIT_NOT_ALLOWED: {
    status: 409,
    message: defineMessage({
      key: 'errors.EDIT_NOT_ALLOWED',
      source: 'This order cannot be edited now.',
      description:
        'Message of the order error code EDIT_NOT_ALLOWED (starting an order edit on an order whose status, edit window, payment or hold does not allow it; `details.reason` says which), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  EDIT_SESSION_EXISTS: {
    status: 409,
    message: defineMessage({
      key: 'errors.EDIT_SESSION_EXISTS',
      source: 'This order is already being edited. Finish or discard that edit first.',
      description:
        'Message of the order error code EDIT_SESSION_EXISTS (starting an order edit while another edit of the order is open; `details.edit_id` names it), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_EDIT_OPERATION: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_EDIT_OPERATION',
      source: 'One of the staged changes cannot be applied to this order.',
      description:
        'Message of the order error code INVALID_EDIT_OPERATION (staging an order edit operation that does not fit the order; `details.index` and `details.code` say which and why), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  EDIT_EXPIRED: {
    status: 409,
    message: defineMessage({
      key: 'errors.EDIT_EXPIRED',
      source: 'This edit is closed. Start a new edit of the order.',
      description:
        'Message of the order error code EDIT_EXPIRED (staging, previewing or committing an order edit that was committed, discarded or expired), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type OrderErrorCode = keyof typeof ORDER_ERRORS;

/** A domain error of F18 §9: its own status and message key. */
export function orderError(
  code: OrderErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = ORDER_ERRORS[code];
  return new ApiError(
    {
      code,
      message: entry.message.source,
      messageKey: entry.message.key,
      ...(field === undefined ? {} : { field }),
      ...(details === undefined ? {} : { details }),
    },
    { status: entry.status },
  );
}
