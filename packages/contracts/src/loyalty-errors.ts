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
