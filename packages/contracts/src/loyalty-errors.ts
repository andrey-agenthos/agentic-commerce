import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F20 §9.1 loyalty error codes as F26 messages (`errors.<CODE>`), plus the HTTP status. The codes
// of earning, redemption, tiers and referrals arrive with their slices.

export const LOYALTY_ERRORS = {
  LOYALTY_PROGRAM_EXISTS: {
    status: 409,
    message: defineMessage({
      key: 'errors.LOYALTY_PROGRAM_EXISTS',
      source: 'The environment already has a loyalty program.',
      description:
        'Message of the loyalty error code LOYALTY_PROGRAM_EXISTS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_PROGRAM_INACTIVE: {
    status: 409,
    message: defineMessage({
      key: 'errors.LOYALTY_PROGRAM_INACTIVE',
      source: 'The loyalty program is not active.',
      description:
        'Message of the loyalty error code LOYALTY_PROGRAM_INACTIVE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_NOT_MEMBER: {
    status: 404,
    message: defineMessage({
      key: 'errors.LOYALTY_NOT_MEMBER',
      source: 'The customer is not a member of the loyalty program.',
      description:
        'Message of the loyalty error code LOYALTY_NOT_MEMBER, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_MEMBER_SUSPENDED: {
    status: 409,
    message: defineMessage({
      key: 'errors.LOYALTY_MEMBER_SUSPENDED',
      source: 'The loyalty member is suspended or opted out.',
      description:
        'Message of the loyalty error code LOYALTY_MEMBER_SUSPENDED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_CHANNEL_DISABLED: {
    status: 422,
    message: defineMessage({
      key: 'errors.LOYALTY_CHANNEL_DISABLED',
      source: 'The channel does not take part in the loyalty program.',
      description:
        'Message of the loyalty error code LOYALTY_CHANNEL_DISABLED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_INSUFFICIENT_POINTS: {
    status: 422,
    message: defineMessage({
      key: 'errors.LOYALTY_INSUFFICIENT_POINTS',
      source: 'The member does not have enough points.',
      description:
        'Message of the loyalty error code LOYALTY_INSUFFICIENT_POINTS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_RULE_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.LOYALTY_RULE_INVALID',
      source: 'The earn rule settings do not fit together.',
      description:
        'Message of the loyalty error code LOYALTY_RULE_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_TIER_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.LOYALTY_TIER_INVALID',
      source: 'The tier does not fit the tier ladder.',
      description:
        'Message of the loyalty error code LOYALTY_TIER_INVALID (threshold order, rank conflict, missing base tier), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_REWARD_UNAVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.LOYALTY_REWARD_UNAVAILABLE',
      source: 'The reward cannot be redeemed now.',
      description:
        'Message of the loyalty error code LOYALTY_REWARD_UNAVAILABLE (inactive, outside its window, out of stock, wrong channel or tier), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_REDEMPTION_LIMIT: {
    status: 409,
    message: defineMessage({
      key: 'errors.LOYALTY_REDEMPTION_LIMIT',
      source: 'The redemption is over its limit.',
      description:
        'Message of the loyalty error code LOYALTY_REDEMPTION_LIMIT (per-member limit, minimum, step or maximum share of the order), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_REWARD_ISSUE_FAILED: {
    status: 502,
    message: defineMessage({
      key: 'errors.LOYALTY_REWARD_ISSUE_FAILED',
      source: 'The reward could not be issued; the points were not spent.',
      description:
        'Message of the loyalty error code LOYALTY_REWARD_ISSUE_FAILED (the gift card, store credit or code could not be issued), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LOYALTY_REDEMPTION_STATE: {
    status: 409,
    message: defineMessage({
      key: 'errors.LOYALTY_REDEMPTION_STATE',
      source: 'The redemption cannot change in its current state.',
      description:
        'Message of the loyalty error code LOYALTY_REDEMPTION_STATE (cancel or fulfil not allowed in the state, or the code was used), shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERRAL_PROGRAM_INACTIVE: {
    status: 409,
    message: defineMessage({
      key: 'errors.REFERRAL_PROGRAM_INACTIVE',
      source: 'The referral program is not active.',
      description:
        'Message of the referral error code REFERRAL_PROGRAM_INACTIVE (no active referral program), shown to developers and in the shop or dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERRAL_CODE_INVALID: {
    status: 404,
    message: defineMessage({
      key: 'errors.REFERRAL_CODE_INVALID',
      source: 'The referral code is not valid.',
      description:
        'Message of the referral error code REFERRAL_CODE_INVALID (unknown or disabled code), shown to developers and in the shop or dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERRAL_SELF_REFERRAL: {
    status: 422,
    message: defineMessage({
      key: 'errors.REFERRAL_SELF_REFERRAL',
      source: 'You cannot use your own referral code.',
      description:
        'Message of the referral error code REFERRAL_SELF_REFERRAL (the referrer and the friend are the same person or e-mail), shown to developers and in the shop or dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERRAL_NOT_ELIGIBLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.REFERRAL_NOT_ELIGIBLE',
      source: 'Referral codes are for new customers only.',
      description:
        'Message of the referral error code REFERRAL_NOT_ELIGIBLE (the friend already ordered), shown to developers and in the shop or dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERRAL_ALREADY_REFERRED: {
    status: 409,
    message: defineMessage({
      key: 'errors.REFERRAL_ALREADY_REFERRED',
      source: 'This customer was already referred.',
      description:
        'Message of the referral error code REFERRAL_ALREADY_REFERRED (the friend already has a live referral), shown to developers and in the shop or dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERRAL_INVITE_LIMIT: {
    status: 429,
    message: defineMessage({
      key: 'errors.REFERRAL_INVITE_LIMIT',
      source: 'Too many invitations. Try again later.',
      description:
        'Message of the referral error code REFERRAL_INVITE_LIMIT (10 invitations a day or 50 in 30 days), shown to developers and in the shop when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERRAL_CODE_TAKEN: {
    status: 409,
    message: defineMessage({
      key: 'errors.REFERRAL_CODE_TAKEN',
      source: 'The referral code is taken or reserved.',
      description:
        'Message of the referral error code REFERRAL_CODE_TAKEN (a vanity code that exists or is reserved), shown to developers and in the shop or dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type LoyaltyErrorCode = keyof typeof LOYALTY_ERRORS;

/** A domain error of F20: its own status and message key. */
export function loyaltyError(
  code: LoyaltyErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = LOYALTY_ERRORS[code];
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
