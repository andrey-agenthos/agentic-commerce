import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';
import { INTEGRATION_ERRORS } from './integrations.js';
import { ORDER_ERRORS } from './order-errors.js';

// F16 §9 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const PAYMENT_ERRORS = {
  LIVE_MODE_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.LIVE_MODE_NOT_ALLOWED',
      source: 'Live mode is only available in production environments. Use test mode here.',
      description:
        'Message of the payments error code LIVE_MODE_NOT_ALLOWED, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PAYMENT_METHOD_NOT_AVAILABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.PAYMENT_METHOD_NOT_AVAILABLE',
      source: 'This payment method is not available for this checkout or order.',
      description:
        'Message of the payments error code PAYMENT_METHOD_NOT_AVAILABLE, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GATEWAY_NOT_AVAILABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.GATEWAY_NOT_AVAILABLE',
      source: 'This payment provider is not available for this checkout or order.',
      description:
        'Message of the payments error code GATEWAY_NOT_AVAILABLE, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CHECKOUT_NOT_READY_FOR_PAYMENT: {
    status: 422,
    message: defineMessage({
      key: 'errors.CHECKOUT_NOT_READY_FOR_PAYMENT',
      source: 'The checkout is not ready for payment yet. Resolve the listed problems first.',
      description:
        'Message of the payments error code CHECKOUT_NOT_READY_FOR_PAYMENT, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ORDER_NOT_PAYABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.ORDER_NOT_PAYABLE',
      source: 'This order cannot take payments: it is cancelled or already paid.',
      description:
        'Message of the payments error code ORDER_NOT_PAYABLE, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  AMOUNT_EXCEEDS_DUE: {
    status: 422,
    message: defineMessage({
      key: 'errors.AMOUNT_EXCEEDS_DUE',
      source: 'The amount is higher than what is still due.',
      description:
        'Message of the payments error code AMOUNT_EXCEEDS_DUE, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  AMOUNT_PRECISION_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.AMOUNT_PRECISION_INVALID',
      source: 'The amount has more decimal places than the currency allows.',
      description:
        'Message of the payments error code AMOUNT_PRECISION_INVALID, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PAYMENT_ATTEMPTS_EXCEEDED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PAYMENT_ATTEMPTS_EXCEEDED',
      source:
        'Too many failed payment attempts. Choose another payment method or contact the store.',
      description:
        'Message of the payments error code PAYMENT_ATTEMPTS_EXCEEDED, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  DUPLICATE_PAYMENT_ATTEMPT: {
    status: 409,
    message: defineMessage({
      key: 'errors.DUPLICATE_PAYMENT_ATTEMPT',
      source:
        'A payment for the same amount was just started. Wait for its result before trying again.',
      description:
        'Message of the payments error code DUPLICATE_PAYMENT_ATTEMPT, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PAN_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PAN_NOT_ALLOWED',
      source:
        'Card numbers must never be sent to this API. Use the payment provider’s hosted fields.',
      description:
        'Message of the payments error code PAN_NOT_ALLOWED, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GATEWAY_ERROR: {
    status: 422,
    message: defineMessage({
      key: 'errors.GATEWAY_ERROR',
      source: 'The payment provider declined or could not process the payment.',
      description:
        'Message of the payments error code GATEWAY_ERROR, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TRANSACTION_NOT_PROCESSABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.TRANSACTION_NOT_PROCESSABLE',
      source: 'This payment has no step waiting for the shopper.',
      description:
        'Message of the payments error code TRANSACTION_NOT_PROCESSABLE, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ACTION_NOT_AVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.ACTION_NOT_AVAILABLE',
      source: 'This action is not available for the payment in its current state.',
      description:
        'Message of the payments error code ACTION_NOT_AVAILABLE, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  AMOUNT_EXCEEDS_AUTHORIZED: {
    status: 422,
    message: defineMessage({
      key: 'errors.AMOUNT_EXCEEDS_AUTHORIZED',
      source: 'The amount exceeds the authorized amount.',
      description:
        'Message of the payments error code AMOUNT_EXCEEDS_AUTHORIZED, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PARTIAL_CAPTURE_NOT_SUPPORTED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PARTIAL_CAPTURE_NOT_SUPPORTED',
      source: 'This payment provider can only capture the full authorized amount.',
      description:
        'Message of the payments error code PARTIAL_CAPTURE_NOT_SUPPORTED, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  AMOUNT_GREATER_THAN_AVAILABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.AMOUNT_GREATER_THAN_AVAILABLE',
      source: 'The amount is higher than what can still be refunded.',
      description:
        'Message of the payments error code AMOUNT_GREATER_THAN_AVAILABLE, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CREDENTIALS_MODE_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.CREDENTIALS_MODE_MISMATCH',
      source:
        'The connection’s credentials belong to the other mode. Use test credentials in test mode and live credentials in live mode.',
      description:
        'Message of the payments error code CREDENTIALS_MODE_MISMATCH, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  // The same code and message as F24's (one message per key, 01 §17).
  CREDENTIALS_INVALID: INTEGRATION_ERRORS.CREDENTIALS_INVALID,
  REQUEST_NOT_PENDING: {
    status: 409,
    message: defineMessage({
      key: 'errors.REQUEST_NOT_PENDING',
      source: 'This payment request already has a result.',
      description:
        'Message of the payments error code REQUEST_NOT_PENDING, shown to developers, shoppers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  // The same code and message as F18's (one message per key, 01 §17).
  MARK_AS_PAID_DISABLED: ORDER_ERRORS.MARK_AS_PAID_DISABLED,
  PROOF_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PROOF_REQUIRED',
      source: 'Attach a proof of payment: this channel requires one to mark payments as paid.',
      description:
        'Message of the payments error code PROOF_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ALREADY_PAID: {
    status: 409,
    message: defineMessage({
      key: 'errors.ALREADY_PAID',
      source: 'Nothing is outstanding on this payment: it is already paid.',
      description:
        'Message of the payments error code ALREADY_PAID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type PaymentErrorCode = keyof typeof PAYMENT_ERRORS;

/** A domain error of F16 §9: its own status and message key. */
export function paymentError(
  code: PaymentErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = PAYMENT_ERRORS[code];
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
