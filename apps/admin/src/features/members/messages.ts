import { defineMessage } from '../../shared/i18n';

// F02 §12.11–12.13, §12.18, §12.19. Namespace `org` (F26 §5.2).
export const memberMessages = {
  title: defineMessage({ key: 'org.members.title', source: 'Members' }),
  detailTitle: defineMessage({ key: 'org.members.detail_title', source: 'Member' }),
  tabsLabel: defineMessage({ key: 'org.members.tabs_label', source: 'Members and invitations' }),
  tabMembers: defineMessage({ key: 'org.members.tab_members', source: 'Members' }),
  tabInvitations: defineMessage({ key: 'org.members.tab_invitations', source: 'Invitations' }),
  invite: defineMessage({ key: 'org.members.invite', source: 'Invite members' }),
  filtersLabel: defineMessage({ key: 'org.members.filters_label', source: 'Member filters' }),
  search: defineMessage({ key: 'org.members.search', source: 'Search name or email' }),
  statusFilter: defineMessage({ key: 'org.members.status_filter', source: 'Status' }),
  statusAny: defineMessage({ key: 'org.members.status_any', source: 'Any status' }),
  mfaFilter: defineMessage({ key: 'org.members.mfa_filter', source: 'MFA' }),
  mfaAny: defineMessage({ key: 'org.members.mfa_any', source: 'Any MFA state' }),
  mfaYes: defineMessage({ key: 'org.members.mfa_yes', source: 'MFA on' }),
  mfaNo: defineMessage({ key: 'org.members.mfa_no', source: 'MFA off' }),
  outsideOnly: defineMessage({
    key: 'org.members.outside_only',
    source: 'Outside allowed domains',
  }),
  clearFilters: defineMessage({ key: 'org.members.clear_filters', source: 'Clear filters' }),
  loading: defineMessage({ key: 'org.members.loading', source: 'Loading members…' }),
  empty: defineMessage({ key: 'org.members.empty', source: 'No members match these filters' }),
  tableLabel: defineMessage({ key: 'org.members.table_label', source: 'Members' }),
  columns: {
    member: defineMessage({ key: 'org.members.col_member', source: 'Member' }),
    role: defineMessage({ key: 'org.members.col_role', source: 'Organization role' }),
    storeAccess: defineMessage({ key: 'org.members.col_store_access', source: 'Store access' }),
    security: defineMessage({ key: 'org.members.col_security', source: 'Security' }),
    status: defineMessage({ key: 'org.members.col_status', source: 'Status' }),
    lastActive: defineMessage({ key: 'org.members.col_last_active', source: 'Last active' }),
    actions: defineMessage({ key: 'org.members.col_actions', source: 'Actions' }),
  },
  statusActive: defineMessage({ key: 'org.members.status_active', source: 'Active' }),
  statusSuspended: defineMessage({ key: 'org.members.status_suspended', source: 'Suspended' }),
  never: defineMessage({ key: 'org.members.never', source: 'Never' }),
  noRole: defineMessage({ key: 'org.members.no_role', source: 'No role' }),
  mfaOn: defineMessage({ key: 'org.members.mfa_on', source: 'MFA on' }),
  mfaOff: defineMessage({ key: 'org.members.mfa_off', source: 'No MFA' }),
  mfaDue: defineMessage({ key: 'org.members.mfa_due', source: 'MFA due {date}' }),
  mfaOverdue: defineMessage({ key: 'org.members.mfa_overdue', source: 'MFA required' }),
  ssoLinked: defineMessage({ key: 'org.members.sso_linked', source: 'SSO' }),
  outsideDomains: defineMessage({
    key: 'org.members.outside_domains',
    source: 'Outside allowed domains',
  }),
  view: defineMessage({ key: 'org.members.view', source: 'View {name}' }),
  actionsFor: defineMessage({ key: 'org.members.actions_for', source: 'Actions for {name}' }),
  suspend: defineMessage({ key: 'org.members.suspend', source: 'Suspend' }),
  reactivate: defineMessage({ key: 'org.members.reactivate', source: 'Reactivate' }),
  remove: defineMessage({ key: 'org.members.remove', source: 'Remove' }),
  memberAction: defineMessage({ key: 'org.members.member_action', source: '{action} {name}' }),
  suspendTitle: defineMessage({ key: 'org.members.suspend_title', source: 'Suspend {name}?' }),
  suspendBody: defineMessage({
    key: 'org.members.suspend_body',
    source: 'They are blocked from the organization at once. Their role assignments are kept.',
  }),
  reactivateTitle: defineMessage({
    key: 'org.members.reactivate_title',
    source: 'Reactivate {name}?',
  }),
  reactivateBody: defineMessage({
    key: 'org.members.reactivate_body',
    source: 'They get their access back, subject to the seat limit of your plan.',
  }),
  removeTitle: defineMessage({ key: 'org.members.remove_title', source: 'Remove {name}?' }),
  removeBody: defineMessage({
    key: 'org.members.remove_body',
    source:
      'Their membership and role assignments are deleted. Their history stays in the audit log.',
  }),

  // Invite dialog (12.12)
  inviteTitle: defineMessage({ key: 'org.members.invite_title', source: 'Invite members' }),
  inviteEmails: defineMessage({ key: 'org.members.invite_emails', source: 'Email addresses' }),
  inviteEmailsHint: defineMessage({
    key: 'org.members.invite_emails_hint',
    source: 'Separate with commas, spaces or new lines. Up to {max} addresses.',
  }),
  inviteRole: defineMessage({ key: 'org.members.invite_role', source: 'Organization role' }),
  inviteRoleDisabled: defineMessage({
    key: 'org.members.invite_role_disabled',
    source: "{name} (you can't grant this)",
  }),
  inviteMessage: defineMessage({
    key: 'org.members.invite_message',
    source: 'Personal message (optional)',
  }),
  inviteTooMany: defineMessage({
    key: 'org.members.invite_too_many',
    source: 'Invite at most {max} people at once.',
  }),
  inviteSend: defineMessage({
    key: 'org.members.invite_send',
    source: 'Send {count, plural, one {# invitation} other {# invitations}}',
  }),
  inviteSent: defineMessage({
    key: 'org.members.invite_sent',
    source: '{count, plural, one {# invitation sent.} other {# invitations sent.}}',
  }),
  inviteSkipped: defineMessage({
    key: 'org.members.invite_skipped',
    source: 'Not invited',
  }),
  inviteDone: defineMessage({ key: 'org.members.invite_done', source: 'Done' }),

  // Invitations tab
  invitationsLabel: defineMessage({ key: 'org.members.invitations_label', source: 'Invitations' }),
  invitationsEmpty: defineMessage({
    key: 'org.members.invitations_empty',
    source: 'No pending invitations',
  }),
  invitationStatusFilter: defineMessage({
    key: 'org.members.invitation_status_filter',
    source: 'Invitation status',
  }),
  invitationColumns: {
    email: defineMessage({ key: 'org.members.inv_col_email', source: 'Email' }),
    role: defineMessage({ key: 'org.members.inv_col_role', source: 'Organization role' }),
    invitedBy: defineMessage({ key: 'org.members.inv_col_invited_by', source: 'Invited by' }),
    sent: defineMessage({ key: 'org.members.inv_col_sent', source: 'Sent' }),
    expires: defineMessage({ key: 'org.members.inv_col_expires', source: 'Expires' }),
    status: defineMessage({ key: 'org.members.inv_col_status', source: 'Status' }),
    actions: defineMessage({ key: 'org.members.inv_col_actions', source: 'Actions' }),
  },
  invitationStatus: {
    pending: defineMessage({ key: 'org.members.inv_status_pending', source: 'Pending' }),
    accepted: defineMessage({ key: 'org.members.inv_status_accepted', source: 'Accepted' }),
    declined: defineMessage({ key: 'org.members.inv_status_declined', source: 'Declined' }),
    revoked: defineMessage({ key: 'org.members.inv_status_revoked', source: 'Revoked' }),
    expired: defineMessage({ key: 'org.members.inv_status_expired', source: 'Expired' }),
  },
  sentCount: defineMessage({ key: 'org.members.sent_count', source: '{count} times' }),
  bounced: defineMessage({ key: 'org.members.bounced', source: 'Delivery failed' }),
  resend: defineMessage({ key: 'org.members.resend', source: 'Resend' }),
  revoke: defineMessage({ key: 'org.members.revoke', source: 'Revoke' }),
  editInvitation: defineMessage({ key: 'org.members.edit_invitation', source: 'Edit' }),
  invitationAction: defineMessage({
    key: 'org.members.invitation_action',
    source: '{action} invitation for {email}',
  }),
  revokeTitle: defineMessage({ key: 'org.members.revoke_title', source: 'Revoke the invitation?' }),
  revokeBody: defineMessage({
    key: 'org.members.revoke_body',
    source: 'The link in the email stops working.',
  }),
  editInvitationTitle: defineMessage({
    key: 'org.members.edit_invitation_title',
    source: 'Edit invitation',
  }),
  save: defineMessage({ key: 'org.members.save', source: 'Save' }),

  // Member detail (12.13)
  back: defineMessage({ key: 'org.members.back', source: 'All members' }),
  notFound: defineMessage({ key: 'org.members.not_found', source: 'This member does not exist' }),
  joined: defineMessage({ key: 'org.members.joined', source: 'Joined {date}' }),
  titleLabel: defineMessage({ key: 'org.members.job_title', source: 'Job title' }),
  noteLabel: defineMessage({ key: 'org.members.note', source: 'Admin note' }),
  saveProfile: defineMessage({ key: 'org.members.save_profile', source: 'Save profile' }),
  profileSaved: defineMessage({ key: 'org.members.profile_saved', source: 'Profile saved.' }),
  roleSection: defineMessage({ key: 'org.members.role_section', source: 'Organization role' }),
  ownerLocked: defineMessage({
    key: 'org.members.owner_locked',
    source: 'Owners change through an ownership transfer.',
  }),
  changeRole: defineMessage({ key: 'org.members.change_role', source: 'Change role' }),
  roleSaved: defineMessage({ key: 'org.members.role_saved', source: 'Role updated.' }),
  accessSection: defineMessage({ key: 'org.members.access_section', source: 'Store access' }),
  noAssignments: defineMessage({
    key: 'org.members.no_assignments',
    source: 'No store-level access.',
  }),
  assignmentColumns: {
    role: defineMessage({ key: 'org.members.as_col_role', source: 'Role' }),
    scope: defineMessage({ key: 'org.members.as_col_scope', source: 'Scope' }),
    expires: defineMessage({ key: 'org.members.as_col_expires', source: 'Expires' }),
    source: defineMessage({ key: 'org.members.as_col_source', source: 'Source' }),
    actions: defineMessage({ key: 'org.members.as_col_actions', source: 'Actions' }),
  },
  scope: {
    organization: defineMessage({ key: 'org.members.scope_organization', source: 'Organization' }),
    store: defineMessage({ key: 'org.members.scope_store', source: 'Store {id}' }),
    environment: defineMessage({
      key: 'org.members.scope_environment',
      source: 'Environment {id}',
    }),
  },
  noExpiry: defineMessage({ key: 'org.members.no_expiry', source: 'No expiry' }),
  sources: {
    manual: defineMessage({ key: 'org.members.source_manual', source: 'Manual' }),
    invitation: defineMessage({ key: 'org.members.source_invitation', source: 'Invitation' }),
    jit: defineMessage({ key: 'org.members.source_jit', source: 'Single sign-on' }),
    scim: defineMessage({ key: 'org.members.source_scim', source: 'Identity provider' }),
    system: defineMessage({ key: 'org.members.source_system', source: 'System' }),
  },
  managed: defineMessage({
    key: 'org.members.managed',
    source: 'Managed by your identity provider',
  }),
  addAssignment: defineMessage({ key: 'org.members.add_assignment', source: 'Add store access' }),
  addAssignmentTitle: defineMessage({
    key: 'org.members.add_assignment_title',
    source: 'Add store access',
  }),
  assignmentRole: defineMessage({ key: 'org.members.assignment_role', source: 'Store role' }),
  assignmentStore: defineMessage({ key: 'org.members.assignment_store', source: 'Store' }),
  assignmentExpires: defineMessage({
    key: 'org.members.assignment_expires',
    source: 'Expires (optional)',
  }),
  add: defineMessage({ key: 'org.members.add', source: 'Add' }),
  removeAssignment: defineMessage({
    key: 'org.members.remove_assignment',
    source: 'Remove access {role}',
  }),
  securitySection: defineMessage({ key: 'org.members.security_section', source: 'Security' }),
  resetMfa: defineMessage({ key: 'org.members.reset_mfa', source: 'Reset MFA' }),
  resetMfaTitle: defineMessage({
    key: 'org.members.reset_mfa_title',
    source: 'Reset MFA for {name}?',
  }),
  resetMfaBody: defineMessage({
    key: 'org.members.reset_mfa_body',
    source: 'All their authenticator apps, passkeys and recovery codes are removed.',
  }),
  resetMfaDone: defineMessage({ key: 'org.members.reset_mfa_done', source: 'MFA was reset.' }),
  dangerSection: defineMessage({ key: 'org.members.danger_section', source: 'Danger zone' }),
  effectiveOwner: defineMessage({
    key: 'org.members.effective_owner',
    source: 'Owner: holds every permission.',
  }),

  // Accept invitation page (12.18)
  accept: {
    title: defineMessage({ key: 'org.invitation.title', source: 'Invitation' }),
    loading: defineMessage({ key: 'org.invitation.loading', source: 'Checking your invitation…' }),
    noToken: defineMessage({
      key: 'org.invitation.no_token',
      source: 'This link is incomplete. Open the link from your invitation email again.',
    }),
    headline: defineMessage({
      key: 'org.invitation.headline',
      source: '{inviter} invited you to join {organization}',
    }),
    headlineAnonymous: defineMessage({
      key: 'org.invitation.headline_anonymous',
      source: 'You are invited to join {organization}',
    }),
    role: defineMessage({ key: 'org.invitation.role', source: 'Role: {role}' }),
    storeAccess: defineMessage({
      key: 'org.invitation.store_access',
      source: '{count, plural, one {# store access} other {# store accesses}}',
    }),
    sentTo: defineMessage({ key: 'org.invitation.sent_to', source: 'Sent to {email}' }),
    expires: defineMessage({ key: 'org.invitation.expires', source: 'Valid until {date}' }),
    signInToAccept: defineMessage({
      key: 'org.invitation.sign_in',
      source: 'Sign in to accept',
    }),
    createAccount: defineMessage({
      key: 'org.invitation.create_account',
      source: 'Create account to accept',
    }),
    accept: defineMessage({ key: 'org.invitation.accept', source: 'Accept invitation' }),
    decline: defineMessage({ key: 'org.invitation.decline', source: 'Decline' }),
    declined: defineMessage({
      key: 'org.invitation.declined_done',
      source: 'You declined the invitation.',
    }),
    accepted: defineMessage({
      key: 'org.invitation.accepted_done',
      source: 'You joined {organization}.',
    }),
    dropped: defineMessage({
      key: 'org.invitation.dropped',
      source: "Some access couldn't be granted and was left out:",
    }),
    droppedItem: defineMessage({ key: 'org.invitation.dropped_item', source: '{role} ({scope})' }),
    open: defineMessage({ key: 'org.invitation.open', source: 'Open {organization}' }),
    ssoRequired: defineMessage({
      key: 'org.invitation.sso_required',
      source: 'This organization uses single sign-on. Sign in with your identity provider to join.',
    }),
    statusNote: defineMessage({
      key: 'org.invitation.status_note',
      source: 'Ask {inviter} to send a new invitation.',
    }),
    statusNoteAnonymous: defineMessage({
      key: 'org.invitation.status_note_anonymous',
      source: 'Ask the person who invited you to send a new invitation.',
    }),
    switchAccount: defineMessage({
      key: 'org.invitation.switch_account',
      source: 'Switch account',
    }),
  },
  ownership: {
    title: defineMessage({ key: 'org.ownership.accept_title', source: 'Ownership transfer' }),
    noToken: defineMessage({
      key: 'org.ownership.no_token',
      source: 'This link is incomplete. Open the link from your email again.',
    }),
    body: defineMessage({
      key: 'org.ownership.accept_body',
      source:
        'You were offered ownership of an organization. Owners are responsible for billing and can delete the organization.',
    }),
    accept: defineMessage({ key: 'org.ownership.accept', source: 'Accept ownership' }),
    signIn: defineMessage({ key: 'org.ownership.sign_in', source: 'Sign in to accept' }),
    done: defineMessage({
      key: 'org.ownership.accepted_done',
      source: 'You are now the Owner of {organization}.',
    }),
    open: defineMessage({ key: 'org.ownership.open', source: 'Open {organization}' }),
  },
} as const;
