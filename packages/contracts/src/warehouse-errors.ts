import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F10 §9.2 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const WAREHOUSE_ERRORS = {
  PICKUP_HOURS_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PICKUP_HOURS_REQUIRED',
      source:
        'A pickup point needs regular opening hours and either coordinates or a city, postal code and country.',
      description:
        'Message of the warehouses error code PICKUP_HOURS_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INTEGRATION_UNAVAILABLE: {
    status: 503,
    message: defineMessage({
      key: 'errors.INTEGRATION_UNAVAILABLE',
      source: 'No geocoding service is connected to this environment.',
      description:
        'Message of the warehouses error code INTEGRATION_UNAVAILABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type WarehouseErrorCode = keyof typeof WAREHOUSE_ERRORS;

/** A domain error of F10 §9: its own status and message key. */
export function warehouseError(
  code: WarehouseErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = WAREHOUSE_ERRORS[code];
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
