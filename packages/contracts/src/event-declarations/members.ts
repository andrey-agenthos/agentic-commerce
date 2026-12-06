// F02 §10 member, invitation, role and ownership events (F02.5–F02.9). Organization-level:
// emitted with `emitOrganizationEvent`. Ids are public ids.
import { z } from 'zod';
import { eventRegistry } from '../events.js';

const MEM = 'mem_2KpX7mQ2nWc9RtYb1KzLpE';
const USR = 'usr_5QaX7mQ2nWc9RtYb1KzLpE';
const INV = 'inv_8TyX7mQ2nWc9RtYb1KzLpE';

const AssignmentSnapshot = z.object({
  id: z.string(),
  role: z.object({ id: z.string(), key: z.string().nullable(), name: z.string() }),
  scope_type: z.enum(['organization', 'store', 'environment']),
  store_id: z.string().nullable(),
  environment_id: z.string().nullable(),
  environment_types: z.array(z.string()).nullable(),
  channel_ids: z.array(z.string()).nullable(),
  expires_at: z.string().nullable(),
});

const ASSIGNMENT_SAMPLE = {
  id: 'ras_7BnX7mQ2nWc9RtYb1KzLpE',
  role: { id: 'rol_1AbX7mQ2nWc9RtYb1KzLpE', key: 'order_manager', name: 'Order manager' },
  scope_type: 'environment' as const,
  store_id: null,
  environment_id: 'env_7QpX7mQ2nWc9RtYb1KzLpE',
  environment_types: null,
  channel_ids: null,
  expires_at: null,
};

const InvitationData = z.object({
  invitation_id: z.string(),
  email: z.string(),
  assignments: z.array(z.unknown()).optional(),
  invited_by: z.string().optional(),
});

const INVITATION_SAMPLE = {
  invitation_id: INV,
  email: 'jan@acme.test',
  assignments: [],
  invited_by: USR,
};

function invitationEvent(type: string, description: string) {
  return eventRegistry.define({
    type,
    emitterModule: 'F02',
    subjectType: 'invitation',
    description,
    data: InvitationData,
    sample: INVITATION_SAMPLE,
    requiredPermission: 'org.members:read',
    containsPii: true,
  });
}

export const invitationCreated = invitationEvent(
  'invitation.created',
  'A member was invited (F03 counts the seat).',
);
export const invitationResent = invitationEvent(
  'invitation.resent',
  'An invitation was sent again.',
);
export const invitationRevoked = invitationEvent(
  'invitation.revoked',
  'An invitation was revoked or superseded.',
);
export const invitationExpired = invitationEvent(
  'invitation.expired',
  'A pending invitation passed its expiry.',
);
export const invitationDeclined = invitationEvent(
  'invitation.declined',
  'The invitee declined the invitation.',
);

export const invitationAccepted = eventRegistry.define({
  type: 'invitation.accepted',
  emitterModule: 'F02',
  subjectType: 'invitation',
  description: 'An invitation was accepted; the inviter is told what could not be granted.',
  data: z.object({
    invitation_id: z.string(),
    member_id: z.string(),
    user_id: z.string(),
    dropped_assignments: z.array(z.unknown()),
  }),
  sample: { invitation_id: INV, member_id: MEM, user_id: USR, dropped_assignments: [] },
  requiredPermission: 'org.members:read',
  containsPii: true,
});

export const memberJoined = eventRegistry.define({
  type: 'member.joined',
  emitterModule: 'F02',
  subjectType: 'organization_member',
  description: 'A user became a member (invitation, provisioning).',
  data: z.object({
    member_id: z.string(),
    user_id: z.string(),
    source: z.string(),
    org_role: z.object({ id: z.string(), key: z.string().nullable(), name: z.string() }).nullable(),
  }),
  sample: {
    member_id: MEM,
    user_id: USR,
    source: 'invitation',
    org_role: { id: 'rol_1AbX7mQ2nWc9RtYb1KzLpE', key: 'member', name: 'Member' },
  },
  requiredPermission: 'org.members:read',
  containsPii: true,
});

export const memberRoleChanged = eventRegistry.define({
  type: 'member.role_changed',
  emitterModule: 'F02',
  subjectType: 'organization_member',
  description: 'The role assignments of a member changed.',
  data: z.object({
    member_id: z.string(),
    user_id: z.string(),
    added: z.array(AssignmentSnapshot),
    removed: z.array(AssignmentSnapshot),
    reason: z.enum(['manual', 'expired', 'scim', 'jit', 'channel_deleted', 'role_deleted']),
  }),
  sample: {
    member_id: MEM,
    user_id: USR,
    added: [ASSIGNMENT_SAMPLE],
    removed: [],
    reason: 'manual',
  },
  requiredPermission: 'org.members:read',
});

function memberStateEvent(type: string, description: string) {
  return eventRegistry.define({
    type,
    emitterModule: 'F02',
    subjectType: 'organization_member',
    description,
    data: z.object({
      member_id: z.string(),
      user_id: z.string(),
      reason: z.string().nullable(),
    }),
    sample: { member_id: MEM, user_id: USR, reason: null },
    requiredPermission: 'org.members:read',
  });
}

export const memberSuspended = memberStateEvent(
  'member.suspended',
  'A member was suspended (F04 revokes their organization tokens).',
);
export const memberReactivated = memberStateEvent(
  'member.reactivated',
  'A suspended member was reactivated.',
);
export const memberRemoved = memberStateEvent(
  'member.removed',
  'A member was removed or left (reason: removed, left, account_deleted, scim).',
);

export const memberMfaReset = eventRegistry.define({
  type: 'member.mfa_reset',
  emitterModule: 'F02',
  subjectType: 'organization_member',
  description: 'An Owner reset the MFA factors of a member.',
  data: z.object({ member_id: z.string(), user_id: z.string(), by: z.string() }),
  sample: { member_id: MEM, user_id: USR, by: 'usr_8TyX7mQ2nWc9RtYb1KzLpE' },
  requiredPermission: 'org.members:read',
});

const RoleSnapshot = z.object({
  id: z.string(),
  name: z.string(),
  level: z.enum(['org', 'store']),
  key: z.string().nullable(),
  permission_codes: z.array(z.string()),
});
const ROLE_SAMPLE = {
  id: 'rol_1AbX7mQ2nWc9RtYb1KzLpE',
  name: 'Fulfillment',
  level: 'store' as const,
  key: null,
  permission_codes: ['orders:read'],
};

function roleEvent(type: string, description: string) {
  return eventRegistry.define({
    type,
    emitterModule: 'F02',
    subjectType: 'role',
    description,
    data: RoleSnapshot,
    sample: ROLE_SAMPLE,
    requiredPermission: 'org.roles:read',
  });
}
export const roleCreated = roleEvent('role.created', 'A custom role was created.');
export const roleUpdated = roleEvent(
  'role.updated',
  'A role changed its name or permission codes.',
);
export const roleDeleted = roleEvent('role.deleted', 'A custom role was deleted.');

export const organizationOwnershipTransferRequested = eventRegistry.define({
  type: 'organization.ownership_transfer_requested',
  emitterModule: 'F02',
  subjectType: 'organization',
  description: 'An Owner offered ownership to a member.',
  data: z.object({ target_member_id: z.string(), expires_at: z.iso.datetime() }),
  sample: { target_member_id: MEM, expires_at: '2026-12-09T09:12:44.000Z' },
  requiredPermission: 'org.settings:read',
});

export const organizationOwnershipTransferred = eventRegistry.define({
  type: 'organization.ownership_transferred',
  emitterModule: 'F02',
  subjectType: 'organization',
  description: 'The target of a transfer accepted and became Owner.',
  data: z.object({
    from_user_id: z.string(),
    to_user_id: z.string(),
    demoted_to_role_id: z.string().nullable(),
  }),
  sample: { from_user_id: USR, to_user_id: 'usr_8TyX7mQ2nWc9RtYb1KzLpE', demoted_to_role_id: null },
  requiredPermission: 'org.settings:read',
});
