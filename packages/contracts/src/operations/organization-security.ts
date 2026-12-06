// F02 §9.1 security policy and ownership transfer (slice F02.9). Handlers: apps/api/src/security.
import { z } from 'zod';
import { OrganizationSchema } from './organization.js';
import { registry } from './registry.js';

const Cidr = z.string().trim().min(3).max(64);
const Domain = z.string().trim().toLowerCase().min(3).max(253);

/** The fields of `organization.update_security_policy`; every one optional, `null` resets a default. */
export const SecurityPolicyFields = {
  mfa_required: z.boolean().optional(),
  mfa_grace_period_days: z.number().int().min(0).max(30).optional(),
  mfa_allowed_methods: z
    .array(z.enum(['totp', 'webauthn']))
    .min(1)
    .max(2)
    .optional(),
  session_idle_timeout_minutes: z.number().int().min(15).max(10080).nullable().optional(),
  session_absolute_lifetime_hours: z.number().int().min(1).max(2160).nullable().optional(),
  ip_allowlist: z.array(Cidr).max(100).optional(),
  allowed_email_domains: z.array(Domain).max(50).optional(),
  support_access_enabled: z.boolean().optional(),
};

export const SecurityImpactSchema = z.object({
  members_without_mfa: z.number().int(),
  members_outside_domains: z.number().int(),
  /** At most 100 members, for the preview list. */
  members: z.array(
    z.object({
      member_id: z.string(),
      email: z.string(),
      reasons: z.array(z.enum(['no_mfa', 'outside_domain'])),
    }),
  ),
});
export type SecurityImpact = z.infer<typeof SecurityImpactSchema>;

export const organizationUpdateSecurityPolicy = registry.define({
  name: 'organization.update_security_policy',
  surface: 'org',
  kind: 'update',
  title: 'Update the security policy',
  summary:
    'MFA enforcement, session limits, IP allowlist, allowed email domains and support access. Refused when it would lock the caller out.',
  input: z.object({
    id: z.string().min(1).max(64),
    ...SecurityPolicyFields,
    expected_version: z.number().int().optional(),
  }),
  output: OrganizationSchema.extend({ impact: SecurityImpactSchema }),
  permissions: ['org.settings:manage_security'],
  stepUp: true,
  supportsExpectedVersion: true,
  http: { method: 'PUT', path: '/organization/{id}/security-policy' },
});

export const organizationPreviewSecurityPolicy = registry.define({
  name: 'organization.preview_security_policy',
  surface: 'org',
  kind: 'read_action',
  title: 'Preview a security policy',
  summary: 'Who would be affected by a policy change, without saving it.',
  input: z.object({ id: z.string().min(1).max(64), ...SecurityPolicyFields }),
  output: z.object({ impact: SecurityImpactSchema }),
  permissions: ['org.settings:manage_security'],
  http: { method: 'POST', path: '/organization/{id}/security-policy/preview' },
});

export const OwnershipTransferSchema = z.object({
  target_member_id: z.string(),
  requested_by_user_id: z.string(),
  demote_to_role_id: z.string().nullable(),
  expires_at: z.iso.datetime(),
});

export const organizationTransferOwnership = registry.define({
  name: 'organization.transfer_ownership',
  surface: 'org',
  kind: 'action',
  title: 'Transfer ownership',
  summary:
    'Offers ownership to an active member for 72 hours. The target accepts through an emailed link.',
  input: z.object({
    id: z.string().min(1).max(64),
    target_member_id: z.string().min(1).max(64),
    demote_self_to_role_id: z.string().min(1).max(64).optional(),
  }),
  output: z.object({ pending_until: z.iso.datetime() }),
  permissions: ['org.ownership:transfer'],
  stepUp: true,
  externalEffects: true,
  http: { method: 'POST', path: '/organization/{id}/transfer-ownership' },
  mcp: { exclude: true, notes: 'Not exposed via MCP (F02 §9.10).' },
});

export const organizationAcceptOwnership = registry.define({
  name: 'organization.accept_ownership',
  surface: 'org',
  kind: 'action',
  title: 'Accept ownership',
  summary: 'The target of a transfer becomes Owner.',
  input: z.object({ token: z.string().min(8).max(256) }),
  output: OrganizationSchema,
  permissions: [],
  access: 'authenticated',
  stepUp: true,
  http: { method: 'POST', path: '/organization/accept-ownership' },
  mcp: { exclude: true, notes: 'Not exposed via MCP (F02 §9.10).' },
});

export const organizationCancelOwnershipTransfer = registry.define({
  name: 'organization.cancel_ownership_transfer',
  surface: 'org',
  kind: 'action',
  title: 'Cancel an ownership transfer',
  summary: 'The requester or any Owner withdraws the pending transfer.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: OrganizationSchema,
  permissions: ['org.ownership:transfer'],
  http: { method: 'POST', path: '/organization/{id}/cancel-ownership-transfer' },
  mcp: { exclude: true, notes: 'Not exposed via MCP (F02 §9.10).' },
});

export const organizationGetOwnershipTransfer = registry.define({
  name: 'organization.get_ownership_transfer',
  surface: 'org',
  kind: 'get',
  title: 'Get the pending ownership transfer',
  summary: 'The pending transfer of the organization, or null.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: z.object({ transfer: OwnershipTransferSchema.nullable() }),
  permissions: ['org.settings:read'],
  http: { method: 'GET', path: '/organization/{id}/ownership-transfer' },
});
