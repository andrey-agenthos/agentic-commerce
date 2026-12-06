// F02 §9.2 members and invitations (slices F02.5, F02.6, F02.8). Handlers: apps/api/src/members.
import { z } from 'zod';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const OkSchema = z.object({ ok: z.literal(true) });
const bool = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

export const MemberStatusSchema = z.enum(['active', 'suspended']);
export const MemberSourceSchema = z.enum([
  'owner_bootstrap',
  'invitation',
  'jit',
  'scim',
  'platform',
]);
export const AssignmentSourceSchema = z.enum(['manual', 'invitation', 'jit', 'scim', 'system']);
export const ScopeTypeSchema = z.enum(['organization', 'store', 'environment']);
const AssignmentEnvironmentTypeSchema = z.enum(['production', 'staging', 'development', 'sandbox']);

/** F02 §5.3.1: the input shape of `member.update_roles`, `member.add_assignment` and invitations. */
export const AssignmentInputSchema = z.object({
  role_id: z.string().min(1).max(64),
  scope_type: ScopeTypeSchema,
  store_id: z.string().min(1).max(64).optional(),
  environment_id: z.string().min(1).max(64).optional(),
  environment_types: z.array(AssignmentEnvironmentTypeSchema).min(1).max(4).optional(),
  channel_ids: z.array(z.string().min(1).max(64)).min(1).max(50).optional(),
  expires_at: z.iso.datetime().nullable().optional(),
});
export type AssignmentInput = z.infer<typeof AssignmentInputSchema>;
export const AssignmentsInputSchema = z.array(AssignmentInputSchema).min(1).max(50);

const RoleRefSchema = z.object({
  id: z.string(),
  key: z.string().nullable(),
  name: z.string(),
  level: z.enum(['org', 'store']),
});

export const RoleAssignmentSchema = z.object({
  id: z.string(),
  role: RoleRefSchema,
  scope_type: ScopeTypeSchema,
  store_id: z.string().nullable(),
  environment_id: z.string().nullable(),
  environment_types: z.array(z.string()).nullable(),
  channel_ids: z.array(z.string()).nullable(),
  expires_at: z.iso.datetime().nullable(),
  source: AssignmentSourceSchema,
  source_ref: z.string().nullable(),
  granted_by_user_id: z.string().nullable(),
});
export type RoleAssignment = z.infer<typeof RoleAssignmentSchema>;

export const MemberSchema = z.object({
  id: z.string(),
  user: z.object({
    id: z.string(),
    email: z.string(),
    full_name: z.string().nullable(),
    avatar_url: z.string().nullable(),
    has_mfa: z.boolean(),
    sso_linked: z.boolean(),
  }),
  status: MemberStatusSchema,
  source: MemberSourceSchema,
  org_role: z.object({ id: z.string(), key: z.string().nullable(), name: z.string() }).nullable(),
  /** One chip per store-level assignment, for the members table. */
  store_access: z.array(
    z.object({
      assignment_id: z.string(),
      store_id: z.string().nullable(),
      environment_id: z.string().nullable(),
      role_name: z.string(),
    }),
  ),
  title: z.string().nullable(),
  /** `org.members:write` only. */
  note: z.string().nullable(),
  outside_allowed_domains: z.boolean(),
  suspended_at: z.iso.datetime().nullable(),
  suspended_reason: z.string().nullable(),
  last_active_at: z.iso.datetime().nullable(),
  joined_at: z.iso.datetime(),
  version: z.number().int(),
});
export type Member = z.infer<typeof MemberSchema>;

export const MemberDetailSchema = MemberSchema.extend({
  assignments: z.array(RoleAssignmentSchema),
  effective_summary: z.object({
    is_owner: z.boolean(),
    super_access: z.boolean(),
    org_codes: z.array(z.string()),
  }),
});
export type MemberDetail = z.infer<typeof MemberDetailSchema>;

const MemberId = z.string().min(1).max(64);

export const memberList = registry.define({
  name: 'member.list',
  surface: 'org',
  kind: 'list',
  title: 'List members',
  summary:
    'Members of the organization with their organization role and store access. Without org.members:read a member sees only themselves.',
  input: listInput({
    status: MemberStatusSchema.optional(),
    role_id: z.string().optional(),
    store_id: z.string().optional(),
    environment_id: z.string().optional(),
    source: MemberSourceSchema.optional(),
    has_mfa: bool.optional(),
    outside_allowed_domains: bool.optional(),
    last_active_before: z.iso.datetime().optional(),
  }),
  output: listOutput(MemberSchema),
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/member' },
});

export const memberGet = registry.define({
  name: 'member.get',
  surface: 'org',
  kind: 'get',
  title: 'Get a member',
  summary: 'One member with all role assignments. Members may read themselves.',
  input: z.object({ id: MemberId }),
  output: MemberDetailSchema,
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/member/{id}' },
});

export const memberUpdateRoles = registry.define({
  name: 'member.update_roles',
  surface: 'org',
  kind: 'update',
  title: 'Replace the role assignments of a member',
  summary:
    'Replaces the manual, invitation and system assignments with the given list (exactly one organization-level role). SCIM and JIT assignments are untouched.',
  input: z.object({
    id: MemberId,
    assignments: AssignmentsInputSchema,
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: MemberDetailSchema,
  permissions: ['org.members:write'],
  stepUp: true,
  supportsExpectedVersion: true,
  http: { method: 'PUT', path: '/member/{id}/roles' },
});

export const memberAddAssignment = registry.define({
  name: 'member.add_assignment',
  surface: 'org',
  kind: 'create',
  title: 'Add a role assignment',
  summary: 'Adds one store- or environment-level assignment to a member.',
  input: z.object({ member_id: MemberId, assignment: AssignmentInputSchema }),
  output: RoleAssignmentSchema,
  permissions: ['org.members:write'],
  http: { method: 'POST', path: '/member/{member_id}/assignment' },
});

export const memberRemoveAssignment = registry.define({
  name: 'member.remove_assignment',
  surface: 'org',
  kind: 'delete',
  title: 'Remove a role assignment',
  summary:
    'Removes one assignment. A member may remove their own store-level assignments; the organization role cannot be removed.',
  input: z.object({ assignment_id: z.string().min(1).max(64) }),
  output: OkSchema,
  permissions: ['dashboard:read'],
  http: { method: 'DELETE', path: '/assignment/{assignment_id}' },
});

export const memberSuspend = registry.define({
  name: 'member.suspend',
  surface: 'org',
  kind: 'action',
  title: 'Suspend a member',
  summary: 'Blocks the member from the organization at once; assignments are kept.',
  input: z.object({ id: MemberId, reason: z.string().trim().min(1).max(500).optional() }),
  output: MemberSchema,
  permissions: ['org.members:write'],
  http: { method: 'POST', path: '/member/{id}/suspend' },
});

export const memberReactivate = registry.define({
  name: 'member.reactivate',
  surface: 'org',
  kind: 'action',
  title: 'Reactivate a member',
  summary: 'Restores a suspended member after a seat check.',
  input: z.object({ id: MemberId }),
  output: MemberSchema,
  permissions: ['org.members:write'],
  http: { method: 'POST', path: '/member/{id}/reactivate' },
});

export const memberRemove = registry.define({
  name: 'member.remove',
  surface: 'org',
  kind: 'delete',
  title: 'Remove a member',
  summary: 'Deletes the membership and its assignments. History stays in the audit log.',
  input: z.object({ id: MemberId }),
  output: OkSchema,
  permissions: ['org.members:remove'],
  destructive: true,
  stepUp: true,
  http: { method: 'DELETE', path: '/member/{id}' },
});

export const memberLeave = registry.define({
  name: 'member.leave',
  surface: 'org',
  kind: 'action',
  title: 'Leave the organization',
  summary: 'The caller removes their own membership unless they are the last Owner.',
  input: z.object({ organization_id: z.string().min(1).max(64) }),
  output: OkSchema,
  permissions: ['dashboard:read'],
  http: { method: 'POST', path: '/member/leave' },
});

export const memberUpdateProfile = registry.define({
  name: 'member.update_profile',
  surface: 'org',
  kind: 'update',
  title: 'Update a member profile',
  summary: 'Job title (self, or org.members:write) and the admin note (org.members:write).',
  input: z.object({
    id: MemberId,
    title: z.string().trim().max(100).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: MemberSchema,
  permissions: ['dashboard:read'],
  supportsExpectedVersion: true,
  http: { method: 'PATCH', path: '/member/{id}/profile' },
});

export const memberResetMfa = registry.define({
  name: 'member.reset_mfa',
  surface: 'org',
  kind: 'action',
  title: 'Reset MFA of a member',
  summary:
    'Owners only: removes all MFA factors and recovery codes of a member when no other organization with enforced MFA depends on them.',
  input: z.object({ id: MemberId }),
  output: OkSchema,
  permissions: ['org.members:write', 'org.ownership:transfer'],
  stepUp: true,
  http: { method: 'POST', path: '/member/{id}/reset-mfa' },
  mcp: { exclude: true, notes: 'Not exposed via MCP (F02 §9.10).' },
});

// --- invitations (F02.6) ------------------------------------------------------------------

export const InvitationStatusSchema = z.enum([
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
]);

export const InvitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  status: InvitationStatusSchema,
  assignments: z.array(AssignmentInputSchema),
  message: z.string().nullable(),
  requires_sso: z.boolean(),
  invited_by: z.object({ id: z.string(), email: z.string(), full_name: z.string().nullable() }),
  expires_at: z.iso.datetime(),
  send_count: z.number().int(),
  last_sent_at: z.iso.datetime(),
  last_delivery_status: z.string().nullable(),
  accepted_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  version: z.number().int(),
});
export type Invitation = z.infer<typeof InvitationSchema>;

export const invitationCreate = registry.define({
  name: 'invitation.create',
  surface: 'org',
  kind: 'create',
  title: 'Invite members',
  summary:
    'Invites up to 50 email addresses with the same role assignments. Emails that cannot be invited are listed in `skipped` with a code.',
  input: z.object({
    emails: z.array(z.string().min(3).max(254)).min(1).max(50),
    assignments: AssignmentsInputSchema,
    message: z.string().trim().max(500).optional(),
  }),
  output: z.object({
    items: z.array(InvitationSchema),
    skipped: z.array(z.object({ email: z.string(), code: z.string() })),
  }),
  permissions: ['org.members:invite'],
  externalEffects: true,
  http: { method: 'POST', path: '/invitation' },
});

export const invitationList = registry.define({
  name: 'invitation.list',
  surface: 'org',
  kind: 'list',
  title: 'List invitations',
  summary: 'Invitations of the organization. Links are never returned.',
  input: listInput({
    status: InvitationStatusSchema.optional(),
    invited_by: z.string().optional(),
    email: z.string().optional(),
  }),
  output: listOutput(InvitationSchema),
  permissions: ['org.members:read'],
  http: { method: 'GET', path: '/invitation' },
});

export const invitationUpdate = registry.define({
  name: 'invitation.update',
  surface: 'org',
  kind: 'update',
  title: 'Update a pending invitation',
  summary: 'Changes the assignments or the message of a pending invitation.',
  input: z.object({
    id: z.string().min(1).max(64),
    assignments: AssignmentsInputSchema.optional(),
    message: z.string().trim().max(500).nullable().optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: InvitationSchema,
  permissions: ['org.members:invite'],
  supportsExpectedVersion: true,
});

export const invitationResend = registry.define({
  name: 'invitation.resend',
  surface: 'org',
  kind: 'action',
  title: 'Resend an invitation',
  summary: 'Sends a new link (the old one stops working) and extends the invitation by 7 days.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: InvitationSchema,
  permissions: ['org.members:invite'],
  externalEffects: true,
  http: { method: 'POST', path: '/invitation/{id}/resend' },
});

export const invitationRevoke = registry.define({
  name: 'invitation.revoke',
  surface: 'org',
  kind: 'action',
  title: 'Revoke an invitation',
  summary: 'Cancels a pending invitation.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: InvitationSchema,
  permissions: ['org.members:invite'],
  http: { method: 'POST', path: '/invitation/{id}/revoke' },
});

export const InvitationPreviewSchema = z.object({
  organization: z.object({ name: z.string(), logo_url: z.string().nullable() }),
  inviter: z.object({ name: z.string().nullable() }),
  email_masked: z.string(),
  assignments_summary: z.object({
    org_role_name: z.string().nullable(),
    store_access_count: z.number().int(),
  }),
  requires_sso: z.boolean(),
  status: InvitationStatusSchema,
  expires_at: z.iso.datetime(),
  user_exists: z.boolean(),
});

export const invitationPreview = registry.define({
  name: 'invitation.preview',
  surface: 'org',
  kind: 'read_action',
  title: 'Preview an invitation',
  summary: 'What the accept page shows before sign-in. Rate limited per IP.',
  input: z.object({ token: z.string().min(8).max(256) }),
  output: InvitationPreviewSchema,
  permissions: [],
  access: 'public',
  ipRateLimitPerMinute: 30,
  http: { method: 'POST', path: '/invitation/preview' },
  mcp: { exclude: true, notes: 'Pre-authentication operation.' },
});

export const invitationAccept = registry.define({
  name: 'invitation.accept',
  surface: 'org',
  kind: 'action',
  title: 'Accept an invitation',
  summary: 'The signed-in user whose verified email matches joins the organization.',
  input: z.object({ token: z.string().min(8).max(256) }),
  output: z.object({
    organization: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
    member_id: z.string(),
    dropped_assignments: z.array(AssignmentInputSchema),
  }),
  permissions: [],
  access: 'authenticated',
  http: { method: 'POST', path: '/invitation/accept' },
  mcp: { exclude: true, notes: 'Acceptance is a human action.' },
});

export const invitationDecline = registry.define({
  name: 'invitation.decline',
  surface: 'org',
  kind: 'action',
  title: 'Decline an invitation',
  summary: 'Declines with the link; no sign-in is needed.',
  input: z.object({ token: z.string().min(8).max(256) }),
  output: OkSchema,
  permissions: [],
  access: 'public',
  http: { method: 'POST', path: '/invitation/decline' },
  mcp: { exclude: true, notes: 'Pre-authentication operation.' },
});
