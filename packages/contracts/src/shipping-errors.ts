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
      source: 'A channel can have only one default (rest of world) zone.',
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
      source: 'Rate tiers for the same channel, basis and destination must not overlap.',
      description:
        'Message of the shipping error code TIER_OVERLAP, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CARRIER_SERVICE_UNKNOWN: {
    status: 422,
    message: defineMessage({
      key: 'errors.CARRIER_SERVICE_UNKNOWN',
      source: 'This carrier service is not enabled on the carrier account.',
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
  OPTION_NO_LONGER_AVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.OPTION_NO_LONGER_AVAILABLE',
      source:
        'The selected delivery option is no longer available for this cart and address. Choose another delivery option.',
      description:
        'Message of the shipping error code OPTION_NO_LONGER_AVAILABLE, shown to shoppers and developers when a delivery option is re-quoted or selected.',
      ui_element: 'message',
    }),
  },
  PICKUP_POINT_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PICKUP_POINT_REQUIRED',
      source: 'Choose a pickup point for this delivery option.',
      description:
        'Message of the shipping error code PICKUP_POINT_REQUIRED, shown to shoppers when a pickup point method is selected without a point.',
      ui_element: 'message',
    }),
  },
  PICKUP_POINT_INCOMPATIBLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.PICKUP_POINT_INCOMPATIBLE',
      source:
        'This pickup point cannot be used with the selected delivery option. Choose another pickup point.',
      description:
        'Message of the shipping error code PICKUP_POINT_INCOMPATIBLE, shown to shoppers when the point is inactive, of another provider or type, outside the zone or too small for the parcel.',
      ui_element: 'message',
    }),
  },
  GEOCODE_FAILED: {
    status: 422,
    message: defineMessage({
      key: 'errors.GEOCODE_FAILED',
      source: 'We could not find this location. Check the address or postal code.',
      description:
        'Message of the shipping error code GEOCODE_FAILED, shown when a pickup point search cannot place the address or postal code on the map.',
      ui_element: 'message',
    }),
  },
  PHONE_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PHONE_REQUIRED',
      source: 'This delivery option needs a phone number.',
      description:
        'Message of the shipping error code PHONE_REQUIRED, shown to shoppers when a method that requires a phone is selected without one.',
      ui_element: 'message',
    }),
  },
  CARRIER_AUTH_FAILED: {
    status: 422,
    message: defineMessage({
      key: 'errors.CARRIER_AUTH_FAILED',
      source:
        'The carrier refused the credentials of this connection. Check the API credentials in the integration and try again.',
      description:
        'Message of the shipping error code CARRIER_AUTH_FAILED, shown in the dashboard when a carrier account is connected or tested with credentials the carrier rejects.',
      ui_element: 'message',
    }),
  },
  CARRIER_UNAVAILABLE: {
    status: 503,
    message: defineMessage({
      key: 'errors.CARRIER_UNAVAILABLE',
      source: 'The carrier did not answer. Try again in a few minutes.',
      description:
        'Message of the shipping error code CARRIER_UNAVAILABLE, shown when the carrier adapter times out, fails or its circuit breaker is open.',
      ui_element: 'message',
    }),
  },
  CAPABILITY_NOT_SUPPORTED: {
    status: 422,
    message: defineMessage({
      key: 'errors.CAPABILITY_NOT_SUPPORTED',
      source: 'This carrier account does not support this action.',
      description:
        'Message of the shipping error code CAPABILITY_NOT_SUPPORTED, shown when an action needs a carrier capability the account lacks (for example pickup point sync).',
      ui_element: 'message',
    }),
  },
  CARRIER_CONNECTION_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.CARRIER_CONNECTION_INVALID',
      source:
        'This integration connection cannot be used for a carrier account. Choose an active shipping connection whose mode matches the account.',
      description:
        'Message of the shipping error code CARRIER_CONNECTION_INVALID, shown when a carrier account is bound to a connection that is not an active shipping connection or whose mode differs.',
      ui_element: 'message',
    }),
  },
  LABEL_ALREADY_EXISTS: {
    status: 409,
    message: defineMessage({
      key: 'errors.LABEL_ALREADY_EXISTS',
      source:
        'This fulfillment already has a shipping label. Void it first, or buy an additional label on purpose.',
      description:
        'Message of the shipping error code LABEL_ALREADY_EXISTS, shown when a label is bought for a fulfillment that already has a purchased label and no additional label was asked for.',
      ui_element: 'message',
    }),
  },
  FULFILLMENT_STATE_INVALID: {
    status: 409,
    message: defineMessage({
      key: 'errors.FULFILLMENT_STATE_INVALID',
      source: 'A shipping label cannot be bought for this fulfillment in its current status.',
      description:
        'Message of the shipping error code FULFILLMENT_STATE_INVALID, shown when a label is bought for a fulfillment that is cancelled, delivered or waiting for approval.',
      ui_element: 'message',
    }),
  },
  CARRIER_VALIDATION: {
    status: 422,
    message: defineMessage({
      key: 'errors.CARRIER_VALIDATION',
      source:
        'The carrier rejected the shipment details. Check the addresses, phone number and parcels, then try again.',
      description:
        'Message of the shipping error code CARRIER_VALIDATION, shown when the carrier refuses a label because of the address, phone, parcel size or other shipment data.',
      ui_element: 'message',
    }),
  },
  LABEL_PURCHASE_FAILED: {
    status: 502,
    message: defineMessage({
      key: 'errors.LABEL_PURCHASE_FAILED',
      source:
        'The carrier could not create the label. Check the carrier portal before trying again, so the parcel is not paid twice.',
      description:
        'Message of the shipping error code LABEL_PURCHASE_FAILED, shown when a label purchase fails at the carrier (outage, timeout or an unexpected answer).',
      ui_element: 'message',
    }),
  },
  VOID_NOT_ALLOWED: {
    status: 409,
    message: defineMessage({
      key: 'errors.VOID_NOT_ALLOWED',
      source:
        'This label can no longer be voided: the parcel is already moving, the label is not purchased or the carrier refused.',
      description:
        'Message of the shipping error code VOID_NOT_ALLOWED, shown when a label is voided after the carrier scanned the parcel, outside the void window or in a status that cannot be voided.',
      ui_element: 'message',
    }),
  },
  LABEL_FILE_UNAVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.LABEL_FILE_UNAVAILABLE',
      source: 'No label file is stored for this label. Download it from the carrier portal.',
      description:
        'Message of the shipping error code LABEL_FILE_UNAVAILABLE, shown when a label is downloaded that has no stored file (not purchased, or the file storage is not available).',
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
