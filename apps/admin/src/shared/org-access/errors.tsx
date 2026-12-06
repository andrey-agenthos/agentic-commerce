import { ApiRequestError } from '@commerce/api-client';
import { useT, type MessageDescriptor, type MessageParams } from '../i18n';
import { orgErrorMessages } from './messages';

type Described = { message: MessageDescriptor; params?: MessageParams };

const BY_CODE: Record<string, MessageDescriptor> = {
  LAST_OWNER: orgErrorMessages.lastOwner,
  SELF_DEMOTION: orgErrorMessages.selfDemotion,
  PRIVILEGE_ESCALATION: orgErrorMessages.privilegeEscalation,
  STEP_UP_REQUIRED: orgErrorMessages.stepUp,
  PERMISSION_DENIED: orgErrorMessages.permissionDenied,
  CONFLICT: orgErrorMessages.conflict,
  FEATURE_NOT_IN_PLAN: orgErrorMessages.notInPlan,
  PLAN_LIMIT_EXCEEDED: orgErrorMessages.planLimit,
  LIMIT_REACHED: orgErrorMessages.planLimit,
  RATE_LIMITED: orgErrorMessages.rateLimited,
  NOT_FOUND: orgErrorMessages.notFound,
  STATE_TRANSITION: orgErrorMessages.stateTransition,
  ALREADY_MEMBER: orgErrorMessages.alreadyMember,
  UNIQUE: orgErrorMessages.alreadyInvited,
  EMAIL_DOMAIN_NOT_ALLOWED: orgErrorMessages.domainNotAllowed,
  INVALID_FORMAT: orgErrorMessages.invalidEmail,
  INVITATION_EXPIRED: orgErrorMessages.invitationExpired,
  INVITATION_NOT_PENDING: orgErrorMessages.invitationNotPending,
  INVITATION_EMAIL_MISMATCH: orgErrorMessages.invitationMismatch,
  SSO_REQUIRED: orgErrorMessages.ssoRequired,
  TOKEN_INVALID: orgErrorMessages.tokenInvalid,
  TOKEN_EXPIRED: orgErrorMessages.tokenExpired,
  ORG_NOT_ACCEPTING: orgErrorMessages.orgNotAccepting,
  DEPENDENCY: orgErrorMessages.dependency,
};

const BY_REASON: Record<string, MessageDescriptor> = {
  owner_required: orgErrorMessages.ownerRequired,
  mfa_required_elsewhere: orgErrorMessages.mfaElsewhere,
  transfer_pending: orgErrorMessages.transferPending,
  system_role: orgErrorMessages.systemRole,
  email_not_verified: orgErrorMessages.targetNotEligible,
  mfa_not_enrolled: orgErrorMessages.targetNotEligible,
  owners_limit: orgErrorMessages.ownersLimit,
  level_mismatch: orgErrorMessages.levelMismatch,
  not_assignable: orgErrorMessages.notAssignable,
};

/** The message of an error code listed per item, such as the `skipped` emails of an invitation batch. */
export function codeMessage(code: string): MessageDescriptor {
  return BY_CODE[code] ?? orgErrorMessages.generic;
}

/** The code of an API failure, when it is one. */
export function errorCode(error: unknown): string | null {
  return error instanceof ApiRequestError ? error.code : null;
}

/** The message that explains a failed organization operation, or null for an unknown failure. */
export function describeOrgError(error: unknown): Described {
  if (!(error instanceof ApiRequestError)) return { message: orgErrorMessages.generic };
  const item = error.body?.errors[0];
  const details = item?.details;
  const reason = typeof details?.['reason'] === 'string' ? details['reason'] : null;
  if (item?.code === 'PRIVILEGE_ESCALATION') {
    const missing = details?.['missing_codes'];
    if (Array.isArray(missing) && missing.length > 0) {
      return {
        message: orgErrorMessages.privilegeEscalationCodes,
        params: { codes: missing.map(String).join(', ') },
      };
    }
  }
  if (reason !== null && BY_REASON[reason]) return { message: BY_REASON[reason] };
  const byCode = item?.code === undefined ? undefined : BY_CODE[item.code];
  return { message: byCode ?? orgErrorMessages.generic };
}

/** A failed organization operation as readable text, in an alert. */
export function OrgError({ error }: { error: unknown }) {
  const t = useT();
  const { message, params } = describeOrgError(error);
  return (
    <p role="alert" className="text-bad-fg text-sm">
      {t(message, params)}
    </p>
  );
}
