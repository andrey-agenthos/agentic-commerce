import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F17 §9 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const SHIPPING_ERRORS = {
  ZONE_OVERLAP: {
    status: 409,
    message: defineMessage({
      key: 'errors.ZONE_OVERLAP',
      source:
        'Two zones of a channel cover the same country with the same specificity. Restrict one of them by regions or postal codes, or remove the country from one zone.',
      description:
        'Message of the shipping error code ZONE_OVERLAP, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  DEFAULT_ZONE_CONFLICT: {
    status: 409,
    message: defineMessage({
      key: 'errors.DEFAULT_ZONE_CONFLICT',
      source:
        'A channel can have only one default (rest of world) zone.',
      description:
        'Message of the shipping error code DEFAULT_ZONE_CONFLICT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_POSTAL_PATTERN: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_POSTAL_PATTERN',
      source:
        'This postal code pattern is not valid. Use an exact code, a prefix with a trailing *, a range such as 80-000..84-999 or a regular expression starting with re:.',
      description:
        'Message of the shipping error code INVALID_POSTAL_PATTERN, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ZONE_NOT_IN_CHANNEL: {
    status: 422,
    message: defineMessage({
      key: 'errors.ZONE_NOT_IN_CHANNEL',
      source:
        'The shipping zone of this method is not assigned to that channel. Assign the zone to the channel first.',
      description:
        'Message of the shipping error code ZONE_NOT_IN_CHANNEL, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TIER_OVERLAP: {
    status: 422,
    message: defineMessage({
      key: 'errors.TIER_OVERLAP',
      source:
        'Rate tiers for the same channel, basis and destination must not overlap.',
      description:
        'Message of the shipping error code TIER_OVERLAP, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CURRENCY_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.CURRENCY_MISMATCH',
      source:
        'The currency does not match the currency of the channel.',
      description:
        'Message of the shipping error code CURRENCY_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CARRIER_SERVICE_UNKNOWN: {
    status: 422,
    message: defineMessage({
      key: 'errors.CARRIER_SERVICE_UNKNOWN',
      source:
        'This carrier service is not enabled on the carrier account.',
      description:
        'Message of the shipping error code CARRIER_SERVICE_UNKNOWN, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  WAREHOUSE_NOT_GEOCODED: {
    status: 422,
    message: defineMessage({
      key: 'errors.WAREHOUSE_NOT_GEOCODED',
      source:
        'The warehouse has no coordinates. Add them before using a radius for local delivery.',
      description:
        'Message of the shipping error code WAREHOUSE_NOT_GEOCODED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type ShippingErrorCode = keyof typeof SHIPPING_ERRORS;

/** A domain error of F17 §9: its own status and message key. */
export function shippingError(
  code: ShippingErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = SHIPPING_ERRORS[code];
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
