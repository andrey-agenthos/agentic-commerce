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
  INSUFFICIENT_STOCK: {
    status: 409,
    message: defineMessage({
      key: 'errors.INSUFFICIENT_STOCK',
      source: 'There is not enough stock to fulfil this request.',
      description:
        'Message of the inventory error code INSUFFICIENT_STOCK (allocation, reallocation or fulfillment needs more units than the warehouses can give), shown to developers and in the dashboard.',
      ui_element: 'message',
    }),
  },
  NO_FULFILLABLE_WAREHOUSE: {
    status: 409,
    message: defineMessage({
      key: 'errors.NO_FULFILLABLE_WAREHOUSE',
      source: 'No warehouse of this channel can fulfil an order to this destination.',
      description:
        'Message of the inventory error code NO_FULFILLABLE_WAREHOUSE (the channel has no active warehouse that ships to the order destination), shown to developers and in the dashboard.',
      ui_element: 'message',
    }),
  },
  NOT_FULFILLABLE_FROM_WAREHOUSE: {
    status: 409,
    message: defineMessage({
      key: 'errors.NOT_FULFILLABLE_FROM_WAREHOUSE',
      source: 'This order cannot be fulfilled from the chosen warehouse.',
      description:
        'Message of the inventory error code NOT_FULFILLABLE_FROM_WAREHOUSE (reallocation to a warehouse that does not serve the order channel or is inactive), shown to developers and in the dashboard.',
      ui_element: 'message',
    }),
  },
  PREORDER_LIMIT_REACHED: {
    status: 409,
    message: defineMessage({
      key: 'errors.PREORDER_LIMIT_REACHED',
      source: 'The preorder limit of this variant is reached.',
      description:
        'Message of the inventory error code PREORDER_LIMIT_REACHED, shown to developers and in the dashboard when a staff order asks for more preorder units than remain.',
      ui_element: 'message',
    }),
  },
  PREORDER_NOT_RELEASED: {
    status: 409,
    message: defineMessage({
      key: 'errors.PREORDER_NOT_RELEASED',
      source: 'This line is still a preorder and cannot be fulfilled yet.',
      description:
        'Message of the inventory error code PREORDER_NOT_RELEASED, shown to developers and in the dashboard when a fulfillment includes a line whose preorder has not ended.',
      ui_element: 'message',
    }),
  },
  SAME_WAREHOUSE: {
    status: 422,
    message: defineMessage({
      key: 'errors.SAME_WAREHOUSE',
      source: 'The source and destination warehouse of a transfer must differ.',
      description:
        'Message of the inventory error code SAME_WAREHOUSE, shown to developers and in the dashboard when a transfer names one warehouse as both ends.',
      ui_element: 'message',
    }),
  },
  INACTIVE_WAREHOUSE: {
    status: 422,
    message: defineMessage({
      key: 'errors.INACTIVE_WAREHOUSE',
      source: 'This warehouse is inactive.',
      description:
        'Message of the inventory error code INACTIVE_WAREHOUSE, shown to developers and in the dashboard when a transfer starts or ends at an inactive warehouse.',
      ui_element: 'message',
    }),
  },
  DUPLICATE_LINE: {
    status: 422,
    message: defineMessage({
      key: 'errors.DUPLICATE_LINE',
      source: 'This variant is already a line of the transfer.',
      description:
        'Message of the inventory error code DUPLICATE_LINE, shown to developers and in the dashboard when a transfer lists the same variant twice.',
      ui_element: 'message',
    }),
  },
  TRANSFER_INSUFFICIENT_STOCK: {
    status: 409,
    message: defineMessage({
      key: 'errors.TRANSFER_INSUFFICIENT_STOCK',
      source: 'The source warehouse does not have enough sellable stock to ship this transfer.',
      description:
        'Message of the inventory error code TRANSFER_INSUFFICIENT_STOCK, shown to developers and in the dashboard when a transfer ships more than the source warehouse can spare.',
      ui_element: 'message',
    }),
  },
  RECEIVE_EXCEEDS_REMAINING: {
    status: 422,
    message: defineMessage({
      key: 'errors.RECEIVE_EXCEEDS_REMAINING',
      source: 'More units were received than remain on this transfer line.',
      description:
        'Message of the inventory error code RECEIVE_EXCEEDS_REMAINING, shown to developers and in the dashboard when a receipt exceeds what is still in transit on a line.',
      ui_element: 'message',
    }),
  },
  TRANSFER_PARTIALLY_RECEIVED: {
    status: 409,
    message: defineMessage({
      key: 'errors.TRANSFER_PARTIALLY_RECEIVED',
      source: 'A transfer with received units cannot be cancelled; close it instead.',
      description:
        'Message of the inventory error code TRANSFER_PARTIALLY_RECEIVED, shown to developers and in the dashboard when cancelling a transfer that has already received units.',
      ui_element: 'message',
    }),
  },
  STOCKTAKE_SCOPE_CONFLICT: {
    status: 409,
    message: defineMessage({
      key: 'errors.STOCKTAKE_SCOPE_CONFLICT',
      source: 'Another open stocktake in this warehouse already counts some of these stock rows.',
      description:
        'Message of the inventory error code STOCKTAKE_SCOPE_CONFLICT, shown to developers and in the dashboard when a stocktake starts with stock rows another active stocktake counts.',
      ui_element: 'message',
    }),
  },
  STOCKTAKE_EMPTY: {
    status: 422,
    message: defineMessage({
      key: 'errors.STOCKTAKE_EMPTY',
      source: 'The scope of this stocktake contains no stock rows.',
      description:
        'Message of the inventory error code STOCKTAKE_EMPTY, shown to developers and in the dashboard when a stocktake starts with nothing to count.',
      ui_element: 'message',
    }),
  },
  STOCKTAKE_TOO_LARGE: {
    status: 422,
    message: defineMessage({
      key: 'errors.STOCKTAKE_TOO_LARGE',
      source: 'This stocktake would have more than 50 000 lines; narrow its scope.',
      description:
        'Message of the inventory error code STOCKTAKE_TOO_LARGE, shown to developers and in the dashboard when the scope of a stocktake resolves to too many lines.',
      ui_element: 'message',
    }),
  },
  NOT_IN_SCOPE: {
    status: 422,
    message: defineMessage({
      key: 'errors.NOT_IN_SCOPE',
      source: 'This variant is not part of the stocktake.',
      description:
        'Message of the inventory error code NOT_IN_SCOPE, shown to developers and in the dashboard when a count names a variant outside the stocktake without add_if_missing.',
      ui_element: 'message',
    }),
  },
  NOTHING_COUNTED: {
    status: 422,
    message: defineMessage({
      key: 'errors.NOTHING_COUNTED',
      source: 'Count at least one line before submitting the stocktake.',
      description:
        'Message of the inventory error code NOTHING_COUNTED, shown to developers and in the dashboard when a stocktake is submitted without any counted line.',
      ui_element: 'message',
    }),
  },
  PENDING_LINES: {
    status: 409,
    message: defineMessage({
      key: 'errors.PENDING_LINES',
      source: 'Some lines are not counted yet; skip them or count them as zero.',
      description:
        'Message of the inventory error code PENDING_LINES, shown to developers and in the dashboard when a stocktake is completed with pending lines and no uncounted policy.',
      ui_element: 'message',
    }),
  },
  STALE_SNAPSHOT: {
    status: 409,
    message: defineMessage({
      key: 'errors.STALE_SNAPSHOT',
      source: 'This stock level is older than the last one synced for the row; it was skipped.',
      description:
        'Message of the inventory error code STALE_SNAPSHOT, shown to developers and in the dashboard when an absolute sync item is older than the last sync of its stock row.',
      ui_element: 'message',
    }),
  },
  UNKNOWN_WAREHOUSE: {
    status: 422,
    message: defineMessage({
      key: 'errors.UNKNOWN_WAREHOUSE',
      source: 'No warehouse matches this reference.',
      description:
        'Message of the inventory error code UNKNOWN_WAREHOUSE, shown to developers and in the dashboard when a sync item names a warehouse that does not exist.',
      ui_element: 'message',
    }),
  },
  WAREHOUSE_EXTERNALLY_MANAGED: {
    status: 409,
    message: defineMessage({
      key: 'errors.WAREHOUSE_EXTERNALLY_MANAGED',
      source: 'Stock in this warehouse is managed by an external system; change it there.',
      description:
        'Message of the inventory error code WAREHOUSE_EXTERNALLY_MANAGED, shown to developers and in the dashboard when a manual adjustment targets a warehouse mastered by a connection that blocks platform adjustments.',
      ui_element: 'message',
    }),
  },
  PREORDER_ACTIVE: {
    status: 409,
    message: defineMessage({
      key: 'errors.PREORDER_ACTIVE',
      source: 'This variant is still in preorder; end the preorder before converting its orders.',
      description:
        'Message of the inventory error code PREORDER_ACTIVE, shown to developers and in the dashboard when preorders are converted for a variant that is still in preorder.',
      ui_element: 'message',
    }),
  },
  ALREADY_AVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.ALREADY_AVAILABLE',
      source: 'This item can be bought now; add it to the cart instead.',
      description:
        'Message of the inventory error code ALREADY_AVAILABLE, shown to developers and in the dashboard when a back-in-stock request is made for a variant that is purchasable in the channel.',
      ui_element: 'message',
    }),
  },
  NOT_AVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.NOT_AVAILABLE',
      source: 'This item is not available in the channel yet, so nobody can be notified.',
      description:
        'Message of the inventory error code NOT_AVAILABLE, shown to developers and in the dashboard when a dispatch wave is started for a variant that is not purchasable in the channel.',
      ui_element: 'message',
    }),
  },
  NOTIFICATIONS_DISABLED: {
    status: 409,
    message: defineMessage({
      key: 'errors.NOTIFICATIONS_DISABLED',
      source: 'Back-in-stock notifications are switched off for this channel.',
      description:
        'Message of the inventory error code NOTIFICATIONS_DISABLED, shown to developers and in the dashboard when a back-in-stock request is made in a channel that does not take them.',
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
