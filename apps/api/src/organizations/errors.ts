import { ApiError } from '@commerce/contracts';

/**
 * Domain error codes of F02 (§9.12). The English text is the source of the F26 message
 * `errors.<CODE>`. Later F02 slices add their codes here.
 */
export const ORGANIZATION_ERRORS = {
  ORG_LIMIT_REACHED: {
    status: 409,
    message: 'You already own the maximum number of organizations.',
  },
  ORG_READ_ONLY: { status: 403, message: 'The organization is read-only.' },
  ORG_SUSPENDED: { status: 403, message: 'The organization is suspended.' },
  ORG_PENDING_DELETION: { status: 403, message: 'The organization is scheduled for deletion.' },
  SLUG_CHANGE_TOO_SOON: {
    status: 409,
    message: 'The organization URL was changed less than 30 days ago.',
  },
  REGION_NOT_AVAILABLE: { status: 422, message: 'The region is not available.' },
  LAST_OWNER: { status: 409, message: 'The organization needs at least one active Owner.' },
  SELF_DEMOTION: { status: 409, message: 'You cannot reduce or remove your own access.' },
  PRIVILEGE_ESCALATION: {
    status: 403,
    message: 'You cannot grant permissions that you do not hold yourself.',
  },
  FEATURE_NOT_IN_PLAN: { status: 402, message: 'The plan does not include this feature.' },
  // Members and invitations (F02 §9.12, F02.5–F02.9).
  ORG_NOT_ACCEPTING: {
    status: 409,
    message: 'The organization cannot accept invitations right now.',
  },
  ALREADY_MEMBER: { status: 409, message: 'This person is already a member.' },
  EMAIL_DOMAIN_NOT_ALLOWED: {
    status: 422,
    message: 'The email domain is not allowed by the organization.',
  },
  INVITATION_EXPIRED: { status: 410, message: 'The invitation has expired.' },
  INVITATION_NOT_PENDING: { status: 409, message: 'The invitation is no longer pending.' },
  INVITATION_EMAIL_MISMATCH: {
    status: 403,
    message: 'The invitation was sent to a different email address.',
  },
  SSO_REQUIRED: {
    status: 403,
    message: 'The organization requires single sign-on for this email.',
  },
  LIMIT_REACHED: { status: 409, message: 'A platform limit was reached.' },
  TOKEN_INVALID: { status: 400, message: 'The link is not valid.' },
  TOKEN_EXPIRED: { status: 410, message: 'The link has expired.' },
} as const;

export type OrganizationErrorCode = keyof typeof ORGANIZATION_ERRORS;

export function organizationError(
  code: OrganizationErrorCode,
  extra: { field?: string; details?: Record<string, unknown> } = {},
): ApiError {
  const { status, message } = ORGANIZATION_ERRORS[code];
  return new ApiError({ code, message, ...extra }, { status });
}
