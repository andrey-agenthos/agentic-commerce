import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  numeric,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
import { citext } from './identity.js';
import { environment } from './tenancy.js';

// F14 storefront authentication (slice F14.3): the shopper tables of 06 §6.2 under our names and
// `customer_account_settings` (F14 §5.19, auth subset). Better Auth reads and writes
// `customer_login` (its user), `customer_identity` (account) and `customer_session` (session)
// through the scoped `db` (06 AU-03). One-time tokens stay ours in `customer_token`, stored hashed,
// as F01 does with `user_token` (06 AU-05: Better Auth's `verification` model is not used).
// Passkeys (`customer_credential`) arrive with F14.4.

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/**
 * 06 §6.2 `customer_login`: the login identity of a registered account (Better Auth's user). One row
 * per registered customer, none for a guest profile (06 AU-25). `email` always equals
 * `customer.email` (AU-26); `name` is Better Auth's required user field and stays empty.
 */
export const customerLogin = pgTable(
  'customer_login',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    email: citext('email').notNull(),
    is_email_confirmed: boolean('is_email_confirmed').notNull().default(false),
    name: text('name').notNull().default(''),
    /** F20.11: a friend's referral code given at registration, used once the e-mail is proven. */
    pending_referral: jsonb('pending_referral').$type<{ code: string; channel_id: string }>(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_customer_login_email').on(t.environment_id, t.email),
    uniqueIndex('ux_customer_login_customer').on(t.environment_id, t.customer_id),
  ],
);
export type CustomerLoginRow = typeof customerLogin.$inferSelect;

export const CUSTOMER_IDENTITY_PROVIDERS = [
  'credential',
  'google',
  'apple',
  'facebook',
  'oidc',
] as const;
export const CUSTOMER_PASSWORD_ALGOS = [
  'argon2id',
  'bcrypt',
  'pbkdf2_sha256',
  'pbkdf2_sha512',
  'scrypt',
  'sha512_crypt',
] as const;

/**
 * F14 §5.4 `customer_identity` (Better Auth's account): social and OIDC identities (F14.4) and one
 * `credential` row per account with a password, which holds the hash (06 §6.2).
 */
export const customerIdentity = pgTable(
  'customer_identity',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_login_id: uuid('customer_login_id')
      .notNull()
      .references(() => customerLogin.id, { onDelete: 'cascade' }),
    /** Better Auth's `providerId`: `credential` or the social provider. */
    provider: text('provider').notNull(),
    /** The configured provider (`google`, or the slug of an OIDC provider); null on `credential`. */
    provider_key: text('provider_key'),
    /** Better Auth's `accountId`: the `sub` claim, or the login id on `credential` rows. */
    provider_subject: text('provider_subject').notNull(),
    email: citext('email'),
    email_verified: boolean('email_verified').notNull().default(false),
    profile: jsonb('profile').$type<Record<string, unknown>>().notNull().default({}),
    is_private_relay_email: boolean('is_private_relay_email').notNull().default(false),
    /** PHC string; only on `credential` rows. */
    password_hash: text('password_hash'),
    password_algo: text('password_algo'),
    password_changed_at: timestamptz('password_changed_at'),
    must_change_password: boolean('must_change_password').notNull().default(false),
    last_login_at: timestamptz('last_login_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'customer_identity_provider_valid',
      sql`${t.provider} IN ('credential','google','apple','facebook','oidc')`,
    ),
    check(
      'customer_identity_password_algo_valid',
      sql`${t.password_algo} IS NULL OR ${t.password_algo} IN ('argon2id','bcrypt','pbkdf2_sha256','pbkdf2_sha512','scrypt','sha512_crypt')`,
    ),
    uniqueIndex('ux_customer_identity_credential')
      .on(t.environment_id, t.customer_login_id)
      .where(sql`${t.provider} = 'credential'`),
    uniqueIndex('ux_customer_identity_subject')
      .on(t.environment_id, t.provider_key, t.provider_subject)
      .where(sql`${t.provider_key} IS NOT NULL`),
    uniqueIndex('ux_customer_identity_login_provider')
      .on(t.environment_id, t.customer_login_id, t.provider_key)
      .where(sql`${t.provider_key} IS NOT NULL`),
  ],
);
export type CustomerIdentityRow = typeof customerIdentity.$inferSelect;

export const CUSTOMER_SESSION_KINDS = ['standard', 'impersonation'] as const;
export type CustomerSessionKind = (typeof CUSTOMER_SESSION_KINDS)[number];
export const CUSTOMER_AUTH_METHODS = [
  'password',
  'magic_link',
  'email_otp',
  'sms_otp',
  'social',
  'passkey',
  'impersonation',
  'token_exchange',
] as const;
export type CustomerAuthMethod = (typeof CUSTOMER_AUTH_METHODS)[number];
export const CUSTOMER_SESSION_REVOKED_REASONS = [
  'logout',
  'logout_all',
  'password_changed',
  'password_reset',
  'email_changed',
  'disabled',
  'deleted',
  'staff_revoked',
  'merged',
  'expired',
  'evicted',
  'impersonation_ended',
] as const;
export type CustomerSessionRevokedReason = (typeof CUSTOMER_SESSION_REVOKED_REASONS)[number];

/**
 * F14 §5.5 `customer_session` (Better Auth's session, 06 AU-20): one opaque bearer token per row,
 * no refresh columns. `expires_at` slides, never past `absolute_expires_at` (BR-F14-24). The token
 * is stored as generated (06 AT-02, accepted for launch).
 */
export const customerSession = pgTable(
  'customer_session',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_login_id: uuid('customer_login_id')
      .notNull()
      .references(() => customerLogin.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<CustomerSessionKind>().notNull().default('standard'),
    auth_method: text('auth_method').$type<CustomerAuthMethod>().notNull(),
    identity_provider_key: text('identity_provider_key'),
    token: text('token').notNull(),
    remember_me: boolean('remember_me').notNull().default(true),
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'set null' }),
    ip_address: text('ip_address'),
    last_ip_address: text('last_ip_address'),
    user_agent: text('user_agent'),
    device_label: text('device_label'),
    last_used_at: timestamptz('last_used_at').notNull().defaultNow(),
    expires_at: timestamptz('expires_at').notNull(),
    absolute_expires_at: timestamptz('absolute_expires_at').notNull(),
    revoked_at: timestamptz('revoked_at'),
    revoked_reason: text('revoked_reason').$type<CustomerSessionRevokedReason>(),
    /** F01 `user_account.id` of the staff member (F14.8); a G table, so no foreign key. */
    impersonator_user_id: uuid('impersonator_user_id'),
    impersonation_reason: text('impersonation_reason'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('customer_session_kind_valid', sql`${t.kind} IN ('standard','impersonation')`),
    check(
      'customer_session_impersonation',
      sql`(${t.kind} = 'impersonation') = (${t.impersonator_user_id} IS NOT NULL)`,
    ),
    check('customer_session_user_agent_length', sql`char_length(${t.user_agent}) <= 512`),
    uniqueIndex('ux_customer_session_token').on(t.token),
    index('ix_customer_session_customer').on(t.environment_id, t.customer_id, t.revoked_at),
    index('ix_customer_session_expiry').on(t.expires_at),
  ],
);
export type CustomerSessionRow = typeof customerSession.$inferSelect;

export const CUSTOMER_TOKEN_KINDS = [
  'email_confirmation',
  'password_reset',
  'set_password',
  'magic_link',
  'email_otp',
  'sms_otp',
  'email_change',
  'account_deletion',
] as const;
export type CustomerTokenKind = (typeof CUSTOMER_TOKEN_KINDS)[number];

/** F14 §5.6 `customer_token`: one-time tokens and codes, single use, stored hashed (BR-F14-20). */
export const customerToken = pgTable(
  'customer_token',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<CustomerTokenKind>().notNull(),
    /** SHA-256 of the 32-byte random token (link kinds). */
    token_hash: bytea('token_hash'),
    /** HMAC-SHA256 of the code (OTP kinds, F14.4). */
    code_hash: bytea('code_hash'),
    target: citext('target').notNull(),
    new_email: citext('new_email'),
    redirect_url: text('redirect_url'),
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'set null' }),
    attempts: smallint('attempts').notNull().default(0),
    expires_at: timestamptz('expires_at').notNull(),
    consumed_at: timestamptz('consumed_at'),
    invalidated_at: timestamptz('invalidated_at'),
    requested_ip: text('requested_ip'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'customer_token_kind_valid',
      sql`${t.kind} IN ('email_confirmation','password_reset','set_password','magic_link','email_otp','sms_otp','email_change','account_deletion')`,
    ),
    check(
      'customer_token_new_email',
      sql`(${t.kind} = 'email_change') = (${t.new_email} IS NOT NULL)`,
    ),
    check('customer_token_attempts', sql`${t.attempts} BETWEEN 0 AND 5`),
    uniqueIndex('ux_customer_token_hash')
      .on(t.token_hash)
      .where(sql`${t.token_hash} IS NOT NULL`),
    index('ix_customer_token_target').on(
      t.environment_id,
      t.kind,
      t.target,
      sql`${t.created_at} DESC`,
    ),
    index('ix_customer_token_expiry').on(t.expires_at),
  ],
);
export type CustomerTokenRow = typeof customerToken.$inferSelect;

export const GUEST_CLAIM_MODES = ['on_confirmation', 'disabled'] as const;

/**
 * F14 §5.19 `customer_account_settings`, 1:1 with the environment. F14.3 holds the authentication
 * subset plus the guest-profile and deletion settings the next slices read; passwordless, social,
 * passkey, impersonation, wishlist and privacy columns come with their slices. A missing row means
 * every default (the row is written on the first update).
 */
export const customerAccountSettings = pgTable(
  'customer_account_settings',
  {
    environment_id: environmentId()
      .primaryKey()
      .references(() => environment.id, { onDelete: 'cascade' }),
    password_login_enabled: boolean('password_login_enabled').notNull().default(true),
    password_min_length: smallint('password_min_length').notNull().default(8),
    password_check_breached: boolean('password_check_breached').notNull().default(true),
    require_email_confirmation: boolean('require_email_confirmation').notNull().default(true),
    allow_login_without_confirmation: boolean('allow_login_without_confirmation')
      .notNull()
      .default(true),
    create_guest_profiles: boolean('create_guest_profiles').notNull().default(true),
    guest_claim_mode: text('guest_claim_mode').notNull().default('on_confirmation'),
    session_ttl_days: integer('session_ttl_days').notNull().default(30),
    session_absolute_days: integer('session_absolute_days').notNull().default(90),
    session_ttl_without_remember_hours: integer('session_ttl_without_remember_hours')
      .notNull()
      .default(24),
    lockout_threshold: smallint('lockout_threshold').notNull().default(10),
    lockout_minutes: smallint('lockout_minutes').notNull().default(15),
    allowed_redirect_urls: text('allowed_redirect_urls')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    account_deletion_path: text('account_deletion_path')
      .notNull()
      .default('/account/delete/confirm'),
    account_deletion_grace_days: smallint('account_deletion_grace_days').notNull().default(14),
    /** F14.10: how long an export can be downloaded (F09 links live at most 7 days). */
    gdpr_export_link_ttl_days: smallint('gdpr_export_link_ttl_days').notNull().default(7),
    max_wishlists_per_customer: smallint('max_wishlists_per_customer').notNull().default(20),
    anonymous_wishlist_ttl_days: smallint('anonymous_wishlist_ttl_days').notNull().default(90),
    price_drop_threshold_percent: numeric('price_drop_threshold_percent', {
      precision: 7,
      scale: 4,
    })
      .notNull()
      .default('5.0000'),
    price_drop_cooldown_days: smallint('price_drop_cooldown_days').notNull().default(7),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type'),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    check('cas_password_min_length', sql`${t.password_min_length} BETWEEN 8 AND 64`),
    check(
      'cas_guest_claim_mode_valid',
      sql`${t.guest_claim_mode} IN ('on_confirmation','disabled')`,
    ),
    check('cas_session_ttl_days', sql`${t.session_ttl_days} BETWEEN 1 AND 90`),
    check('cas_max_wishlists', sql`${t.max_wishlists_per_customer} BETWEEN 1 AND 100`),
    check('cas_anonymous_wishlist_ttl', sql`${t.anonymous_wishlist_ttl_days} BETWEEN 1 AND 365`),
    check('cas_price_drop_threshold', sql`${t.price_drop_threshold_percent} BETWEEN 0.5 AND 90`),
    check('cas_price_drop_cooldown', sql`${t.price_drop_cooldown_days} BETWEEN 1 AND 90`),
    check(
      'cas_session_absolute_days',
      sql`${t.session_absolute_days} >= ${t.session_ttl_days} AND ${t.session_absolute_days} <= 365`,
    ),
    check(
      'cas_session_ttl_without_remember',
      sql`${t.session_ttl_without_remember_hours} BETWEEN 1 AND 168`,
    ),
    check('cas_lockout_threshold', sql`${t.lockout_threshold} BETWEEN 3 AND 50`),
    check('cas_lockout_minutes', sql`${t.lockout_minutes} BETWEEN 1 AND 1440`),
    check('cas_redirect_urls_limit', sql`cardinality(${t.allowed_redirect_urls}) <= 50`),
    check('cas_gdpr_export_ttl', sql`${t.gdpr_export_link_ttl_days} BETWEEN 1 AND 7`),
    check('cas_deletion_grace_days', sql`${t.account_deletion_grace_days} BETWEEN 0 AND 90`),
  ],
);
export type CustomerAccountSettingsRow = typeof customerAccountSettings.$inferSelect;
