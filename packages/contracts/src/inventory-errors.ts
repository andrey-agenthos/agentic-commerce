import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F10 §9.4 and §9.6 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const INVENTORY_ERRORS = {
  REASON_DIRECTION_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.REASON_DIRECTION_MISMATCH',
      source: 'This adjustment reason does not allow a change in that direction.',
      description:
        'Message of the inventory error code REASON_DIRECTION_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOTE_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.NOTE_REQUIRED',
      source: 'This adjustment reason requires a note.',
      description:
        'Message of the inventory error code NOTE_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  UNIT_COST_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.UNIT_COST_REQUIRED',
      source: 'This adjustment reason requires a unit cost.',
      description:
        'Message of the inventory error code UNIT_COST_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BELOW_ALLOCATED: {
    status: 409,
    message: defineMessage({
      key: 'errors.BELOW_ALLOCATED',
      source:
        'The change would leave less stock on hand than is allocated to orders. Use force to allow it.',
      description:
        'Message of the inventory error code BELOW_ALLOCATED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  UNKNOWN_SKU: {
    status: 404,
    message: defineMessage({
      key: 'errors.UNKNOWN_SKU',
      source: 'No variant has this SKU.',
      description:
        'Message of the inventory error code UNKNOWN_SKU, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SYSTEM_REASON_IMMUTABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.SYSTEM_REASON_IMMUTABLE',
      source:
        'This is a built-in adjustment reason: only its name, description, order, note requirement and active flag can change, and it cannot be deleted.',
      description:
        'Message of the inventory error code SYSTEM_REASON_IMMUTABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type InventoryErrorCode = keyof typeof INVENTORY_ERRORS;

/** A domain error of F10 §9.4/§9.6: its own status and message key. */
export function inventoryError(
  code: InventoryErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = INVENTORY_ERRORS[code];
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
