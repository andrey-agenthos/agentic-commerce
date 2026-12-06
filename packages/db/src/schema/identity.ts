import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  customType,
  index,
  inet,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { standardColumns, timestamptz, type ActorType } from '../columns.js';
import { newId } from '../id.js';

// F01 Identity & Authentication, global (G) tables. Spec: features/F01-identity-auth.md §5, amended
// by 06 §5.3. G tables carry no tenant column and no RLS policy (06 §2.2). Slice F01.1 creates the
// tables that sign-up, verification, sign-in and sign-out need; the columns of later slices that
// point at tables which do not exist yet (organization, sso_connection, support_access_grant) are
// plain uuid columns until their slice adds the foreign key.

/** Case-insensitive text (01 §5, F01 §5.1). The extension is created in the baseline migration. */
export const citext = customType<{ data: string }>({
  dataType: () => 'citext',
});

const bytea = customType<{ data: Buffer }>({
  dataType: () => 'bytea',
});

/**
 * Better Auth models `emailVerified` as a boolean; F01 stores the moment as `email_verified_at`
 * (§5.1). This maps one to the other, so the library reads and writes our column unchanged.
 * `true` is stored as "now"; code that knows the exact time writes the timestamp itself.
 */
export const verifiedAt = customType<{ data: boolean; driverData: Date | null }>({
  dataType: () => 'timestamptz',
  toDriver: (value) => (value ? new Date() : null),
  fromDriver: (value) => value !== null,
});

// F01 tables do not carry `metadata`; `user_account` keeps `private_metadata` for platform use.
const std = standardColumns();

export const USER_STATUSES = ['pending_verification', 'active', 'disabled', 'deleted'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];
export const userStatus = pgEnum('user_account_status', USER_STATUSES);

export const PLATFORM_ROLES = ['none', 'support', 'support_admin', 'platform_admin'] as const;
export const platformRole = pgEnum('user_account_platform_role', PLATFORM_ROLES);

export const SIGNUP_SOURCES = [
  'direct',
  'invitation',
  'oauth_google',
  'oauth_github',
  'oauth_microsoft',
  'sso_jit',
  'scim',
  'magic_link',
] as const;
export type SignupSource = (typeof SIGNUP_SOURCES)[number];
export const signupSource = pgEnum('user_account_signup_source', SIGNUP_SOURCES);

export const DATE_FORMATS = ['locale', 'iso', 'us', 'eu'] as const;
export const dateFormat = pgEnum('user_account_date_format', DATE_FORMATS);

export const NUMBERING_SYSTEMS = ['locale_default', 'latn'] as const;
export const numberingSystem = pgEnum('user_account_numbering_system', NUMBERING_SYSTEMS);

/** F01 §5.1. The password hash is not here: it is the `credential` row of `user_identity` (06 §5.3). */
export const userAccount = pgTable(
  'user_account',
  {
    id: std.id,
    email: citext('email').notNull(),
    email_verified_at: verifiedAt('email_verified_at'),
    full_name: text('full_name'),
    phone: text('phone'),
    avatar_url: text('avatar_url'),
    avatar_storage_key: text('avatar_storage_key'),
    locale: text('locale').notNull().default('en'),
    dashboard_language: text('dashboard_language').notNull().default('en'),
    show_test_languages: boolean('show_test_languages').notNull().default(false),
    numbering_system: numberingSystem('numbering_system').notNull().default('locale_default'),
    timezone: text('timezone').notNull().default('UTC'),
    date_format: dateFormat('date_format').notNull().default('locale'),
    status: userStatus('status').notNull().default('pending_verification'),
    status_reason: text('status_reason'),
    disabled_at: timestamptz('disabled_at'),
    password_set_at: timestamptz('password_set_at'),
    /** Previous argon2id hashes for the no-reuse rule (BR-F01-10), newest last, at most 5. */
    password_history: text('password_history')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    password_breach_checked_at: timestamptz('password_breach_checked_at'),
    must_change_password: boolean('must_change_password').notNull().default(false),
    mfa_enabled: boolean('mfa_enabled').notNull().default(false),
    /** FK to user_mfa_factor.id ON DELETE SET NULL (migration 0041). */
    mfa_default_factor_id: uuid('mfa_default_factor_id'),
    failed_login_count: integer('failed_login_count').notNull().default(0),
    locked_until: timestamptz('locked_until'),
    last_login_at: timestamptz('last_login_at'),
    last_login_ip: inet('last_login_ip'),
    last_active_at: timestamptz('last_active_at'),
    platform_role: platformRole('platform_role').notNull().default('none'),
    terms_accepted_at: timestamptz('terms_accepted_at'),
    terms_version: text('terms_version'),
    marketing_opt_in: boolean('marketing_opt_in').notNull().default(false),
    onboarding_completed_at: timestamptz('onboarding_completed_at'),
    signup_source: signupSource('signup_source').notNull().default('direct'),
    deletion_requested_at: timestamptz('deletion_requested_at'),
    deleted_at: timestamptz('deleted_at'),
    private_metadata: std.private_metadata,
    created_at: std.created_at,
    updated_at: std.updated_at,
    created_by_type: std.created_by_type,
    created_by_id: std.created_by_id,
    updated_by_type: std.updated_by_type,
    updated_by_id: std.updated_by_id,
    version: std.version,
  },
  (t) => [
    uniqueIndex('ux_user_account_email')
      .on(t.email)
      .where(sql`${t.status} <> 'deleted'`),
    index('ix_user_account_status').on(t.status),
    index('ix_user_account_deletion')
      .on(t.deletion_requested_at)
      .where(sql`${t.deletion_requested_at} IS NOT NULL`),
    index('ix_user_account_platform_role')
      .on(t.platform_role)
      .where(sql`${t.platform_role} <> 'none'`),
  ],
);

export const IDENTITY_PROVIDERS = [
  'credential',
  'google',
  'github',
  'microsoft',
  'saml',
  'oidc',
] as const;
export type IdentityProvider = (typeof IDENTITY_PROVIDERS)[number];
export const identityProvider = pgEnum('user_identity_provider', IDENTITY_PROVIDERS);

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * F01 §5.2, Better Auth's `account` model (06 §5.3): federated identities and one `credential` row
 * per user with a password, which carries the hash. Provider tokens are never stored.
 */
export const userIdentity = pgTable(
  'user_identity',
  {
    id: std.id,
    user_account_id: uuid('user_account_id')
      .notNull()
      .references(() => userAccount.id, { onDelete: 'cascade' }),
    provider: identityProvider('provider').notNull(),
    /** FK to sso_connection.id ON DELETE CASCADE, added by F01.8. Required iff provider is saml or oidc. */
    sso_connection_id: uuid('sso_connection_id'),
    /** For `credential` rows, the user id (Better Auth's convention). */
    provider_subject: text('provider_subject').notNull(),
    provider_email: citext('provider_email'),
    provider_email_verified: boolean('provider_email_verified').notNull().default(false),
    /** argon2id PHC string; only on `credential` rows. */
    password_hash: text('password_hash'),
    profile: jsonb('profile').$type<Record<string, unknown>>().notNull().default({}),
    scim_external_id: text('scim_external_id'),
    last_used_at: timestamptz('last_used_at'),
    created_at: std.created_at,
    updated_at: std.updated_at,
    created_by_type: std.created_by_type,
    created_by_id: std.created_by_id,
    updated_by_type: std.updated_by_type,
    updated_by_id: std.updated_by_id,
    version: std.version,
  },
  (t) => [
    uniqueIndex('ux_user_identity_subject').on(
      t.provider,
      sql`coalesce(${t.sso_connection_id}, ${sql.raw(`'${NIL_UUID}'::uuid`)})`,
      t.provider_subject,
    ),
    index('ix_user_identity_user').on(t.user_account_id),
    uniqueIndex('ux_user_identity_user_provider')
      .on(t.user_account_id, t.provider)
      .where(sql`${t.provider} IN ('credential', 'google', 'github', 'microsoft')`),
    uniqueIndex('ux_user_identity_user_connection')
      .on(t.user_account_id, t.sso_connection_id)
      .where(sql`${t.sso_connection_id} IS NOT NULL`),
  ],
);

export const SESSION_STATUSES = ['mfa_pending', 'active', 'revoked', 'expired'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];
export const sessionStatus = pgEnum('user_session_status', SESSION_STATUSES);

export const SESSION_AUTH_METHODS = [
  'password',
  'magic_link',
  'oauth_google',
  'oauth_github',
  'oauth_microsoft',
  'saml',
  'oidc',
  'passkey',
  'invitation_signup',
  'impersonation',
] as const;
export type SessionAuthMethod = (typeof SESSION_AUTH_METHODS)[number];
export const sessionAuthMethod = pgEnum('user_session_auth_method', SESSION_AUTH_METHODS);

export const MFA_METHODS = ['totp', 'webauthn', 'recovery_code', 'sms', 'idp', 'passkey'] as const;
export const mfaMethod = pgEnum('user_session_mfa_method', MFA_METHODS);

export const UA_DEVICE_TYPES = ['desktop', 'mobile', 'tablet', 'cli', 'unknown'] as const;
export const uaDeviceType = pgEnum('user_session_ua_device_type', UA_DEVICE_TYPES);

export const SESSION_REVOKED_REASONS = [
  'user_signout',
  'user_revoked',
  'revoke_all',
  'password_changed',
  'mfa_reset',
  'admin_revoked',
  'org_policy',
  'account_disabled',
  'account_deleted',
  'grant_revoked',
  'grant_expired',
  'scim_deprovisioned',
  'evicted',
] as const;
export type SessionRevokedReason = (typeof SESSION_REVOKED_REASONS)[number];
export const sessionRevokedReason = pgEnum('user_session_revoked_reason', SESSION_REVOKED_REASONS);

/**
 * F01 §5.3, Better Auth's `session` model (06 §5.3). Better Auth's `expiresAt` is our absolute
 * `expires_at`; the idle timeout is ours (`last_refreshed_at` + `idle_timeout_minutes`, BR-F01-40),
 * because it differs per session and per organization. The token is stored as generated (06 AT-02).
 */
export const userSession = pgTable(
  'user_session',
  {
    id: std.id,
    user_account_id: uuid('user_account_id')
      .notNull()
      .references(() => userAccount.id, { onDelete: 'cascade' }),
    status: sessionStatus('status').notNull().default('active'),
    token: text('token').notNull(),
    auth_method: sessionAuthMethod('auth_method').notNull(),
    /** FK to sso_connection.id ON DELETE SET NULL, added by F01.8. */
    sso_connection_id: uuid('sso_connection_id'),
    aal: smallint('aal').notNull().default(1),
    mfa_verified_at: timestamptz('mfa_verified_at'),
    mfa_method: mfaMethod('mfa_method'),
    authenticated_at: timestamptz('authenticated_at').notNull().defaultNow(),
    reauthenticated_at: timestamptz('reauthenticated_at'),
    last_refreshed_at: timestamptz('last_refreshed_at').notNull().defaultNow(),
    idle_timeout_minutes: integer('idle_timeout_minutes').notNull().default(720),
    /** `authenticated_at` + the absolute lifetime. */
    expires_at: timestamptz('expires_at').notNull(),
    is_remembered: boolean('is_remembered').notNull().default(true),
    device_id: uuid('device_id').notNull(),
    device_name: text('device_name'),
    user_agent: text('user_agent'),
    ua_browser: text('ua_browser'),
    ua_os: text('ua_os'),
    ua_device_type: uaDeviceType('ua_device_type').notNull().default('unknown'),
    created_ip: inet('created_ip').notNull(),
    last_ip: inet('last_ip').notNull(),
    last_country: char('last_country', { length: 2 }),
    last_city: text('last_city'),
    last_active_at: timestamptz('last_active_at').notNull().defaultNow(),
    /** FK to organization.id ON DELETE SET NULL, added by F02.1. */
    active_organization_id: uuid('active_organization_id'),
    /** FK to user_account.id; set for impersonation sessions (F01.12). */
    impersonator_user_id: uuid('impersonator_user_id'),
    /** FK to support_access_grant.id, added by F01.12. */
    support_access_grant_id: uuid('support_access_grant_id'),
    revoked_at: timestamptz('revoked_at'),
    revoked_reason: sessionRevokedReason('revoked_reason'),
    revoked_by_type: text('revoked_by_type').$type<ActorType>(),
    revoked_by_id: uuid('revoked_by_id'),
    created_at: std.created_at,
    updated_at: std.updated_at,
  },
  (t) => [
    index('ix_user_session_user_status').on(
      t.user_account_id,
      t.status,
      sql`${t.last_active_at} DESC`,
    ),
    uniqueIndex('ux_user_session_token').on(t.token),
    index('ix_user_session_device').on(t.user_account_id, t.device_id),
    index('ix_user_session_grant')
      .on(t.support_access_grant_id)
      .where(sql`${t.support_access_grant_id} IS NOT NULL`),
    index('ix_user_session_expiry').on(t.status, t.expires_at),
  ],
);

export const MFA_FACTOR_TYPES = ['totp', 'webauthn', 'sms'] as const;
export const mfaFactorType = pgEnum('user_mfa_factor_type', MFA_FACTOR_TYPES);
export const MFA_FACTOR_STATUSES = ['pending', 'active', 'disabled'] as const;
export const mfaFactorStatus = pgEnum('user_mfa_factor_status', MFA_FACTOR_STATUSES);
export const TOTP_ALGORITHMS = ['sha1', 'sha256'] as const;
export const totpAlgorithm = pgEnum('user_mfa_factor_totp_algorithm', TOTP_ALGORITHMS);

/**
 * F01 §5.4: a second factor of a user: one TOTP app, up to ten WebAuthn credentials (security keys
 * and passkeys) and, when the platform enables it, one SMS number. Better Auth's two-factor plugin
 * keeps one secret per user, so verification of factors is our code (06 AT-03). The TOTP secret is
 * a `SecretVault` reference, never the secret itself.
 */
export const userMfaFactor = pgTable(
  'user_mfa_factor',
  {
    id: std.id,
    user_account_id: uuid('user_account_id')
      .notNull()
      .references(() => userAccount.id, { onDelete: 'cascade' }),
    type: mfaFactorType('type').notNull(),
    status: mfaFactorStatus('status').notNull().default('pending'),
    name: text('name').notNull(),
    totp_secret_ref: text('totp_secret_ref'),
    totp_algorithm: totpAlgorithm('totp_algorithm'),
    totp_digits: smallint('totp_digits'),
    totp_period_seconds: smallint('totp_period_seconds'),
    /** Replay protection: the last accepted time-step counter (§8.5). */
    totp_last_used_step: bigint('totp_last_used_step', { mode: 'number' }),
    webauthn_credential_id: bytea('webauthn_credential_id'),
    /** COSE key as stored by `@simplewebauthn/server` (`credential.publicKey`). */
    webauthn_public_key: bytea('webauthn_public_key'),
    webauthn_sign_count: bigint('webauthn_sign_count', { mode: 'number' }),
    webauthn_aaguid: uuid('webauthn_aaguid'),
    webauthn_transports: text('webauthn_transports').array(),
    webauthn_backup_eligible: boolean('webauthn_backup_eligible'),
    webauthn_backed_up: boolean('webauthn_backed_up'),
    /** 32 random bytes per user, the same for all of a user's credentials. */
    webauthn_user_handle: bytea('webauthn_user_handle'),
    /** A discoverable credential with user verification: it may be the primary sign-in (a passkey). */
    is_passwordless: boolean('is_passwordless').notNull().default(false),
    sms_phone: text('sms_phone'),
    last_used_at: timestamptz('last_used_at'),
    last_used_ip: inet('last_used_ip'),
    created_at: std.created_at,
    updated_at: std.updated_at,
    created_by_type: std.created_by_type,
    created_by_id: std.created_by_id,
    updated_by_type: std.updated_by_type,
    updated_by_id: std.updated_by_id,
    version: std.version,
  },
  (t) => [
    index('ix_user_mfa_factor_user').on(t.user_account_id, t.status),
    uniqueIndex('ux_user_mfa_factor_cred')
      .on(t.webauthn_credential_id)
      .where(sql`${t.webauthn_credential_id} IS NOT NULL`),
    uniqueIndex('ux_user_mfa_factor_one_totp')
      .on(t.user_account_id)
      .where(sql`${t.type} = 'totp' AND ${t.status} = 'active'`),
    uniqueIndex('ux_user_mfa_factor_one_sms')
      .on(t.user_account_id)
      .where(sql`${t.type} = 'sms' AND ${t.status} = 'active'`),
    check(
      'user_mfa_factor_shape',
      sql`(${t.type} = 'totp') = (${t.totp_secret_ref} IS NOT NULL) AND (${t.type} = 'webauthn') = (${t.webauthn_credential_id} IS NOT NULL) AND (${t.type} = 'sms') = (${t.sms_phone} IS NOT NULL)`,
    ),
  ],
);

/** F01 §5.5: one-time recovery codes. Regenerating deletes the previous batch. */
export const userRecoveryCode = pgTable(
  'user_recovery_code',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    user_account_id: uuid('user_account_id')
      .notNull()
      .references(() => userAccount.id, { onDelete: 'cascade' }),
    batch_id: uuid('batch_id').notNull(),
    /** argon2id of the normalized code. */
    code_hash: text('code_hash').notNull(),
    used_at: timestamptz('used_at'),
    used_ip: inet('used_ip'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [index('ix_user_recovery_code_user').on(t.user_account_id, t.used_at)],
);

export const USER_TOKEN_PURPOSES = [
  'email_verification',
  'password_reset',
  'magic_link',
  'email_change',
  'email_change_revert',
  'account_unlock',
  /** F01.3: the "This wasn't me" link of password and email-change emails (§9.2 `auth.report_not_me`). */
  'report_not_me',
  'account_deletion_confirm',
  'webauthn_challenge',
  'mfa_pending',
  'step_up_link',
  /** F01.6: the 6-digit code mailed for a suspicious sign-in (BR-F01-47) or an email step-up (§8.13). */
  'email_otp',
] as const;
export type UserTokenPurpose = (typeof USER_TOKEN_PURPOSES)[number];
export const userTokenPurpose = pgEnum('user_token_purpose', USER_TOKEN_PURPOSES);

/**
 * F01 §5.6: one-time tokens. The raw token only exists in the emailed link; the table holds its
 * SHA-256. F01.1 uses it for email verification. Better Auth's own `verification` model is not
 * mapped to it (see the F01 §5.6 note): our handlers issue and consume these tokens themselves.
 */
export const userToken = pgTable(
  'user_token',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    user_account_id: uuid('user_account_id').references(() => userAccount.id, {
      onDelete: 'cascade',
    }),
    purpose: userTokenPurpose('purpose').notNull(),
    token_hash: bytea('token_hash').notNull(),
    email: citext('email'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    session_id: uuid('session_id').references(() => userSession.id, { onDelete: 'cascade' }),
    requested_ip: inet('requested_ip'),
    expires_at: timestamptz('expires_at').notNull(),
    consumed_at: timestamptz('consumed_at'),
    attempts: smallint('attempts').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ux_user_token_hash').on(t.token_hash),
    index('ix_user_token_user_purpose').on(t.user_account_id, t.purpose, sql`${t.created_at} DESC`),
    index('ix_user_token_expiry').on(t.expires_at),
  ],
);

export const SECURITY_EVENT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export const securityEventSeverity = pgEnum('security_event_severity', SECURITY_EVENT_SEVERITIES);
export const SECURITY_EVENT_OUTCOMES = ['success', 'failure'] as const;
export const securityEventOutcome = pgEnum('security_event_outcome', SECURITY_EVENT_OUTCOMES);
export const SECURITY_EVENT_ACTOR_TYPES = [
  'user',
  'system',
  'platform_support',
  'scim',
  'idp',
] as const;
export const securityEventActorType = pgEnum(
  'security_event_actor_type',
  SECURITY_EVENT_ACTOR_TYPES,
);

/**
 * F01 §5.9: append-only security log, partitioned monthly by `occurred_at`. drizzle-kit cannot
 * express partitioning, so migration 0001 creates the table as `PARTITION BY RANGE` by hand
 * and the F01.13 sweeper adds and drops the monthly partitions.
 */
export const securityEvent = pgTable(
  'security_event',
  {
    id: uuid('id').$defaultFn(newId).notNull(),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
    /** No FK on purpose: events outlive the user row, which is anonymized, not deleted. */
    user_account_id: uuid('user_account_id'),
    email_attempted: citext('email_attempted'),
    organization_id: uuid('organization_id'),
    session_id: uuid('session_id'),
    type: text('type').notNull(),
    severity: securityEventSeverity('severity').notNull().default('info'),
    outcome: securityEventOutcome('outcome').notNull().default('success'),
    auth_method: text('auth_method'),
    failure_code: text('failure_code'),
    ip: inet('ip'),
    country: char('country', { length: 2 }),
    city: text('city'),
    user_agent: text('user_agent'),
    device_id: uuid('device_id'),
    actor_type: securityEventActorType('actor_type').notNull().default('user'),
    actor_id: uuid('actor_id'),
    support_access_grant_id: uuid('support_access_grant_id'),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.occurred_at] }),
    index('ix_security_event_user').on(t.user_account_id, sql`${t.occurred_at} DESC`),
    index('ix_security_event_org').on(t.organization_id, sql`${t.occurred_at} DESC`),
    index('ix_security_event_ip').on(t.ip, sql`${t.occurred_at} DESC`),
    index('ix_security_event_type').on(t.type, sql`${t.occurred_at} DESC`),
  ],
);

export type UserAccount = typeof userAccount.$inferSelect;
export type UserSession = typeof userSession.$inferSelect;
export type UserToken = typeof userToken.$inferSelect;
export type UserMfaFactor = typeof userMfaFactor.$inferSelect;
export type UserRecoveryCode = typeof userRecoveryCode.$inferSelect;
export type SecurityEventInsert = typeof securityEvent.$inferInsert;
