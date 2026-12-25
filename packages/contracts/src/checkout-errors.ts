import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F15 §9.2 checkout domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of
// each code. `INVALID_EMAIL` and `ACCOUNT_DISABLED` are F14's (`customerError`).

export const CHECKOUT_ERRORS = {
  VARIANT_NOT_AVAILABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VARIANT_NOT_AVAILABLE',
      source: 'This product cannot be bought in this channel right now.',
      description:
        'Message of the checkout error code VARIANT_NOT_AVAILABLE, shown to shoppers and developers when a line cannot be added.',
      ui_element: 'message',
    }),
  },
  EARLY_ACCESS_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.EARLY_ACCESS_REQUIRED',
      source: 'This product is only for members of a loyalty tier until it goes on sale.',
      description:
        'Message of the checkout error code EARLY_ACCESS_REQUIRED, shown to shoppers when a product is on early sale for a loyalty tier they do not have (details name the tier and the time).',
      ui_element: 'message',
    }),
  },
  QUANTITY_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.QUANTITY_INVALID',
      source: 'This quantity is not allowed for this product.',
      description:
        'Message of the checkout error code QUANTITY_INVALID, shown to shoppers and developers when a line quantity is below the minimum, above the maximum or not a multiple of the step.',
      ui_element: 'message',
    }),
  },
  MAX_LINES_REACHED: {
    status: 422,
    message: defineMessage({
      key: 'errors.MAX_LINES_REACHED',
      source: 'The cart cannot have more lines.',
      description:
        'Message of the checkout error code MAX_LINES_REACHED, shown to shoppers and developers when a cart is full.',
      ui_element: 'message',
    }),
  },
  LINE_NOT_FOUND: {
    status: 404,
    message: defineMessage({
      key: 'errors.LINE_NOT_FOUND',
      source: 'The cart has no such line.',
      description:
        'Message of the checkout error code LINE_NOT_FOUND, shown to developers when a request names a line that is not in the checkout.',
      ui_element: 'message',
    }),
  },
  LINE_NOT_EDITABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.LINE_NOT_EDITABLE',
      source: 'This line is managed by the store and cannot be changed.',
      description:
        'Message of the checkout error code LINE_NOT_EDITABLE, shown to shoppers and developers when a gift or bundle component line is edited directly.',
      ui_element: 'message',
    }),
  },
  CHECKOUT_NOT_ACTIVE: {
    status: 409,
    message: defineMessage({
      key: 'errors.CHECKOUT_NOT_ACTIVE',
      source: 'This checkout is completed or expired and cannot be changed.',
      description:
        'Message of the checkout error code CHECKOUT_NOT_ACTIVE, shown to shoppers and developers when a completed or expired checkout is changed.',
      ui_element: 'message',
    }),
  },
  CHECKOUT_OWNED_BY_CUSTOMER: {
    status: 422,
    message: defineMessage({
      key: 'errors.CHECKOUT_OWNED_BY_CUSTOMER',
      source: "The email of a signed-in customer's checkout is the account email.",
      description:
        'Message of the checkout error code CHECKOUT_OWNED_BY_CUSTOMER, shown to shoppers and developers when the email of a customer checkout is changed.',
      ui_element: 'message',
    }),
  },
  CHECKOUT_OWNED_BY_OTHER_CUSTOMER: {
    status: 409,
    message: defineMessage({
      key: 'errors.CHECKOUT_OWNED_BY_OTHER_CUSTOMER',
      source: 'This checkout belongs to another customer.',
      description:
        'Message of the checkout error code CHECKOUT_OWNED_BY_OTHER_CUSTOMER, shown to developers and support when a checkout is attached to a second customer.',
      ui_element: 'message',
    }),
  },
  METADATA_LIMIT: {
    status: 422,
    message: defineMessage({
      key: 'errors.METADATA_LIMIT',
      source: 'Storefront metadata allows at most 20 keys, none starting with _ or app.',
      description:
        'Message of the checkout error code METADATA_LIMIT, shown to developers when storefront metadata breaks the limits.',
      ui_element: 'message',
    }),
  },
  ADDRESS_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.ADDRESS_INVALID',
      source: 'The address is not valid for its country.',
      description:
        'Message of the checkout error code ADDRESS_INVALID, shown to shoppers and developers next to the address field that failed validation.',
      ui_element: 'message',
    }),
  },
  SHIPPING_NOT_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SHIPPING_NOT_REQUIRED',
      source: 'Nothing in this cart needs to be delivered.',
      description:
        'Message of the checkout error code SHIPPING_NOT_REQUIRED, shown to shoppers and developers when a delivery method is chosen for a cart without products to ship.',
      ui_element: 'message',
    }),
  },
  CHECKOUT_HAS_PROBLEMS: {
    status: 422,
    message: defineMessage({
      key: 'errors.CHECKOUT_HAS_PROBLEMS',
      source: 'The checkout cannot be completed yet. Resolve the listed problems first.',
      description:
        'Message of the checkout error code CHECKOUT_HAS_PROBLEMS, shown to shoppers and developers when completion finds blocking problems (details.problems lists their codes).',
      ui_element: 'message',
    }),
  },
  CHECKOUT_PRICE_CHANGED: {
    status: 409,
    message: defineMessage({
      key: 'errors.CHECKOUT_PRICE_CHANGED',
      source: 'The total changed. Please review your order before you place it.',
      description:
        'Message of the checkout error code CHECKOUT_PRICE_CHANGED, shown to shoppers when the total at completion differs from the expected total or a discount was used up meanwhile (details.old, details.new).',
      ui_element: 'message',
    }),
  },
  CHECKOUT_NOT_FULLY_PAID: {
    status: 422,
    message: defineMessage({
      key: 'errors.CHECKOUT_NOT_FULLY_PAID',
      source: 'The payment does not cover the amount due yet.',
      description:
        'Message of the checkout error code CHECKOUT_NOT_FULLY_PAID, shown to shoppers and developers when completion finds less authorized or charged than the amount due (details.amount_due, authorized, charged, pending).',
      ui_element: 'message',
    }),
  },
  PAYMENT_PENDING: {
    status: 409,
    message: defineMessage({
      key: 'errors.PAYMENT_PENDING',
      source: 'Your payment is still being processed. Please wait a moment.',
      description:
        'Message of the checkout error code PAYMENT_PENDING, shown to shoppers when completion waits for a payment the provider has not confirmed yet.',
      ui_element: 'message',
    }),
  },
  CHECKOUT_EXPIRED: {
    status: 410,
    message: defineMessage({
      key: 'errors.CHECKOUT_EXPIRED',
      source: 'This checkout has expired. Please start again.',
      description:
        'Message of the checkout error code CHECKOUT_EXPIRED, shown to shoppers when they try to complete an expired checkout.',
      ui_element: 'message',
    }),
  },
  PO_NUMBER_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.PO_NUMBER_INVALID',
      source: 'This purchase order number cannot be used.',
      description:
        'Message of the checkout error code PO_NUMBER_INVALID: the channel does not ask for a purchase order number, or it is longer than 64 characters.',
      ui_element: 'message',
    }),
  },
  GIFT_MESSAGE_DISABLED: {
    status: 422,
    message: defineMessage({
      key: 'errors.GIFT_MESSAGE_DISABLED',
      source: 'Gift messages are not available in this store.',
      description:
        'Message of the checkout error code GIFT_MESSAGE_DISABLED: a gift message was sent to a channel that does not offer them.',
      ui_element: 'message',
    }),
  },
  TOO_LONG: {
    status: 422,
    message: defineMessage({
      key: 'errors.CHECKOUT_TOO_LONG',
      source: 'This text is too long.',
      description:
        'Message of the checkout error code TOO_LONG: a gift message longer than the channel allows (details: max_length).',
      ui_element: 'message',
    }),
  },
  ALREADY_COMPLETED: {
    status: 409,
    message: defineMessage({
      key: 'errors.CHECKOUT_ALREADY_COMPLETED',
      source: 'This order has already been placed.',
      description:
        'Message of the checkout error code ALREADY_COMPLETED, shown to shoppers who open a cart recovery link of a checkout that has already become an order.',
      ui_element: 'message',
    }),
  },
  MAX_GIFT_CARDS_REACHED: {
    status: 422,
    message: defineMessage({
      key: 'errors.MAX_GIFT_CARDS_REACHED',
      source: 'No more gift cards can be added to this checkout.',
      description:
        'Message of the checkout error code MAX_GIFT_CARDS_REACHED, shown to shoppers when the checkout already has the most gift cards the channel allows.',
      ui_element: 'message',
    }),
  },
  GIFT_NOT_SELECTABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.GIFT_NOT_SELECTABLE',
      source: "This gift can't be chosen for your cart.",
      description:
        'Message of the checkout error code GIFT_NOT_SELECTABLE (the promotion rule gives no gift in this cart or the variant is not one of its gifts), shown to shoppers.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type CheckoutErrorCode = keyof typeof CHECKOUT_ERRORS;

/** A domain error of F15 §9.2: its own status and message key. */
export function checkoutError(
  code: CheckoutErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = CHECKOUT_ERRORS[code];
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
