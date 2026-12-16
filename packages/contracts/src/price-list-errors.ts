import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';
import { PRODUCT_ERRORS } from './product-errors.js';

// F12 §9.5 price list domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of
// each code. `CURRENCY_MISMATCH` is shared with F07 (one declaration per key).

export const PRICE_LIST_ERRORS = {
  CURRENCY_MISMATCH: PRODUCT_ERRORS.CURRENCY_MISMATCH,
  PRICE_LIST_CURRENCY_IMMUTABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRICE_LIST_CURRENCY_IMMUTABLE',
      source: 'The currency of a price list cannot change after it is created.',
      description:
        'Message of the price list error code PRICE_LIST_CURRENCY_IMMUTABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ENTRY_TARGET_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.ENTRY_TARGET_REQUIRED',
      source: 'A price list entry needs exactly one of a variant, a SKU or a product.',
      description:
        'Message of the price list error code ENTRY_TARGET_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ENTRY_VALUE_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.ENTRY_VALUE_REQUIRED',
      source: 'A price list entry needs exactly one of a price or an adjustment percent.',
      description:
        'Message of the price list error code ENTRY_VALUE_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TIER_PRICE_NOT_DESCENDING: {
    status: 422,
    message: defineMessage({
      key: 'errors.TIER_PRICE_NOT_DESCENDING',
      source: 'A tier for a higher quantity must not cost more than a tier for a lower quantity.',
      description:
        'Message of the price list error code TIER_PRICE_NOT_DESCENDING, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TIER_LIMIT_EXCEEDED: {
    status: 422,
    message: defineMessage({
      key: 'errors.TIER_LIMIT_EXCEEDED',
      source: 'A variant or product can have at most 20 tiers in one price list.',
      description:
        'Message of the price list error code TIER_LIMIT_EXCEEDED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GIFT_CARD_NOT_PRICEABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.GIFT_CARD_NOT_PRICEABLE',
      source: 'Gift cards have fixed denominations and cannot be in a price list.',
      description:
        'Message of the price list error code GIFT_CARD_NOT_PRICEABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VARIANT_NOT_IN_CURRENCY_CHANNEL: {
    status: 422,
    message: defineMessage({
      key: 'errors.VARIANT_NOT_IN_CURRENCY_CHANNEL',
      source:
        'The variant has no price in any channel of the price list currency, so the entry is not used yet.',
      description:
        'Message of the price list error code VARIANT_NOT_IN_CURRENCY_CHANNEL, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRICE_LIST_ENTRY_LIMIT: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRICE_LIST_ENTRY_LIMIT',
      source: 'A price list can have at most 200 000 entries.',
      description:
        'Message of the price list error code PRICE_LIST_ENTRY_LIMIT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  IMPORT_FAILED: {
    status: 422,
    message: defineMessage({
      key: 'errors.IMPORT_FAILED',
      source: 'The file has rows that cannot be imported; nothing was changed.',
      description:
        'Message of the price list error code IMPORT_FAILED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRICE_RULE_TARGET_TAKEN: {
    status: 409,
    message: defineMessage({
      key: 'errors.PRICE_RULE_TARGET_TAKEN',
      source: 'Another active or paused rule already sets the prices of this channel.',
      description:
        'Message of the channel price rule error code PRICE_RULE_TARGET_TAKEN, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRICE_RULE_CYCLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRICE_RULE_CYCLE',
      source: 'Rules would derive a channel from itself, or chain more than three channels.',
      description:
        'Message of the channel price rule error code PRICE_RULE_CYCLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRICE_RULE_RUN_IN_PROGRESS: {
    status: 409,
    message: defineMessage({
      key: 'errors.PRICE_RULE_RUN_IN_PROGRESS',
      source: 'This rule is running already. Try again when the run ends.',
      description:
        'Message of the channel price rule error code PRICE_RULE_RUN_IN_PROGRESS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  RATE_CONFIRMATION_REQUIRED: {
    status: 409,
    message: defineMessage({
      key: 'errors.RATE_CONFIRMATION_REQUIRED',
      source: 'The exchange rate moved more than the guard allows. Confirm the new rate to resume.',
      description:
        'Message of the channel price rule error code RATE_CONFIRMATION_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRICE_RULE_CHANNELS_FIXED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRICE_RULE_CHANNELS_FIXED',
      source: 'The channels of a rule can change only while it is a draft.',
      description:
        'Message of the channel price rule error code PRICE_RULE_CHANNELS_FIXED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRICE_RULE_ACTIVE: {
    status: 409,
    message: defineMessage({
      key: 'errors.PRICE_RULE_ACTIVE',
      source: 'Deactivate or pause the rule before you delete it.',
      description:
        'Message of the channel price rule error code PRICE_RULE_ACTIVE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRICE_RULE_RATE_NOT_FOUND: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRICE_RULE_RATE_NOT_FOUND',
      source: 'No exchange rate is available between the currencies of the two channels.',
      description:
        'Message of the channel price rule error code PRICE_RULE_RATE_NOT_FOUND, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type PriceListErrorCode = keyof typeof PRICE_LIST_ERRORS;

/** A domain error of F12 §9.5: its own status and message key. */
export function priceListError(
  code: PriceListErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = PRICE_LIST_ERRORS[code];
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
