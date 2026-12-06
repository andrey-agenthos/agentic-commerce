import { defineMessage } from '../i18n';

// Error codes of the F02 organization operations (F02 §9.12), shown next to the action that failed.
export const orgErrorMessages = {
  generic: defineMessage({ key: 'org.errors.generic', source: 'Something went wrong. Try again.' }),
  lastOwner: defineMessage({
    key: 'org.errors.last_owner',
    source: 'The organization needs at least one active Owner.',
  }),
  selfDemotion: defineMessage({
    key: 'org.errors.self_demotion',
    source: "You can't reduce, suspend or remove your own access.",
  }),
  privilegeEscalation: defineMessage({
    key: 'org.errors.privilege_escalation',
    source: "You can't grant permissions you don't have.",
  }),
  privilegeEscalationCodes: defineMessage({
    key: 'org.errors.privilege_escalation_codes',
    source: "You can't grant permissions you don't have: {codes}.",
  }),
  stepUp: defineMessage({
    key: 'org.errors.step_up_required',
    source: 'This action needs a recent sign-in. Sign in again, then repeat it.',
  }),
  permissionDenied: defineMessage({
    key: 'org.errors.permission_denied',
    source: "You don't have permission to do this.",
  }),
  conflict: defineMessage({
    key: 'org.errors.conflict',
    source: 'Someone else changed this in the meantime. Reload and try again.',
  }),
  notInPlan: defineMessage({
    key: 'org.errors.feature_not_in_plan',
    source: "This isn't included in your plan.",
  }),
  planLimit: defineMessage({
    key: 'org.errors.plan_limit',
    source: 'Your plan limit has been reached.',
  }),
  rateLimited: defineMessage({
    key: 'org.errors.rate_limited',
    source: 'Too many attempts. Try again later.',
  }),
  notFound: defineMessage({
    key: 'org.errors.not_found',
    source: "This doesn't exist any more.",
  }),
  stateTransition: defineMessage({
    key: 'org.errors.state_transition',
    source: "This can't be done in its current state.",
  }),
  alreadyMember: defineMessage({
    key: 'org.errors.already_member',
    source: 'Already a member.',
  }),
  alreadyInvited: defineMessage({
    key: 'org.errors.already_invited',
    source: 'Already invited.',
  }),
  domainNotAllowed: defineMessage({
    key: 'org.errors.domain_not_allowed',
    source: 'Not an allowed email domain.',
  }),
  invalidEmail: defineMessage({
    key: 'org.errors.invalid_email',
    source: 'Not a valid email address.',
  }),
  invitationExpired: defineMessage({
    key: 'org.errors.invitation_expired',
    source: 'This invitation has expired. Ask the person who invited you to send a new one.',
  }),
  invitationNotPending: defineMessage({
    key: 'org.errors.invitation_not_pending',
    source: 'This invitation was already used or withdrawn.',
  }),
  invitationMismatch: defineMessage({
    key: 'org.errors.invitation_mismatch',
    source:
      'This invitation was sent to a different email address than the one you are signed in with.',
  }),
  ssoRequired: defineMessage({
    key: 'org.errors.sso_required',
    source: 'This organization requires single sign-on. Sign in with your identity provider.',
  }),
  tokenInvalid: defineMessage({
    key: 'org.errors.token_invalid',
    source: 'This link is not valid.',
  }),
  tokenExpired: defineMessage({
    key: 'org.errors.token_expired',
    source: 'This link has expired.',
  }),
  orgNotAccepting: defineMessage({
    key: 'org.errors.org_not_accepting',
    source: 'This organization is not accepting new members right now.',
  }),
  dependency: defineMessage({
    key: 'org.errors.dependency',
    source: 'Other items still depend on this.',
  }),
  ownerRequired: defineMessage({
    key: 'org.errors.owner_required',
    source: 'Only an Owner can do this.',
  }),
  mfaElsewhere: defineMessage({
    key: 'org.errors.mfa_elsewhere',
    source: "Another organization of this person enforces MFA, so it can't be reset here.",
  }),
  transferPending: defineMessage({
    key: 'org.errors.transfer_pending',
    source: 'An ownership transfer is already pending.',
  }),
  targetNotEligible: defineMessage({
    key: 'org.errors.target_not_eligible',
    source:
      "This member can't become Owner: their email must be verified and MFA enrolled when MFA is required.",
  }),
  ownersLimit: defineMessage({
    key: 'org.errors.owners_limit',
    source: 'The organization already has the maximum number of Owners.',
  }),
  systemRole: defineMessage({
    key: 'org.errors.system_role',
    source: "System roles can't be changed. Duplicate it to customize.",
  }),
  nameTaken: defineMessage({
    key: 'org.errors.name_taken',
    source: 'This name is already in use.',
  }),
  levelMismatch: defineMessage({
    key: 'org.errors.level_mismatch',
    source: 'Choose a role of the same level.',
  }),
  notAssignable: defineMessage({
    key: 'org.errors.not_assignable',
    source: "This role can't be assigned here.",
  }),
} as const;
