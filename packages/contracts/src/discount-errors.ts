import { defineMessage } from '@commerce/messages';
import { ApiError } from './errors.js';

// F13 §8.8.2, §8.9, §8.11 (gift cards) and §8.15 (store credit) domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status
// of each code. Codes a shopper sees on a checkout come back in `voucher_code_states` with the same
// key; these are the ones an operation rejects with.

export const DISCOUNT_ERRORS = {
  CODE_SPACE_TOO_SMALL: {
    status: 422,
    message: defineMessage({
      key: 'errors.CODE_SPACE_TOO_SMALL',
      source:
        'The pattern has too few random characters for this many codes. Add random characters or request fewer codes.',
      description:
        'Message of the discount error code CODE_SPACE_TOO_SMALL, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOO_MANY_COLLISIONS: {
    status: 409,
    message: defineMessage({
      key: 'errors.TOO_MANY_COLLISIONS',
      source:
        'Too many generated codes already existed. Use a longer pattern or a different prefix.',
      description:
        'Message of the discount error code TOO_MANY_COLLISIONS, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_PERSONAL_CODE_LIMIT: {
    status: 409,
    message: defineMessage({
      key: 'errors.VOUCHER_PERSONAL_CODE_LIMIT',
      source: 'This customer already has the maximum number of personal codes for this voucher.',
      description:
        'Message of the discount error code VOUCHER_PERSONAL_CODE_LIMIT, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_NOT_FOUND: {
    status: 404,
    message: defineMessage({
      key: 'errors.VOUCHER_NOT_FOUND',
      source: 'This code is not valid.',
      description:
        'Message of the discount error code VOUCHER_NOT_FOUND, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_INACTIVE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_INACTIVE',
      source: 'This code is currently not active.',
      description:
        'Message of the discount error code VOUCHER_INACTIVE, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_NOT_STARTED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_NOT_STARTED',
      source: 'This code is not valid yet.',
      description:
        'Message of the discount error code VOUCHER_NOT_STARTED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_EXPIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_EXPIRED',
      source: 'This code has expired.',
      description:
        'Message of the discount error code VOUCHER_EXPIRED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_NOT_AVAILABLE_IN_CHANNEL: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_NOT_AVAILABLE_IN_CHANNEL',
      source: "This code can't be used in this store.",
      description:
        'Message of the discount error code VOUCHER_NOT_AVAILABLE_IN_CHANNEL, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_ALREADY_APPLIED: {
    status: 409,
    message: defineMessage({
      key: 'errors.VOUCHER_ALREADY_APPLIED',
      source: 'This code is already applied.',
      description:
        'Message of the discount error code VOUCHER_ALREADY_APPLIED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_MAX_CODES_REACHED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_MAX_CODES_REACHED',
      source: 'No more codes can be used on this order.',
      description:
        'Message of the discount error code VOUCHER_MAX_CODES_REACHED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_USAGE_LIMIT_REACHED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_USAGE_LIMIT_REACHED',
      source: 'This code has reached its usage limit.',
      description:
        'Message of the discount error code VOUCHER_USAGE_LIMIT_REACHED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_CODE_ALREADY_USED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_CODE_ALREADY_USED',
      source: 'This code has already been used.',
      description:
        'Message of the discount error code VOUCHER_CODE_ALREADY_USED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_CUSTOMER_LIMIT_REACHED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_CUSTOMER_LIMIT_REACHED',
      source: "You've already used this code.",
      description:
        'Message of the discount error code VOUCHER_CUSTOMER_LIMIT_REACHED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_NEW_CUSTOMERS_ONLY: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_NEW_CUSTOMERS_ONLY',
      source: 'This code is for first orders only.',
      description:
        'Message of the discount error code VOUCHER_NEW_CUSTOMERS_ONLY, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_STAFF_ONLY: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_STAFF_ONLY',
      source: 'Staff-only voucher.',
      description:
        'Message of the discount error code VOUCHER_STAFF_ONLY, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_REQUIRES_LOGIN: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_REQUIRES_LOGIN',
      source: 'Sign in to use this code.',
      description:
        'Message of the discount error code VOUCHER_REQUIRES_LOGIN, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_REQUIRES_EMAIL: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_REQUIRES_EMAIL',
      source: 'Enter your email to use this code.',
      description:
        'Message of the discount error code VOUCHER_REQUIRES_EMAIL, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER',
      source: 'This code is not valid for your account.',
      description:
        'Message of the discount error code VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_CUSTOMER_NOT_ELIGIBLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_CUSTOMER_NOT_ELIGIBLE',
      source: "Your account isn't eligible for this code.",
      description:
        'Message of the discount error code VOUCHER_CUSTOMER_NOT_ELIGIBLE, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_BUDGET_EXHAUSTED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_BUDGET_EXHAUSTED',
      source: 'This offer is no longer available.',
      description:
        'Message of the discount error code VOUCHER_BUDGET_EXHAUSTED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_NOT_COMBINABLE_WITH_CODE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_NOT_COMBINABLE_WITH_CODE',
      source: "This code can't be combined with another code on this order.",
      description:
        'Message of the discount error code VOUCHER_NOT_COMBINABLE_WITH_CODE, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_RATE_LIMITED: {
    status: 429,
    message: defineMessage({
      key: 'errors.VOUCHER_RATE_LIMITED',
      source: 'Too many attempts. Try again later.',
      description:
        'Message of the discount error code VOUCHER_RATE_LIMITED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_CURRENCY_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.VOUCHER_CURRENCY_MISMATCH',
      source: "This code can't be used with this currency.",
      description:
        'Message of the discount error code VOUCHER_CURRENCY_MISMATCH, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VOUCHER_NO_LONGER_AVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.VOUCHER_NO_LONGER_AVAILABLE',
      source: 'An offer in your cart is no longer available; prices were updated.',
      description:
        'Message of the discount error code VOUCHER_NO_LONGER_AVAILABLE, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  DISCOUNT_NO_LONGER_AVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.DISCOUNT_NO_LONGER_AVAILABLE',
      source: 'A discount on this order is no longer available. The order was priced again.',
      description:
        'Message of the discount error code DISCOUNT_NO_LONGER_AVAILABLE, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GIFT_CARD_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.GIFT_CARD_INVALID',
      source: 'This gift card code is not valid.',
      description:
        'Message of the gift card error code GIFT_CARD_INVALID, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GIFT_CARD_RATE_LIMITED: {
    status: 429,
    message: defineMessage({
      key: 'errors.GIFT_CARD_RATE_LIMITED',
      source: 'Too many attempts. Try again later.',
      description:
        'Message of the gift card error code GIFT_CARD_RATE_LIMITED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GIFT_CARD_NOT_USABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.GIFT_CARD_NOT_USABLE',
      source: "This gift card can't be used for this order.",
      description:
        'Message of the gift card error code GIFT_CARD_NOT_USABLE, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GIFT_CARD_INSUFFICIENT_BALANCE: {
    status: 409,
    message: defineMessage({
      key: 'errors.GIFT_CARD_INSUFFICIENT_BALANCE',
      source: 'The gift card balance is too low for this amount.',
      description:
        'Message of the gift card error code GIFT_CARD_INSUFFICIENT_BALANCE, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GIFT_CARD_EXPIRY_TOO_SHORT: {
    status: 422,
    message: defineMessage({
      key: 'errors.GIFT_CARD_EXPIRY_TOO_SHORT',
      source: 'The expiry date is earlier than the minimum term for purchased gift cards.',
      description:
        'Message of the gift card error code GIFT_CARD_EXPIRY_TOO_SHORT, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GIFT_CARD_CANNOT_PAY_FOR_GIFT_CARD: {
    status: 422,
    message: defineMessage({
      key: 'errors.GIFT_CARD_CANNOT_PAY_FOR_GIFT_CARD',
      source: "Gift cards can't be used to buy gift cards.",
      description:
        'Message of the gift card error code GIFT_CARD_CANNOT_PAY_FOR_GIFT_CARD, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  STORE_CREDIT_INSUFFICIENT: {
    status: 409,
    message: defineMessage({
      key: 'errors.STORE_CREDIT_INSUFFICIENT',
      source: 'The store credit balance is too low for this amount.',
      description:
        'Message of the store credit error code STORE_CREDIT_INSUFFICIENT, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  STORE_CREDIT_ACCOUNT_FROZEN: {
    status: 409,
    message: defineMessage({
      key: 'errors.STORE_CREDIT_ACCOUNT_FROZEN',
      source: "This store credit can't be used right now.",
      description:
        'Message of the store credit error code STORE_CREDIT_ACCOUNT_FROZEN (the account is frozen for review), shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  STORE_CREDIT_UNAVAILABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.STORE_CREDIT_UNAVAILABLE',
      source: "Store credit isn't available for this order.",
      description:
        'Message of the store credit error code STORE_CREDIT_UNAVAILABLE (store credit is turned off, the account is closed or the shopper is not signed in), shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  STORE_CREDIT_NEGATIVE_BALANCE: {
    status: 422,
    message: defineMessage({
      key: 'errors.STORE_CREDIT_NEGATIVE_BALANCE',
      source: 'The adjustment would make the store credit balance negative.',
      description:
        'Message of the store credit error code STORE_CREDIT_NEGATIVE_BALANCE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  STORE_CREDIT_NONZERO_BALANCE: {
    status: 409,
    message: defineMessage({
      key: 'errors.STORE_CREDIT_NONZERO_BALANCE',
      source: 'Only a store credit account with a zero balance can be closed.',
      description:
        'Message of the store credit error code STORE_CREDIT_NONZERO_BALANCE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const;

export type DiscountErrorCode = keyof typeof DISCOUNT_ERRORS;

export function discountError(
  code: DiscountErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = DISCOUNT_ERRORS[code];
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
