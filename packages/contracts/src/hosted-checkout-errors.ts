import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { CHECKOUT_ERRORS } from './checkout-errors.js';
import { ApiError } from './errors.js';

// F30 §9 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.
// INVALID_TOKEN, TOKEN_EXPIRED, CHECKOUT_EXPIRED and VERSION_CONFLICT are the existing codes.

export const HOSTED_CHECKOUT_ERRORS = {
  HOSTED_CHECKOUT_DISABLED: {
    status: 409,
    message: defineMessage({
      key: 'errors.HOSTED_CHECKOUT_DISABLED',
      source: 'Hosted checkout is not enabled for this channel.',
      description:
        'Message of the hosted checkout error code HOSTED_CHECKOUT_DISABLED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  HOSTED_CHECKOUT_NOT_READY: {
    status: 422,
    message: defineMessage({
      key: 'errors.HOSTED_CHECKOUT_NOT_READY',
      source: 'Hosted checkout cannot be enabled yet: fix the blocking readiness checks first.',
      description:
        'Message of the hosted checkout error code HOSTED_CHECKOUT_NOT_READY, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  HOSTED_CHECKOUT_KEY_REQUIRED: {
    status: 403,
    message: defineMessage({
      key: 'errors.HOSTED_CHECKOUT_KEY_REQUIRED',
      source: 'Only the hosted checkout key can redeem a handoff.',
      description:
        'Message of the hosted checkout error code HOSTED_CHECKOUT_KEY_REQUIRED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  HANDOFF_ALREADY_USED: {
    status: 409,
    message: defineMessage({
      key: 'errors.HANDOFF_ALREADY_USED',
      source: 'This checkout link was already used. Open the checkout from the store again.',
      description:
        'Message of the hosted checkout error code HANDOFF_ALREADY_USED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  // The F15 checkout already declares `errors.CHECKOUT_ALREADY_COMPLETED` (its ALREADY_COMPLETED code).
  CHECKOUT_ALREADY_COMPLETED: { status: 409, message: CHECKOUT_ERRORS.ALREADY_COMPLETED.message },
  CHECKOUT_EMPTY: {
    status: 422,
    message: defineMessage({
      key: 'errors.CHECKOUT_EMPTY',
      source: 'The checkout has no items.',
      description:
        'Message of the hosted checkout error code CHECKOUT_EMPTY, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  RETURN_URL_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.RETURN_URL_NOT_ALLOWED',
      source: 'The return URL is not on an allowed origin of the channel.',
      description:
        'Message of the hosted checkout error code RETURN_URL_NOT_ALLOWED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CONTRAST_TOO_LOW: {
    status: 422,
    message: defineMessage({
      key: 'errors.CONTRAST_TOO_LOW',
      source: 'These colors do not have enough contrast to be readable.',
      description:
        'Message of the hosted checkout error code CONTRAST_TOO_LOW, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  DOMAIN_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.DOMAIN_INVALID',
      source: 'Choose an active checkout domain of this environment.',
      description:
        'Message of the hosted checkout error code DOMAIN_INVALID, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PERMALINKS_DISABLED: {
    status: 409,
    message: defineMessage({
      key: 'errors.PERMALINKS_DISABLED',
      source: 'Cart links are turned off in the hosted checkout settings.',
      description:
        'Message of the hosted checkout error code PERMALINKS_DISABLED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOO_MANY_LINES: {
    status: 422,
    message: defineMessage({
      key: 'errors.TOO_MANY_LINES',
      source: 'The link has more lines than the hosted checkout allows.',
      description:
        'Message of the hosted checkout error code TOO_MANY_LINES, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOCALE_NOT_ENABLED: {
    status: 422,
    message: defineMessage({
      key: 'errors.LOCALE_NOT_ENABLED',
      source: 'The locale is not enabled for this environment.',
      description:
        'Message of the error code LOCALE_NOT_ENABLED, shown to developers and in the dashboard when a translation names a language the environment does not use.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type HostedCheckoutErrorCode = keyof typeof HOSTED_CHECKOUT_ERRORS;

/** A domain error of F30 §9: its own status and message key. */
export function hostedCheckoutError(
  code: HostedCheckoutErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = HOSTED_CHECKOUT_ERRORS[code];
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
