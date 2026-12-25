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
  EMAIL_ALREADY_REGISTERED: {
    status: 409,
    message: defineMessage({
      key: 'errors.EMAIL_ALREADY_REGISTERED',
      source: 'An account with this email already exists. Sign in or reset the password.',
      description:
        'Message of the customers error code EMAIL_ALREADY_REGISTERED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PASSWORD_TOO_SHORT: {
    status: 422,
    message: defineMessage({
      key: 'errors.PASSWORD_TOO_SHORT',
      source: 'The password is too short.',
      description:
        'Message of the customers error code PASSWORD_TOO_SHORT, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PASSWORD_TOO_LONG: {
    status: 422,
    message: defineMessage({
      key: 'errors.PASSWORD_TOO_LONG',
      source: 'The password is too long. Use at most 128 characters.',
      description:
        'Message of the customers error code PASSWORD_TOO_LONG, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PASSWORD_SIMILAR_TO_EMAIL: {
    status: 422,
    message: defineMessage({
      key: 'errors.PASSWORD_SIMILAR_TO_EMAIL',
      source: 'The password must not contain the email address.',
      description:
        'Message of the customers error code PASSWORD_SIMILAR_TO_EMAIL, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PASSWORD_BREACHED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PASSWORD_BREACHED',
      source: 'This password appears in a known data breach. Choose another one.',
      description:
        'Message of the customers error code PASSWORD_BREACHED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_CREDENTIALS: {
    status: 401,
    message: defineMessage({
      key: 'errors.INVALID_CREDENTIALS',
      source: 'The email or password is not correct.',
      description:
        'Message of the customers error code INVALID_CREDENTIALS, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ACCOUNT_DISABLED: {
    status: 403,
    message: defineMessage({
      key: 'errors.ACCOUNT_DISABLED',
      source: 'This account is disabled.',
      description:
        'Message of the customers error code ACCOUNT_DISABLED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  EMAIL_NOT_CONFIRMED: {
    status: 403,
    message: defineMessage({
      key: 'errors.EMAIL_NOT_CONFIRMED',
      source: 'Confirm your email address before signing in.',
      description:
        'Message of the customers error code EMAIL_NOT_CONFIRMED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PASSWORD_CHANGE_REQUIRED: {
    status: 403,
    message: defineMessage({
      key: 'errors.PASSWORD_CHANGE_REQUIRED',
      source: 'Set a new password to continue.',
      description:
        'Message of the customers error code PASSWORD_CHANGE_REQUIRED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  METHOD_DISABLED: {
    status: 403,
    message: defineMessage({
      key: 'errors.METHOD_DISABLED',
      source: 'This sign-in method is not enabled for the store.',
      description:
        'Message of the customers error code METHOD_DISABLED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_TOKEN: {
    status: 400,
    message: defineMessage({
      key: 'errors.INVALID_TOKEN',
      source: 'The link or code is not valid.',
      description:
        'Message of the customers error code INVALID_TOKEN, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOKEN_EXPIRED: {
    status: 410,
    message: defineMessage({
      key: 'errors.TOKEN_EXPIRED',
      source: 'The link or code has expired.',
      description:
        'Message of the customers error code TOKEN_EXPIRED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CUSTOMER_TOKEN_INVALID: {
    status: 401,
    message: defineMessage({
      key: 'errors.CUSTOMER_TOKEN_INVALID',
      source: 'The session has ended. Sign in again.',
      description:
        'Message of the customers error code CUSTOMER_TOKEN_INVALID, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_REDIRECT_URL: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_REDIRECT_URL',
      source: 'The redirect URL is not on the list of allowed URLs.',
      description:
        'Message of the customers error code INVALID_REDIRECT_URL, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REAUTH_REQUIRED: {
    status: 403,
    message: defineMessage({
      key: 'errors.REAUTH_REQUIRED',
      source: 'Confirm your password again to continue.',
      description:
        'Message of the customers error code REAUTH_REQUIRED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ALREADY_CONFIRMED: {
    status: 409,
    message: defineMessage({
      key: 'errors.ALREADY_CONFIRMED',
      source: 'The email address is already confirmed.',
      description:
        'Message of the customers error code ALREADY_CONFIRMED, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NO_PASSWORD_LOGIN: {
    status: 422,
    message: defineMessage({
      key: 'errors.NO_PASSWORD_LOGIN',
      source: 'This customer has no account to reset a password for.',
      description:
        'Message of the customers error code NO_PASSWORD_LOGIN, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  IMPERSONATION_FORBIDDEN: {
    status: 403,
    message: defineMessage({
      key: 'errors.IMPERSONATION_FORBIDDEN',
      source: 'This action is not allowed while staff is viewing the account.',
      description:
        'Message of the customers error code IMPERSONATION_FORBIDDEN, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GROUP_IS_RULE_BASED: {
    status: 422,
    message: defineMessage({
      key: 'errors.GROUP_IS_RULE_BASED',
      source:
        'Members of a rule-based group come from its rules and cannot be added or removed by hand.',
      description:
        'Message of the customers error code GROUP_IS_RULE_BASED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOT_RULE_BASED: {
    status: 422,
    message: defineMessage({
      key: 'errors.NOT_RULE_BASED',
      source: 'Only a rule-based group can be recomputed.',
      description:
        'Message of the customers error code NOT_RULE_BASED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  WISHLIST_LIMIT: {
    status: 422,
    message: defineMessage({
      key: 'errors.WISHLIST_LIMIT',
      source: 'The customer already has the most wishlists the store allows.',
      description:
        'Message of the customers error code WISHLIST_LIMIT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ITEM_LIMIT: {
    status: 422,
    message: defineMessage({
      key: 'errors.ITEM_LIMIT',
      source: 'The wishlist already has the most items it can hold.',
      description:
        'Message of the customers error code ITEM_LIMIT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRODUCT_NOT_AVAILABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRODUCT_NOT_AVAILABLE',
      source: 'The product is not available in this channel.',
      description:
        'Message of the customers error code PRODUCT_NOT_AVAILABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_VARIANT: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_VARIANT',
      source: 'The variant does not belong to the product.',
      description:
        'Message of the customers error code INVALID_VARIANT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  // F14.12 reviews (§9.8)
  FEATURE_DISABLED: {
    status: 403,
    message: defineMessage({
      key: 'errors.FEATURE_DISABLED',
      source: 'This feature is turned off for this store.',
      description:
        'Message of the customers error code FEATURE_DISABLED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ALREADY_REVIEWED: {
    status: 409,
    message: defineMessage({
      key: 'errors.ALREADY_REVIEWED',
      source: 'You have already reviewed this product.',
      description:
        'Message of the customers error code ALREADY_REVIEWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOT_VERIFIED_PURCHASER: {
    status: 403,
    message: defineMessage({
      key: 'errors.NOT_VERIFIED_PURCHASER',
      source: 'Only customers who bought this product can review it.',
      description:
        'Message of the customers error code NOT_VERIFIED_PURCHASER, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  GUEST_REVIEWS_DISABLED: {
    status: 403,
    message: defineMessage({
      key: 'errors.GUEST_REVIEWS_DISABLED',
      source: 'Sign in to write a review.',
      description:
        'Message of the customers error code GUEST_REVIEWS_DISABLED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BODY_TOO_SHORT: {
    status: 422,
    message: defineMessage({
      key: 'errors.BODY_TOO_SHORT',
      source: 'The review text is too short.',
      description:
        'Message of the customers error code BODY_TOO_SHORT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  EDIT_WINDOW_CLOSED: {
    status: 409,
    message: defineMessage({
      key: 'errors.EDIT_WINDOW_CLOSED',
      source: 'This review can no longer be edited.',
      description:
        'Message of the customers error code EDIT_WINDOW_CLOSED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  EDIT_DISABLED: {
    status: 403,
    message: defineMessage({
      key: 'errors.EDIT_DISABLED',
      source: 'Reviews cannot be edited in this store.',
      description:
        'Message of the customers error code EDIT_DISABLED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CANNOT_VOTE_OWN_REVIEW: {
    status: 422,
    message: defineMessage({
      key: 'errors.CANNOT_VOTE_OWN_REVIEW',
      source: 'You cannot vote on your own review.',
      description:
        'Message of the customers error code CANNOT_VOTE_OWN_REVIEW, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ALREADY_REPORTED: {
    status: 409,
    message: defineMessage({
      key: 'errors.ALREADY_REPORTED',
      source: 'You have already reported this review.',
      description:
        'Message of the customers error code ALREADY_REPORTED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_ORDER_LINE: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_ORDER_LINE',
      source: 'The order line is not one of your purchases of this product.',
      description:
        'Message of the customers error code INVALID_ORDER_LINE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ACTIVE_ORDERS: {
    status: 409,
    message: defineMessage({
      key: 'errors.ACTIVE_ORDERS',
      source: 'This person still has open orders. Finish or cancel them first.',
      description:
        'Message of the customers error code ACTIVE_ORDERS, shown to shoppers, developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  EXPIRED: {
    status: 410,
    message: defineMessage({
      key: 'errors.EXPIRED',
      source: 'The download period is over. Ask for a new export.',
      description:
        'Message of the customers error code EXPIRED, shown to shoppers, developers and in the dashboard when a request fails.',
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
