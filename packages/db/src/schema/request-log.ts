// F04 §5.18 `api_request_log` (slice F04.23). One writer: the T1-G track. An O/E table like
// `mcp_session`: `environment_id` is NULL for organization-level calls, so isolation is by
// organization and every query filters the environment itself. A plain table with a retention
// purge (`purgeRequestLogs`), not daily partitions; see the F04.23 implementation notes.
import {
  boolean,
  index,
  inet,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizationId, tenantIsolation, timestamptz } from '../columns.js';

export const REQUEST_LOG_SURFACES = ['admin', 'storefront', 'mcp', 'oauth', 'org'] as const;
export const REQUEST_LOG_CREDENTIAL_TYPES = [
  'session',
  'org_secret',
  'secret',
  'publishable',
  'restricted',
  'pat',
  'app_token',
  'app_user_token',
  'oauth',
  'customer',
  'anonymous',
] as const;
export const REQUEST_LOG_SAMPLED_REASONS = [
  'error',
  'mutation',
  'sampled',
  'debug',
  'slow',
] as const;

export const apiRequestLog = pgTable(
  'api_request_log',
  {
    /** The request id: `req_…` is its public form. */
    id: uuid('id').primaryKey(),
    organization_id: organizationId(),
    environment_id: uuid('environment_id'),
    surface: text('surface', { enum: REQUEST_LOG_SURFACES }).notNull(),
    operation: text('operation'),
    http_method: text('http_method').notNull(),
    path: text('path').notNull(),
    api_version: text('api_version'),
    status_code: smallint('status_code').notNull(),
    error_code: text('error_code'),
    duration_ms: integer('duration_ms').notNull(),
    query_cost: integer('query_cost'),
    rate_limited: boolean('rate_limited').notNull().default(false),
    credential_type: text('credential_type', { enum: REQUEST_LOG_CREDENTIAL_TYPES }).notNull(),
    credential_id: uuid('credential_id'),
    user_account_id: uuid('user_account_id'),
    app_id: uuid('app_id'),
    mcp_session_id: uuid('mcp_session_id'),
    channel_id: uuid('channel_id'),
    client_request_id: text('client_request_id'),
    idempotency_key: text('idempotency_key'),
    ip: inet('ip'),
    user_agent: text('user_agent'),
    origin: text('origin'),
    request_body: jsonb('request_body'),
    response_body: jsonb('response_body'),
    sampled_reason: text('sampled_reason', { enum: REQUEST_LOG_SAMPLED_REASONS }).notNull(),
    started_at: timestamptz('started_at').notNull(),
  },
  (t) => [
    tenantIsolation('organization'),
    index('api_request_log_env_started_idx').on(t.environment_id, t.started_at.desc()),
    index('api_request_log_status_idx').on(t.environment_id, t.status_code, t.started_at.desc()),
    index('api_request_log_credential_idx').on(
      t.environment_id,
      t.credential_id,
      t.started_at.desc(),
    ),
    index('api_request_log_operation_idx').on(t.environment_id, t.operation, t.started_at.desc()),
    index('api_request_log_client_request_idx').on(t.client_request_id),
    index('api_request_log_org_started_idx').on(t.organization_id, t.started_at),
  ],
);
