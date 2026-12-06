import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F14 §9 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const CUSTOMER_ERRORS = {
  INVALID_EMAIL: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_EMAIL',
      source: 'Enter a valid email address.',
      description:
        'Message of the customers error code INVALID_EMAIL, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_PHONE: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_PHONE',
      source: 'Enter a valid phone number in international format, for example +38751234567.',
      description:
        'Message of the customers error code INVALID_PHONE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_ADDRESS: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_ADDRESS',
      source: 'The address is incomplete or one of its fields is not valid.',
      description:
        'Message of the customers error code INVALID_ADDRESS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ADDRESS_LIMIT_REACHED: {
    status: 422,
    message: defineMessage({
      key: 'errors.ADDRESS_LIMIT_REACHED',
      source: 'A customer can have at most 100 addresses.',
      description:
        'Message of the customers error code ADDRESS_LIMIT_REACHED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PIN_LIMIT: {
    status: 422,
    message: defineMessage({
      key: 'errors.PIN_LIMIT',
      source: 'A customer can have at most 3 pinned notes.',
      description:
        'Message of the customers error code PIN_LIMIT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type CustomerErrorCode = keyof typeof CUSTOMER_ERRORS;

/** A domain error of F14 §9: its own status and message key. */
export function customerError(
  code: CustomerErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = CUSTOMER_ERRORS[code];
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
