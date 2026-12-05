import { sql } from 'drizzle-orm';
import {
  char,
  check,
  customType,
  index,
  inet,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizationId, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';

// F02 §5.12, slice F02.10. `audit_log_entry` is class O (organization scope: a store-less entry has
// no environment) and partitioned monthly by `occurred_at`. The partitioning clause, the
// partitions, `create_audit_log_entry_partition(month)` and the append-only trigger are in
// migration 0019 (drizzle cannot express them); the columns and indexes below match it. The
// primary key contains the partition key. Entries are never updated: a trigger rejects UPDATE.

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const AUDIT_CATEGORIES = [
  'mutation',
  'sensitive_read',
  'auth',
  'access',
  'system',
  'support',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_ACTIONS = [
  'create',
  'update',
  'delete',
  'execute',
  'read',
  'login',
  'logout',
  'grant',
  'revoke',
  'export',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_OUTCOMES = ['success', 'failure', 'denied'] as const;
export const AUDIT_ACTOR_TYPES = [
  'user',
  'app',
  'api_key',
  'customer',
  'system',
  'automation',
  'platform_support',
  // 03 R-18: connector-driven writes and MCP sessions.
  'integration',
  'agent',
] as const;

export const auditLogEntry = pgTable(
  'audit_log_entry',
  {
    id: uuid('id').$defaultFn(newId).notNull(),
    organization_id: organizationId(),
    store_id: uuid('store_id'),
    environment_id: uuid('environment_id'),
    /** The region whose storage holds the entry (§8.12): the environment's, else the organization's home. Part of the chain key. */
    region_code: text('region_code').notNull(),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
    category: text('category', { enum: AUDIT_CATEGORIES }).notNull(),
    operation: text('operation').notNull(),
    action: text('action', { enum: AUDIT_ACTIONS }).notNull(),
    resource_type: text('resource_type').notNull(),
    resource_id: text('resource_id'),
    resource_display: text('resource_display'),
    parent_resource_type: text('parent_resource_type'),
    parent_resource_id: text('parent_resource_id'),
    outcome: text('outcome', { enum: AUDIT_OUTCOMES }).notNull().default('success'),
    error_code: text('error_code'),
    changes: jsonb('changes').$type<Record<string, unknown>>(),
    context: jsonb('context').$type<Record<string, unknown>>().notNull().default({}),
    actor_type: text('actor_type', { enum: AUDIT_ACTOR_TYPES }).notNull(),
    actor_id: uuid('actor_id'),
    actor_display: text('actor_display'),
    impersonator_user_id: uuid('impersonator_user_id'),
    support_access_grant_id: uuid('support_access_grant_id'),
    session_id: uuid('session_id'),
    api_key_id: uuid('api_key_id'),
    personal_access_token_id: uuid('personal_access_token_id'),
    app_id: uuid('app_id'),
    oauth_client_id: uuid('oauth_client_id'),
    mcp_session_id: uuid('mcp_session_id'),
    channel_id: uuid('channel_id'),
    ip: inet('ip'),
    user_agent: text('user_agent'),
    geo_country: char('geo_country', { length: 2 }),
    request_id: text('request_id'),
    /** SHA-256 chain per (organization, region, month) for tamper evidence (§8.12); null for the first entry of a chain. */
    hash_prev: bytea('hash_prev'),
    hash: bytea('hash').notNull(),
  },
  (t) => [
    tenantIsolation('organization'),
    primaryKey({ columns: [t.id, t.occurred_at] }),
    index('ix_audit_org_time').on(t.organization_id, sql`${t.occurred_at} DESC`),
    index('ix_audit_env_time').on(t.organization_id, t.environment_id, sql`${t.occurred_at} DESC`),
    index('ix_audit_actor').on(
      t.organization_id,
      t.actor_type,
      t.actor_id,
      sql`${t.occurred_at} DESC`,
    ),
    index('ix_audit_resource').on(
      t.organization_id,
      t.resource_type,
      t.resource_id,
      sql`${t.occurred_at} DESC`,
    ),
    index('ix_audit_operation').on(t.organization_id, t.operation, sql`${t.occurred_at} DESC`),
    index('ix_audit_impersonator')
      .on(t.organization_id, t.impersonator_user_id)
      .where(sql`${t.impersonator_user_id} is not null`),
    index('ix_audit_chain').on(
      t.organization_id,
      t.region_code,
      sql`${t.occurred_at} DESC`,
      sql`${t.id} DESC`,
    ),
    check(
      'audit_log_entry_display_length',
      sql`char_length(${t.resource_display}) <= 256 and char_length(${t.actor_display}) <= 256`,
    ),
    check('audit_log_entry_user_agent_length', sql`char_length(${t.user_agent}) <= 512`),
  ],
);

export type AuditLogEntryRow = typeof auditLogEntry.$inferSelect;
