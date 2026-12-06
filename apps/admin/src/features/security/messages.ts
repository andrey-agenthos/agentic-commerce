import { defineMessage } from '../../shared/i18n';

// F02 §12.15 (security policy, danger zone). Namespace `org`.
export const securityMessages = {
  mfaSection: defineMessage({
    key: 'org.security.mfa_section',
    source: 'Multi-factor authentication',
  }),
  mfaRequired: defineMessage({
    key: 'org.security.mfa_required',
    source: 'Require MFA for all members',
  }),
  mfaGrace: defineMessage({
    key: 'org.security.mfa_grace',
    source: 'Grace period (days, 0 to 30)',
  }),
  mfaMethods: defineMessage({ key: 'org.security.mfa_methods', source: 'Allowed methods' }),
  methodTotp: defineMessage({ key: 'org.security.method_totp', source: 'Authenticator app' }),
  methodWebauthn: defineMessage({
    key: 'org.security.method_webauthn',
    source: 'Passkeys and security keys',
  }),
  methodsHint: defineMessage({
    key: 'org.security.methods_hint',
    source: 'Passkeys only is phishing-resistant.',
  }),
  methodsRequired: defineMessage({
    key: 'org.security.methods_required',
    source: 'Choose at least one method.',
  }),
  sessionsSection: defineMessage({ key: 'org.security.sessions_section', source: 'Sessions' }),
  idleTimeout: defineMessage({ key: 'org.security.idle_timeout', source: 'Idle timeout' }),
  absoluteLifetime: defineMessage({
    key: 'org.security.absolute_lifetime',
    source: 'Maximum session lifetime',
  }),
  platformDefault: defineMessage({
    key: 'org.security.platform_default',
    source: 'Platform default',
  }),
  minutes: defineMessage({
    key: 'org.security.minutes',
    source: '{count, plural, one {# minute} other {# minutes}}',
  }),
  hours: defineMessage({
    key: 'org.security.hours',
    source: '{count, plural, one {# hour} other {# hours}}',
  }),
  days: defineMessage({
    key: 'org.security.days',
    source: '{count, plural, one {# day} other {# days}}',
  }),
  ipSection: defineMessage({ key: 'org.security.ip_section', source: 'IP allowlist' }),
  ipHint: defineMessage({
    key: 'org.security.ip_hint',
    source: 'One address or range (CIDR) per line. Empty allows every address.',
  }),
  domainsSection: defineMessage({
    key: 'org.security.domains_section',
    source: 'Allowed email domains',
  }),
  domainsHint: defineMessage({
    key: 'org.security.domains_hint',
    source: 'One domain per line. Empty allows every domain.',
  }),
  supportSection: defineMessage({ key: 'org.security.support_section', source: 'Support access' }),
  supportAccess: defineMessage({
    key: 'org.security.support_access',
    source: 'Allow granting temporary access to platform support',
  }),
  readOnly: defineMessage({
    key: 'org.security.read_only',
    source: 'You can view the policy but not change it.',
  }),
  save: defineMessage({ key: 'org.security.save', source: 'Save policy' }),
  confirmSave: defineMessage({ key: 'org.security.confirm_save', source: 'Confirm and save' }),
  saved: defineMessage({ key: 'org.security.saved', source: 'Security policy saved.' }),
  impactTitle: defineMessage({ key: 'org.security.impact_title', source: 'Impact of this change' }),
  impactNone: defineMessage({
    key: 'org.security.impact_none',
    source: 'No member is affected.',
  }),
  impactNoMfa: defineMessage({
    key: 'org.security.impact_no_mfa',
    source: "{count, plural, one {# member doesn't} other {# members don't}} have MFA yet.",
  }),
  impactOutside: defineMessage({
    key: 'org.security.impact_outside',
    source: '{count, plural, one {# member is} other {# members are}} outside the allowed domains.',
  }),
  impactReasonNoMfa: defineMessage({ key: 'org.security.impact_reason_no_mfa', source: 'No MFA' }),
  impactReasonDomain: defineMessage({
    key: 'org.security.impact_reason_domain',
    source: 'Outside allowed domains',
  }),
  impactMember: defineMessage({ key: 'org.security.impact_member', source: '{email} · {reasons}' }),
  errors: {
    invalidCidr: defineMessage({
      key: 'org.security.err_invalid_cidr',
      source: '"{value}" is not a valid IP range.',
    }),
    actorIp: defineMessage({
      key: 'org.security.err_actor_ip',
      source: 'Your current address {ip} is not in the list. Saving would lock you out.',
    }),
    actorIpNoValue: defineMessage({
      key: 'org.security.err_actor_ip_plain',
      source: 'Your current address is not in the list. Saving would lock you out.',
    }),
    noPasskey: defineMessage({
      key: 'org.security.err_no_passkey',
      source: 'You have no passkey yet. Register one before allowing passkeys only.',
    }),
    invalidDomain: defineMessage({
      key: 'org.security.err_invalid_domain',
      source: '"{value}" is not a valid domain.',
    }),
    actorDomain: defineMessage({
      key: 'org.security.err_actor_domain',
      source: 'Your own email domain is not in the list. Saving would lock you out.',
    }),
    invalid: defineMessage({ key: 'org.security.err_invalid', source: 'This value is not valid.' }),
  },

  // Ownership transfer (danger zone)
  dangerTitle: defineMessage({ key: 'org.security.danger_title', source: 'Danger zone' }),
  transferTitle: defineMessage({
    key: 'org.security.transfer_title',
    source: 'Transfer ownership',
  }),
  transferBody: defineMessage({
    key: 'org.security.transfer_body',
    source:
      'Offer ownership to another member. They have 72 hours to accept through a link sent by email.',
  }),
  transferTarget: defineMessage({ key: 'org.security.transfer_target', source: 'New Owner' }),
  transferTargetPlaceholder: defineMessage({
    key: 'org.security.transfer_target_placeholder',
    source: 'Choose a member',
  }),
  transferDemote: defineMessage({
    key: 'org.security.transfer_demote',
    source: 'After the transfer, make me',
  }),
  transferStay: defineMessage({ key: 'org.security.transfer_stay', source: 'Stay Owner' }),
  transferStart: defineMessage({
    key: 'org.security.transfer_start',
    source: 'Transfer ownership',
  }),
  transferConfirmTitle: defineMessage({
    key: 'org.security.transfer_confirm_title',
    source: 'Offer ownership to {name}?',
  }),
  transferConfirmBody: defineMessage({
    key: 'org.security.transfer_confirm_body',
    source: 'Owners are responsible for billing and can delete the organization.',
  }),
  transferPending: defineMessage({
    key: 'org.security.transfer_pending',
    source: 'Ownership was offered to {name}. The offer expires {date}.',
  }),
  transferCancel: defineMessage({
    key: 'org.security.transfer_cancel',
    source: 'Cancel transfer',
  }),
  transferNoMembers: defineMessage({
    key: 'org.security.transfer_no_members',
    source: 'There is no other active member to offer ownership to.',
  }),
} as const;
