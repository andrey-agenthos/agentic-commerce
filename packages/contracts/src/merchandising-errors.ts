import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F11 §8.10.1 and §9.1.3 bundle error codes as F26 messages (`errors.<CODE>`), plus the HTTP status.

export const MERCHANDISING_ERRORS = {
  BUNDLE_NESTING_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.BUNDLE_NESTING_NOT_ALLOWED',
      source: 'A bundle cannot contain another bundle.',
      description:
        'Message of the bundles error code BUNDLE_NESTING_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BUNDLE_CHOICES_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.BUNDLE_CHOICES_REQUIRED',
      source: 'Choose the options of every choice group of the bundle.',
      description:
        'Message of the bundles error code BUNDLE_CHOICES_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BUNDLE_CHOICES_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.BUNDLE_CHOICES_INVALID',
      source: 'The chosen bundle options do not match the choice group.',
      description:
        'Message of the bundles error code BUNDLE_CHOICES_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BUNDLE_COMPONENT_UNAVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.BUNDLE_COMPONENT_UNAVAILABLE',
      source: 'A component of the bundle cannot be bought in this channel.',
      description:
        'Message of the bundles error code BUNDLE_COMPONENT_UNAVAILABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type MerchandisingErrorCode = keyof typeof MERCHANDISING_ERRORS;

/** A domain error of F11: its own status and message key. */
export function merchandisingError(
  code: MerchandisingErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = MERCHANDISING_ERRORS[code];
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
