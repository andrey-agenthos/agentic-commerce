// F01 §9.4 the current user (`me.*`) and F01.8 org security views. Handlers: apps/api/src/identity.
// Credential-changing operations are never MCP tools (§9.1); only the read-only subset is exposed.
import { z } from 'zod';
import { registry } from './registry.js';

const Timestamp = z.iso.datetime();
const OkSchema = z.object({ ok: z.literal(true) });
const Password = z.string().min(1).max(1024);

const SELF = {
  surface: 'org',
  access: 'authenticated',
  permissions: [],
} as const;

const NO_MCP = {
  mcp: { exclude: true, notes: 'Credential operations are never MCP tools (F01 §9.1).' },
} as const;

export const MfaFactorSchema = z.object({
  id: z.string(),
  type: z.enum(['totp', 'webauthn', 'sms']),
  name: z.string(),
  is_passwordless: z.boolean(),
  /** WebAuthn only: a passkey that syncs between devices (the BS flag). */
  backed_up: z.boolean().nullable(),
  created_at: Timestamp,
  last_used_at: Timestamp.nullable(),
});
export type MfaFactor = z.infer<typeof MfaFactorSchema>;

export const OrgRequirementSchema = z.object({
  organization_id: z.string(),
  organization_name: z.string(),
  mfa_required: z.boolean(),
  /** When the grace period ends for a member without MFA; null when MFA is not required or already enrolled. */
  mfa_deadline: Timestamp.nullable(),
  /** True when the organization limits the second factor to WebAuthn. */
  webauthn_only: z.boolean(),
  sso_required: z.boolean(),
  sso_connection_id: z.string().nullable(),
});

export const UserSchema = z.object({
  id: z.string(),
  email: z.string(),
  email_verified: z.boolean(),
  full_name: z.string().nullable(),
  phone: z.string().nullable(),
  avatar_url: z.string().nullable(),
  locale: z.string(),
  dashboard_language: z.string(),
  timezone: z.string(),
  date_format: z.enum(['locale', 'iso', 'us', 'eu']),
  marketing_opt_in: z.boolean(),
  status: z.enum(['pending_verification', 'active', 'disabled', 'deleted']),
  has_password: z.boolean(),
  login_methods: z.array(z.string()),
  password_set_at: Timestamp.nullable(),
  mfa: z.object({
    enabled: z.boolean(),
    default_factor_id: z.string().nullable(),
    recovery_codes_remaining: z.number().int().min(0),
    factors: z.array(MfaFactorSchema),
  }),
  org_requirements: z.array(OrgRequirementSchema),
  managed_by_scim: z.boolean(),
  must_change_password: z.boolean(),
  deletion_requested_at: Timestamp.nullable(),
  created_at: Timestamp,
  version: z.number().int(),
});
export type User = z.infer<typeof UserSchema>;

export const meGet = registry.define({
  ...SELF,
  kind: 'get',
  name: 'me.get',
  http: { method: 'GET', path: '/me', success: 200 },
  title: 'Get my account',
  summary:
    'The signed-in user with login methods, MFA factors, recovery code count and what each organization requires of them.',
  input: z.object({}),
  output: UserSchema.extend({ csrf_token: z.string().nullable() }),
  mcp: { notes: 'Read-only subset (F01 §9.1).' },
});

export const meUpdateProfile = registry.define({
  ...SELF,
  kind: 'update',
  name: 'me.update_profile',
  http: { method: 'PATCH', path: '/me', success: 200 },
  title: 'Update my profile',
  summary: 'Changes the display name, phone, locale, dashboard language, timezone and date format.',
  input: z.object({
    full_name: z.string().trim().min(1).max(128).optional(),
    phone: z
      .string()
      .regex(/^\+[1-9]\d{6,14}$/)
      .nullable()
      .optional(),
    locale: z.string().min(2).max(35).optional(),
    dashboard_language: z.string().min(2).max(35).optional(),
    timezone: z.string().min(1).max(64).optional(),
    date_format: z.enum(['locale', 'iso', 'us', 'eu']).optional(),
    marketing_opt_in: z.boolean().optional(),
    expected_version: z.number().int().min(1),
  }),
  output: UserSchema,
  ...NO_MCP,
});

export const meChangePassword = registry.define({
  ...SELF,
  kind: 'action',
  name: 'me.change_password',
  title: 'Change my password',
  summary:
    'Sets a new password. Needs the current one (or a recent step-up when it is missing); ends every other session.',
  input: z.object({ current_password: Password.optional(), new_password: Password }),
  output: OkSchema,
  ...NO_MCP,
});

export const meSetPassword = registry.define({
  ...SELF,
  stepUp: true,
  kind: 'action',
  name: 'me.set_password',
  title: 'Set a password',
  summary: 'Sets a first password for an account that has none. Needs a recent step-up.',
  input: z.object({ new_password: Password }),
  output: OkSchema,
  ...NO_MCP,
});

export const meRemovePassword = registry.define({
  ...SELF,
  stepUp: true,
  kind: 'action',
  name: 'me.remove_password',
  title: 'Remove my password',
  summary: 'Removes the password when another way to sign in remains (a passkey).',
  input: z.object({}),
  output: OkSchema,
  ...NO_MCP,
});

// --- step-up (§8.13) -------------------------------------------------------------------------

export const StepUpMethodSchema = z.enum([
  'password',
  'totp',
  'webauthn',
  'recovery_code',
  'email_code',
  'sso',
]);

export const meStepUpOptions = registry.define({
  ...SELF,
  kind: 'get',
  name: 'me.step_up_options',
  http: { method: 'GET', path: '/me/step-up-options', success: 200 },
  title: 'Step-up options',
  summary:
    'Which methods can re-confirm the user now, and WebAuthn request options with a `challenge_id` when a key or passkey is among them.',
  input: z.object({}),
  output: z.object({
    methods: z.array(StepUpMethodSchema),
    challenge_id: z.string().optional(),
    webauthn_options: z.record(z.string(), z.unknown()).optional(),
  }),
  ...NO_MCP,
});

export const meStepUpSendCode = registry.define({
  ...SELF,
  kind: 'action',
  name: 'me.step_up_send_code',
  title: 'Mail a step-up code',
  summary:
    'Mails a 6-digit code (10 minutes) for users who have no password, passkey or second factor to step up with.',
  input: z.object({}),
  output: z.object({ sent_to: z.string() }),
  ...NO_MCP,
});

export const meStepUp = registry.define({
  ...SELF,
  kind: 'action',
  name: 'me.step_up',
  title: 'Confirm it is me',
  summary:
    'Re-proves identity with a password, TOTP code, WebAuthn assertion, recovery code or emailed code. Users with a second factor cannot step up with the password alone (BR-F01-50).',
  input: z.object({
    method: StepUpMethodSchema,
    password: Password.optional(),
    code: z.string().min(1).max(64).optional(),
    challenge_id: z.string().min(1).max(64).optional(),
    assertion: z.record(z.string(), z.unknown()).optional(),
  }),
  output: z.object({ reauthenticated_at: Timestamp, aal: z.number().int() }),
  ...NO_MCP,
});

// --- MFA factors (§9.4, §8.5, §8.7, §8.8) -----------------------------------------------------

export const meMfaTotpEnrollStart = registry.define({
  ...SELF,
  stepUp: true,
  kind: 'action',
  name: 'me.mfa_totp_enroll_start',
  title: 'Start authenticator app setup',
  summary:
    'Creates a pending TOTP factor and returns its secret once, as text, as an otpauth URI and as a QR code (SVG).',
  input: z.object({}),
  output: z.object({
    factor_id: z.string(),
    secret_base32: z.string(),
    otpauth_uri: z.string(),
    qr_svg: z.string(),
  }),
  ...NO_MCP,
});

export const meMfaTotpEnrollVerify = registry.define({
  ...SELF,
  kind: 'action',
  name: 'me.mfa_totp_enroll_verify',
  title: 'Finish authenticator app setup',
  summary:
    'Activates the pending TOTP factor with one valid code. The first factor of a user also returns the ten recovery codes, once.',
  input: z.object({
    factor_id: z.string().min(1).max(64),
    code: z.string().min(1).max(16),
    name: z.string().trim().min(1).max(64).optional(),
  }),
  output: z.object({ factor: MfaFactorSchema, recovery_codes: z.array(z.string()).optional() }),
  ...NO_MCP,
});

export const meMfaWebauthnRegisterStart = registry.define({
  ...SELF,
  stepUp: true,
  kind: 'action',
  name: 'me.mfa_webauthn_register_start',
  title: 'Start registering a key or passkey',
  summary:
    'Registration options for a security key (second factor) or a passkey (discoverable credential with user verification).',
  input: z.object({ kind: z.enum(['security_key', 'passkey']) }),
  output: z.object({ challenge_id: z.string(), options: z.record(z.string(), z.unknown()) }),
  ...NO_MCP,
});

export const meMfaWebauthnRegisterFinish = registry.define({
  ...SELF,
  kind: 'action',
  name: 'me.mfa_webauthn_register_finish',
  title: 'Finish registering a key or passkey',
  summary:
    'Verifies the attestation and stores the credential. The first factor of a user also returns the ten recovery codes, once.',
  input: z.object({
    challenge_id: z.string().min(1).max(64),
    credential: z.record(z.string(), z.unknown()),
    name: z.string().trim().min(1).max(64),
  }),
  output: z.object({ factor: MfaFactorSchema, recovery_codes: z.array(z.string()).optional() }),
  ...NO_MCP,
});

export const meMfaSmsEnrollStart = registry.define({
  ...SELF,
  stepUp: true,
  kind: 'action',
  name: 'me.mfa_sms_enroll_start',
  title: 'Start SMS backup setup',
  summary:
    'Texts a code to the number. Disabled platform-wide unless `PLATFORM_SMS_MFA_ENABLED`; needs another active factor (BR-F01-33).',
  input: z.object({ phone: z.string().regex(/^\+[1-9]\d{6,14}$/) }),
  output: z.object({ factor_id: z.string(), sent_to: z.string() }),
  ...NO_MCP,
});

export const meMfaSmsEnrollVerify = registry.define({
  ...SELF,
  kind: 'action',
  name: 'me.mfa_sms_enroll_verify',
  title: 'Finish SMS backup setup',
  summary: 'Activates the pending SMS factor with the texted code.',
  input: z.object({ factor_id: z.string().min(1).max(64), code: z.string().min(1).max(16) }),
  output: z.object({ factor: MfaFactorSchema }),
  ...NO_MCP,
});

export const meMfaRenameFactor = registry.define({
  ...SELF,
  kind: 'update',
  name: 'me.mfa_rename_factor',
  http: { method: 'PATCH', path: '/me/mfa-factors/{factor_id}', success: 200 },
  title: 'Rename a factor',
  summary: 'Renames a second factor.',
  input: z.object({
    factor_id: z.string().min(1).max(64),
    name: z.string().trim().min(1).max(64),
  }),
  output: MfaFactorSchema,
  ...NO_MCP,
});

export const meMfaSetDefaultFactor = registry.define({
  ...SELF,
  kind: 'action',
  name: 'me.mfa_set_default_factor',
  title: 'Choose the default factor',
  summary: 'The factor the sign-in challenge offers first.',
  input: z.object({ factor_id: z.string().min(1).max(64) }),
  output: OkSchema,
  ...NO_MCP,
});

export const meMfaRemoveFactor = registry.define({
  ...SELF,
  stepUp: true,
  kind: 'delete',
  name: 'me.mfa_remove_factor',
  http: { method: 'DELETE', path: '/me/mfa-factors/{factor_id}', success: 200 },
  title: 'Remove a second factor',
  summary:
    'Removes a factor and ends every other session. Removing the last one deletes the recovery codes; blocked while an organization requires MFA past its grace period.',
  input: z.object({ factor_id: z.string().min(1).max(64) }),
  output: OkSchema,
  ...NO_MCP,
});

export const meRecoveryCodesRegenerate = registry.define({
  ...SELF,
  stepUp: true,
  kind: 'action',
  name: 'me.recovery_codes_regenerate',
  title: 'Regenerate recovery codes',
  summary: 'Replaces the ten recovery codes; the old ones stop working. The codes are shown once.',
  input: z.object({}),
  output: z.object({ codes: z.array(z.string()), generated_at: Timestamp }),
  ...NO_MCP,
});

// --- sessions and devices (F01.6) -------------------------------------------------------------

export const SessionSchema = z.object({
  id: z.string(),
  current: z.boolean(),
  status: z.enum(['mfa_pending', 'active', 'revoked', 'expired']),
  device_name: z.string().nullable(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  device_type: z.enum(['desktop', 'mobile', 'tablet', 'cli', 'unknown']),
  /** IPv4 /24 or IPv6 /48, the rest masked (§9.4). */
  ip_masked: z.string(),
  country: z.string().nullable(),
  city: z.string().nullable(),
  auth_method: z.string(),
  aal: z.number().int(),
  created_at: Timestamp,
  last_active_at: Timestamp,
  expires_at: Timestamp,
  ended_at: Timestamp.nullable(),
  revoked_reason: z.string().nullable(),
});
export type Session = z.infer<typeof SessionSchema>;

export const meSessionsList = registry.define({
  ...SELF,
  kind: 'list',
  name: 'me_sessions.list',
  http: { method: 'GET', path: '/me/sessions', success: 200 },
  title: 'My sessions',
  summary:
    'The sessions that are active and those that ended in the last 30 days; the current one is flagged.',
  input: z.object({}),
  output: z.object({ items: z.array(SessionSchema) }),
  mcp: { notes: 'Read-only subset (F01 §9.1).' },
});

export const meSessionsRename = registry.define({
  ...SELF,
  kind: 'update',
  name: 'me_sessions.rename',
  http: { method: 'PATCH', path: '/me/sessions/{session_id}', success: 200 },
  title: 'Rename a device',
  summary: "Gives a session a name of the user's choice.",
  input: z.object({
    session_id: z.string().min(1).max(64),
    device_name: z.string().trim().min(1).max(100),
  }),
  output: SessionSchema,
  ...NO_MCP,
});

export const meSessionsRevoke = registry.define({
  ...SELF,
  kind: 'delete',
  name: 'me_sessions.revoke',
  http: { method: 'DELETE', path: '/me/sessions/{session_id}', success: 200 },
  title: 'Sign a device out',
  summary: "Ends one of the user's sessions; the next request with its cookie fails.",
  input: z.object({ session_id: z.string().min(1).max(64) }),
  output: OkSchema,
  ...NO_MCP,
});

export const meSessionsRevokeAll = registry.define({
  ...SELF,
  stepUp: true,
  kind: 'action',
  name: 'me_sessions.revoke_all',
  http: { method: 'POST', path: '/me/sessions/revoke-all', success: 200 },
  title: 'Sign out everywhere',
  summary: 'Ends every session of the user, the current one only when `include_current` is set.',
  input: z.object({ include_current: z.boolean().default(false) }),
  output: z.object({ revoked_count: z.number().int().min(0) }),
  ...NO_MCP,
});

export const SecurityEventSchema = z.object({
  id: z.string(),
  type: z.string(),
  severity: z.enum(['info', 'warning', 'critical']),
  outcome: z.enum(['success', 'failure']),
  occurred_at: Timestamp,
  auth_method: z.string().nullable(),
  ip_masked: z.string().nullable(),
  country: z.string().nullable(),
  city: z.string().nullable(),
  browser: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type SecurityEvent = z.infer<typeof SecurityEventSchema>;

export const meSecurityEventsList = registry.define({
  ...SELF,
  kind: 'list',
  name: 'me_security_events.list',
  http: { method: 'GET', path: '/me/security-events', success: 200 },
  title: 'My security activity',
  summary: "The user's own security events, newest first.",
  input: z.object({
    first: z.coerce.number().int().min(1).max(100).default(30),
    after: z.string().max(512).optional(),
    type: z.array(z.string().min(1).max(64)).max(20).optional(),
    since: Timestamp.optional(),
    until: Timestamp.optional(),
  }),
  output: z.object({ items: z.array(SecurityEventSchema), next_cursor: z.string().nullable() }),
  mcp: { notes: 'Read-only subset (F01 §9.1).' },
});

export const meSwitchOrganization = registry.define({
  ...SELF,
  kind: 'action',
  name: 'me.switch_organization',
  title: 'Switch organization',
  summary:
    'Stores the active organization of the session and runs the organization access check (§8.12). A refusal is returned as `access`, not thrown, so the dashboard can show what to do.',
  input: z.object({ organization_id: z.string().min(1).max(64) }),
  output: z.object({
    active_organization_id: z.string().nullable(),
    access: z.object({
      ok: z.boolean(),
      code: z.string().nullable(),
      details: z.record(z.string(), z.unknown()).nullable(),
      warnings: z.array(z.object({ code: z.string(), deadline: Timestamp.nullable() })),
    }),
  }),
  ...NO_MCP,
});

// --- F01.8: organization security views (§12.12, §9.5) ----------------------------------------

export const OrgMemberSecuritySchema = z.object({
  member_id: z.string(),
  user_id: z.string(),
  email: z.string(),
  full_name: z.string().nullable(),
  /** `enabled`, `due` (inside the grace period), `required` (past it) or `none`. */
  mfa: z.enum(['enabled', 'due', 'required', 'none']),
  mfa_deadline: Timestamp.nullable(),
  mfa_methods: z.array(z.enum(['totp', 'webauthn', 'sms'])),
  sso_linked: z.boolean(),
  last_sign_in_at: Timestamp.nullable(),
});
export type OrgMemberSecurity = z.infer<typeof OrgMemberSecuritySchema>;

export const orgMembersSecurityList = registry.define({
  surface: 'org',
  access: 'permissions',
  permissions: ['org.members:read'],
  kind: 'list',
  name: 'org_members_security.list',
  title: 'Member security overview',
  summary:
    'Two-step verification, SSO and last sign-in of every member, with a filter for members without MFA.',
  input: z.object({
    first: z.coerce.number().int().min(1).max(100).default(50),
    after: z.string().max(512).optional(),
    without_mfa: z.boolean().optional(),
  }),
  output: z.object({ items: z.array(OrgMemberSecuritySchema), next_cursor: z.string().nullable() }),
});

export const OrgSecurityEventSchema = SecurityEventSchema.extend({
  user_id: z.string().nullable(),
  user_email: z.string().nullable(),
});

export const orgSecurityEventsList = registry.define({
  surface: 'org',
  access: 'permissions',
  permissions: ['org.audit_log:read'],
  kind: 'list',
  name: 'org_security_events.list',
  title: 'Organization security events',
  summary:
    "Security events of the organization: its members' sign-ins to it, denied access, SSO and MFA events.",
  input: z.object({
    first: z.coerce.number().int().min(1).max(100).default(50),
    after: z.string().max(512).optional(),
    type: z.array(z.string().min(1).max(64)).max(20).optional(),
    since: Timestamp.optional(),
    until: Timestamp.optional(),
  }),
  output: z.object({
    items: z.array(OrgSecurityEventSchema),
    next_cursor: z.string().nullable(),
  }),
});
