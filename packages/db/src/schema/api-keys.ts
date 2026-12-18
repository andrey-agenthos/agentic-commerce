// F04.2 environment API keys (F04 §5.1). One writer: the T0-A track.
// Organization, store, environment and channel tables belong to F02 and F05 and do not exist yet,
// so the foreign keys of §5.1 to them are added by those slices. `rotated_*` references stay plain
// uuids too: rotation arrives with F04.3.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  cidr,
  customType,
  index,
  inet,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizationId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';
import { userAccount } from './identity.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const API_KEY_KINDS = ['org_secret', 'secret', 'publishable', 'restricted'] as const;
export type ApiKeyKind = (typeof API_KEY_KINDS)[number];
export const API_KEY_MODES = ['live', 'test'] as const;
export const API_KEY_STATUSES = ['active', 'rolling_expiry', 'expired', 'revoked'] as const;
export const API_KEY_REVOKE_REASONS = [
  'manual',
  'rotation',
  'leaked',
  'expired',
  'owner_removed',
  'environment_deleted',
] as const;
export const API_KEY_PREFIXES = [
  'osk_',
  'sk_live_',
  'sk_test_',
  'pk_live_',
  'pk_test_',
  'rk_live_',
  'rk_test_',
] as const;

/**
 * An O/E table: `environment_id` is NULL for organization keys, so isolation is by organization
 * (TN-04) and repositories filter the environment themselves, as for `idempotency_record`.
 * `secret_hash` is the only way a secret key is found; the token itself is never stored.
 */
export const apiKey = pgTable(
  'api_key',
  {
    ...standardColumns(),
    organization_id: organizationId(),
    store_id: uuid('store_id'),
    environment_id: uuid('environment_id'),
    kind: text('kind', { enum: API_KEY_KINDS }).notNull(),
    mode: text('mode', { enum: API_KEY_MODES }),
    name: text('name').notNull(),
    description: text('description'),
    token_prefix: text('token_prefix', { enum: API_KEY_PREFIXES }).notNull(),
    token_hint: text('token_hint').notNull(),
    secret_hash: bytea('secret_hash'),
    hash_key_id: text('hash_key_id'),
    publishable_token: text('publishable_token'),
    permissions: text('permissions').array(),
    channel_ids: uuid('channel_ids').array(),
    default_channel_id: uuid('default_channel_id'),
    allowed_origins: text('allowed_origins').array(),
    ip_allowlist: cidr('ip_allowlist').array(),
    /** F04 BR-F04-10b: rate of the server bucket of a secret or restricted key; NULL = the plan rate. */
    server_rate_per_second: integer('server_rate_per_second'),
    environment_ids: uuid('environment_ids').array(),
    env_permissions: text('env_permissions').array(),
    api_version: text('api_version'),
    status: text('status', { enum: API_KEY_STATUSES }).notNull().default('active'),
    expires_at: timestamptz('expires_at'),
    rotated_from_id: uuid('rotated_from_id'),
    rotated_to_id: uuid('rotated_to_id'),
    overlap_ends_at: timestamptz('overlap_ends_at'),
    last_used_at: timestamptz('last_used_at'),
    last_used_ip: inet('last_used_ip'),
    last_used_user_agent: text('last_used_user_agent'),
    expiry_notified_at: timestamptz('expiry_notified_at'),
    revoked_at: timestamptz('revoked_at'),
    revoked_by_type: text('revoked_by_type'),
    revoked_by_id: uuid('revoked_by_id'),
    revoke_reason: text('revoke_reason', { enum: API_KEY_REVOKE_REASONS }),
  },
  (t) => [
    tenantIsolation('organization'),
    check(
      'api_key_kind_environment',
      sql`(${t.kind} = 'org_secret') = (${t.environment_id} IS NULL)`,
    ),
    check(
      'api_key_secret_or_publishable',
      sql`(${t.kind} = 'publishable') = (${t.publishable_token} IS NOT NULL) AND (${t.kind} = 'publishable') = (${t.secret_hash} IS NULL)`,
    ),
    check('api_key_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('api_key_description_length', sql`char_length(${t.description}) <= 500`),
    check('api_key_ip_allowlist_size', sql`cardinality(${t.ip_allowlist}) <= 50`),
    check('api_key_server_rate_range', sql`${t.server_rate_per_second} BETWEEN 1 AND 10000`),
    check('api_key_allowed_origins_size', sql`cardinality(${t.allowed_origins}) <= 50`),
    uniqueIndex('api_key_secret_hash_uq')
      .on(t.secret_hash)
      .where(sql`${t.secret_hash} IS NOT NULL`),
    uniqueIndex('api_key_publishable_token_uq')
      .on(t.publishable_token)
      .where(sql`${t.publishable_token} IS NOT NULL`),
    uniqueIndex('api_key_name_uq')
      .on(
        t.organization_id,
        sql`coalesce(${t.environment_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        t.name,
      )
      .where(sql`${t.status} <> 'revoked'`),
    index('api_key_org_env_status_idx').on(t.organization_id, t.environment_id, t.status),
    index('api_key_env_kind_status_idx').on(t.environment_id, t.kind, t.status),
    index('api_key_expiry_scan_idx')
      .on(t.expires_at)
      .where(sql`${t.status} IN ('active', 'rolling_expiry')`),
  ],
);

export const PAT_PURPOSES = ['cli', 'mcp', 'ci', 'other'] as const;
export const PAT_STATUSES = ['active', 'expired', 'revoked'] as const;
export const PAT_REVOKE_REASONS = [
  'manual',
  'expired',
  'leaked',
  'user_removed',
  'org_policy',
] as const;

/**
 * F04 §5.2 (F04.4). A global (G) table: a token belongs to a user, who may belong to several
 * organizations, so there is no tenant column and no RLS (06 §2.2). Which organizations it works
 * in is decided at use time from the user's memberships and `organization_ids`.
 */
export const personalAccessToken = pgTable(
  'personal_access_token',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    user_account_id: uuid('user_account_id')
      .notNull()
      .references(() => userAccount.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    token_prefix: text('token_prefix').notNull().default('upt_'),
    token_hint: text('token_hint').notNull(),
    secret_hash: bytea('secret_hash').notNull(),
    hash_key_id: text('hash_key_id').notNull(),
    organization_ids: uuid('organization_ids').array(),
    environment_ids: uuid('environment_ids').array(),
    permissions: text('permissions').array(),
    read_only: boolean('read_only').notNull().default(false),
    purpose: text('purpose', { enum: PAT_PURPOSES }).notNull().default('other'),
    status: text('status', { enum: PAT_STATUSES }).notNull().default('active'),
    expires_at: timestamptz('expires_at').notNull(),
    last_used_at: timestamptz('last_used_at'),
    last_used_ip: inet('last_used_ip'),
    revoked_at: timestamptz('revoked_at'),
    revoke_reason: text('revoke_reason', { enum: PAT_REVOKE_REASONS }),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('personal_access_token_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check(
      'personal_access_token_lifetime',
      sql`${t.expires_at} <= ${t.created_at} + interval '365 days'`,
    ),
    uniqueIndex('personal_access_token_secret_hash_uq').on(t.secret_hash),
    uniqueIndex('personal_access_token_name_uq')
      .on(t.user_account_id, t.name)
      .where(sql`${t.status} = 'active'`),
    index('personal_access_token_user_status_idx').on(t.user_account_id, t.status),
    index('personal_access_token_expiry_idx')
      .on(t.expires_at)
      .where(sql`${t.status} = 'active'`),
  ],
);
