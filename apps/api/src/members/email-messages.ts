import { defineMessage } from '@commerce/messages';

// The text of the F02 staff emails (F02 §8.5, BR-F02-21, 39, 37, 08, 28, 06). The mailer renders
// `emails_staff.<area>.subject` and `.body` in the recipient's language with the params the code
// passes (`EmailMessage.params`). Links appear only in the placeholders named `…_url`.

export const invitationEmail = {
  subject: defineMessage({
    key: 'emails_staff.member_invitation.subject',
    source: '{inviter_name} invited you to join {organization_name}',
    description:
      'Subject of the email that invites someone to an organization. {inviter_name} is the person who invited them, {organization_name} the organization.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [
      { name: 'inviter_name', type: 'string', example: 'Anna' },
      { name: 'organization_name', type: 'string', example: 'Acme' },
    ],
  }),
  body: defineMessage({
    key: 'emails_staff.member_invitation.body',
    source:
      '{inviter_name} invited you to join {organization_name} as {role_summary}. {personal_message} Accept the invitation: {accept_url}. The link works until {expires_on}.',
    description:
      'Body of the invitation email. {role_summary} names the organization role, {personal_message} is the optional note of the inviter (may be empty), {accept_url} is the one-time link and {expires_on} the date it stops working.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'inviter_name', type: 'string', example: 'Anna' },
      { name: 'organization_name', type: 'string', example: 'Acme' },
      { name: 'role_summary', type: 'string', example: 'Admin' },
      { name: 'personal_message', type: 'string', example: 'Welcome aboard!' },
      { name: 'accept_url', type: 'string', example: 'https://dashboard.example.test/invite' },
      { name: 'expires_on', type: 'string', example: '12 Dec 2026' },
    ],
  }),
};

export const invitationAcceptedEmail = {
  subject: defineMessage({
    key: 'emails_staff.invitation_accepted.subject',
    source: '{member_name} joined {organization_name}',
    description:
      'Subject of the email that tells an inviter their invitation was accepted. {member_name} is the new member.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [
      { name: 'member_name', type: 'string', example: 'Jan' },
      { name: 'organization_name', type: 'string', example: 'Acme' },
    ],
  }),
  body: defineMessage({
    key: 'emails_staff.invitation_accepted.body',
    source:
      '{member_name} accepted your invitation to {organization_name}. {dropped_note} Review their access: {members_url}',
    description:
      'Body of the email to the inviter after an invitation was accepted. {dropped_note} lists access that could not be granted (empty when everything was), {members_url} opens the member list.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'member_name', type: 'string', example: 'Jan' },
      { name: 'organization_name', type: 'string', example: 'Acme' },
      { name: 'dropped_note', type: 'string', example: 'Some access could not be granted.' },
      { name: 'members_url', type: 'string', example: 'https://dashboard.example.test/members' },
    ],
  }),
};

export const accessChangedEmail = {
  subject: defineMessage({
    key: 'emails_staff.member_access_changed.subject',
    source: 'Your access to {organization_name} changed',
    description: 'Subject of the email that tells a member their roles in an organization changed.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [{ name: 'organization_name', type: 'string', example: 'Acme' }],
  }),
  body: defineMessage({
    key: 'emails_staff.member_access_changed.body',
    source:
      'An administrator of {organization_name} changed your access. Your organization role is now {org_role}. See your access: {access_url}',
    description:
      'Body of the access-changed email. {org_role} is the name of the member’s organization role after the change.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'organization_name', type: 'string', example: 'Acme' },
      { name: 'org_role', type: 'string', example: 'Admin' },
      { name: 'access_url', type: 'string', example: 'https://dashboard.example.test/account' },
    ],
  }),
};

export const accessExpiringEmail = {
  subject: defineMessage({
    key: 'emails_staff.member_access_expiring.subject',
    source: 'Your temporary access to {organization_name} ends soon',
    description:
      'Subject of the email sent three days before a time-limited role assignment expires.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [{ name: 'organization_name', type: 'string', example: 'Acme' }],
  }),
  body: defineMessage({
    key: 'emails_staff.member_access_expiring.body',
    source:
      'Your access as {role_name} in {organization_name} ends on {expires_on}. Ask an administrator if you need it longer.',
    description: 'Body of the email sent three days before a role assignment expires.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'role_name', type: 'string', example: 'Catalog manager' },
      { name: 'organization_name', type: 'string', example: 'Acme' },
      { name: 'expires_on', type: 'string', example: '12 Dec 2026' },
    ],
  }),
};

export const accessExpiredEmail = {
  subject: defineMessage({
    key: 'emails_staff.member_access_expired.subject',
    source: 'Your temporary access to {organization_name} has ended',
    description: 'Subject of the email sent when a time-limited role assignment expired.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [{ name: 'organization_name', type: 'string', example: 'Acme' }],
  }),
  body: defineMessage({
    key: 'emails_staff.member_access_expired.body',
    source:
      'Your access as {role_name} in {organization_name} has ended. Ask an administrator if you still need it.',
    description: 'Body of the email sent when a role assignment expired.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'role_name', type: 'string', example: 'Catalog manager' },
      { name: 'organization_name', type: 'string', example: 'Acme' },
    ],
  }),
};

export const ownershipRequestedEmail = {
  subject: defineMessage({
    key: 'emails_staff.ownership_transfer_requested.subject',
    source: '{owner_name} wants to make you the owner of {organization_name}',
    description: 'Subject of the email that offers ownership of an organization to a member.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [
      { name: 'owner_name', type: 'string', example: 'Anna' },
      { name: 'organization_name', type: 'string', example: 'Acme' },
    ],
  }),
  body: defineMessage({
    key: 'emails_staff.ownership_transfer_requested.body',
    source:
      'Owners are responsible for billing and can delete the organization. Accept ownership of {organization_name}: {accept_url}. The offer ends on {expires_on}.',
    description: 'Body of the ownership transfer email; {accept_url} is the one-time link.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'organization_name', type: 'string', example: 'Acme' },
      { name: 'accept_url', type: 'string', example: 'https://dashboard.example.test/ownership' },
      { name: 'expires_on', type: 'string', example: '12 Dec 2026' },
    ],
  }),
};

export const ownershipTransferredEmail = {
  subject: defineMessage({
    key: 'emails_staff.ownership_transferred.subject',
    source: 'Ownership of {organization_name} was transferred',
    description: 'Subject of the email sent to both people after an ownership transfer.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [{ name: 'organization_name', type: 'string', example: 'Acme' }],
  }),
  body: defineMessage({
    key: 'emails_staff.ownership_transferred.body',
    source: '{new_owner_name} is now an owner of {organization_name}.',
    description: 'Body of the ownership transferred email.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'new_owner_name', type: 'string', example: 'Jan' },
      { name: 'organization_name', type: 'string', example: 'Acme' },
    ],
  }),
};

export const mfaResetEmail = {
  subject: defineMessage({
    key: 'emails_staff.member_mfa_reset.subject',
    source: 'Your two-step verification was reset',
    description: 'Subject of the email sent when an owner resets the MFA of a member.',
    ui_element: 'email_subject',
    max_length: 78,
  }),
  body: defineMessage({
    key: 'emails_staff.member_mfa_reset.body',
    source:
      'An owner of {organization_name} reset your two-step verification. Set it up again the next time you sign in.',
    description: 'Body of the MFA reset email.',
    ui_element: 'email_body',
    placeholders: [{ name: 'organization_name', type: 'string', example: 'Acme' }],
  }),
};

export const mfaRequiredEmail = {
  subject: defineMessage({
    key: 'emails_staff.organization_mfa_required.subject',
    source: '{organization_name} now requires two-step verification',
    description: 'Subject of the email to members without MFA when an organization enforces it.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [{ name: 'organization_name', type: 'string', example: 'Acme' }],
  }),
  body: defineMessage({
    key: 'emails_staff.organization_mfa_required.body',
    source:
      'Set up two-step verification before {deadline} to keep access to {organization_name}: {security_url}',
    description:
      'Body of the MFA enforcement email. {deadline} is the end of the grace period, {security_url} opens the account security page.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'organization_name', type: 'string', example: 'Acme' },
      { name: 'deadline', type: 'string', example: '12 Dec 2026' },
      {
        name: 'security_url',
        type: 'string',
        example: 'https://dashboard.example.test/account/security',
      },
    ],
  }),
};
