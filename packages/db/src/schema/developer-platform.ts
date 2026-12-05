// F04 developer platform tables. One writer: the T0-A track.
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  index,
  inet,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, organizationId, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const IDEMPOTENCY_STATUSES = ['in_progress', 'completed'] as const;

/**
 * F04 §5.14. An O/E table: `environment_id` is NULL for organization-level operations, so the
 * table is an O table for isolation (TN-04) and every query filters the environment itself.
 * The unique index is the primary key of the spec; it uses an expression, which a Drizzle
 * primary key cannot.
 */
export const idempotencyRecord = pgTable(
  'idempotency_record',
  {
    organization_id: organizationId(),
    environment_id: uuid('environment_id'),
    credential_fingerprint: text('credential_fingerprint').notNull(),
    key: text('key').notNull(),
    operation: text('operation').notNull(),
    request_hash: bytea('request_hash').notNull(),
    status: text('status', { enum: IDEMPOTENCY_STATUSES }).notNull().default('in_progress'),
    locked_until: timestamptz('locked_until')
      .notNull()
      .default(sql`now() + interval '60 seconds'`),
    response_status: smallint('response_status'),
    response_body: bytea('response_body'),
    resource_ref: text('resource_ref'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    expires_at: timestamptz('expires_at')
      .notNull()
      .default(sql`now() + interval '24 hours'`),
  },
  (t) => [
    tenantIsolation('organization'),
    uniqueIndex('idempotency_record_pk').on(
      t.organization_id,
      sql`coalesce(${t.environment_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.credential_fingerprint,
      t.key,
    ),
    index('idempotency_record_expires_idx').on(t.expires_at),
  ],
);

export const EVENT_ACTOR_TYPES = [
  'user',
  'app',
  'api_key',
  'customer',
  'system',
  'automation',
] as const;

/**
 * F04 §5.13, the transactional outbox. Partitioned monthly by `occurred_at`: the partitioning
 * clause and the partitions are in migration 0002, which Drizzle cannot express (the columns,
 * keys and indexes below match it). `create_domain_event_partition(month)` makes a partition
 * with its own RLS policy (TN-04 checks partitions too); the worker keeps the next months ahead.
 *
 * Differences from the spec table, forced by Postgres or the relay design:
 * - `organization_id` is added, because the bus envelope carries it (01 §9.1) and a consumer
 *   opens its scope with it.
 * - `sequence` is NULL until the relay publishes the row (8.8: "assigned by relay").
 * - The unique key is `(environment_id, sequence, occurred_at)`: a unique index on a partitioned
 *   table must contain the partition key. The relay is the only writer of `sequence`.
 */
export const domainEvent = pgTable(
  'domain_event',
  {
    id: uuid('id').$defaultFn(newId).notNull(),
    organization_id: organizationId(),
    environment_id: environmentId(),
    sequence: bigint('sequence', { mode: 'number' }),
    type: text('type').notNull(),
    schema_version: smallint('schema_version').notNull().default(1),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
    recorded_at: timestamptz('recorded_at').notNull().defaultNow(),
    actor_type: text('actor_type', { enum: EVENT_ACTOR_TYPES }).notNull(),
    actor_id: uuid('actor_id'),
    actor_via: jsonb('actor_via').$type<Record<string, unknown>>(),
    subject_type: text('subject_type').notNull(),
    subject_id: uuid('subject_id').notNull(),
    subject_sequence: bigint('subject_sequence', { mode: 'number' }).notNull(),
    channel_id: uuid('channel_id'),
    data: jsonb('data').$type<unknown>().notNull(),
    changes: jsonb('changes').$type<Record<string, unknown>>(),
    correlation_id: text('correlation_id'),
    causation_id: uuid('causation_id'),
    is_test: boolean('is_test').notNull().default(false),
    published_at: timestamptz('published_at'),
    payload_bytes: integer('payload_bytes').notNull(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.id, t.occurred_at] }),
    uniqueIndex('domain_event_sequence_uq').on(t.environment_id, t.sequence, t.occurred_at),
    index('domain_event_unpublished_idx')
      .on(t.recorded_at, t.id)
      .where(sql`${t.published_at} IS NULL`),
    index('domain_event_type_idx').on(t.environment_id, t.type, t.occurred_at.desc()),
    index('domain_event_subject_idx').on(t.environment_id, t.subject_id, t.subject_sequence),
    index('domain_event_correlation_idx').on(t.environment_id, t.correlation_id),
  ],
);

/** Per-subject counter behind `subject_sequence` (8.8): its row lock orders concurrent emits. */
export const eventSubjectCounter = pgTable(
  'event_subject_counter',
  {
    environment_id: environmentId(),
    subject_id: uuid('subject_id').notNull(),
    last_sequence: bigint('last_sequence', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.subject_id] }),
  ],
);

/** Per-environment counter behind `sequence`, advanced only by the relay (8.8). */
export const eventSequenceCounter = pgTable(
  'event_sequence_counter',
  {
    environment_id: environmentId(),
    last_sequence: bigint('last_sequence', { mode: 'number' }).notNull().default(0),
  },
  (t) => [tenantIsolation('environment'), primaryKey({ columns: [t.environment_id] })],
);

export const EVENT_TYPE_STATUSES = ['active', 'deprecated', 'retired'] as const;

/** F04 §5.19 (G): the queryable projection of the event declarations, seeded at deploy. */
export const eventTypeDefinition = pgTable(
  'event_type_definition',
  {
    type: text('type').notNull(),
    schema_version: smallint('schema_version').notNull().default(1),
    emitter_module: text('emitter_module').notNull(),
    subject_type: text('subject_type').notNull(),
    description: text('description').notNull(),
    json_schema: jsonb('json_schema').$type<Record<string, unknown>>().notNull(),
    sample_payload: jsonb('sample_payload').$type<unknown>().notNull(),
    required_permission: text('required_permission').notNull(),
    contains_pii: boolean('contains_pii').notNull().default(false),
    is_webhook_subscribable: boolean('is_webhook_subscribable').notNull().default(true),
    is_channel_scoped: boolean('is_channel_scoped').notNull().default(false),
    status: text('status', { enum: EVENT_TYPE_STATUSES }).notNull().default('active'),
    introduced_in_api_version: text('introduced_in_api_version').notNull(),
    deprecated_in_api_version: text('deprecated_in_api_version'),
    sunset_on: date('sunset_on'),
    replaced_by: text('replaced_by'),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.type, t.schema_version] })],
);

export const CONSUMER_STATUSES = ['active', 'paused', 'replaying', 'failing'] as const;

/** F04 §5.20 (E): where each consumer is in each environment's event stream. */
export const eventConsumerCursor = pgTable(
  'event_consumer_cursor',
  {
    environment_id: environmentId(),
    consumer_key: text('consumer_key').notNull(),
    last_sequence: bigint('last_sequence', { mode: 'number' }).notNull().default(0),
    last_event_at: timestamptz('last_event_at'),
    status: text('status', { enum: CONSUMER_STATUSES }).notNull().default('active'),
    replay_from_sequence: bigint('replay_from_sequence', { mode: 'number' }),
    replay_to_sequence: bigint('replay_to_sequence', { mode: 'number' }),
    replay_requested_by_type: text('replay_requested_by_type'),
    replay_requested_by_id: uuid('replay_requested_by_id'),
    error_count: integer('error_count').notNull().default(0),
    last_error: text('last_error'),
    dead_letter_count: integer('dead_letter_count').notNull().default(0),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.consumer_key] }),
  ],
);

export const MCP_ENDPOINTS = ['environment', 'organization'] as const;
export const MCP_AUTH_TYPES = ['oauth', 'api_key', 'pat', 'dashboard'] as const;
export const MCP_SESSION_STATUSES = ['active', 'closed', 'expired', 'terminated'] as const;
export const MCP_END_REASONS = [
  'client_closed',
  'idle_timeout',
  'max_lifetime',
  'terminated_by_admin',
  'credential_revoked',
] as const;

/**
 * F04 §5.15 (O/E): one MCP connection. `environment_id` is NULL on the organization endpoint
 * until `environment_select`, so isolation is by organization like `api_key`. The credential
 * foreign keys of the spec are plain uuids until their tables exist (PAT F04.4, OAuth F04.12).
 */
export const mcpSession = pgTable(
  'mcp_session',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    organization_id: organizationId(),
    environment_id: uuid('environment_id'),
    endpoint: text('endpoint', { enum: MCP_ENDPOINTS }).notNull(),
    auth_type: text('auth_type', { enum: MCP_AUTH_TYPES }).notNull(),
    user_account_id: uuid('user_account_id'),
    api_key_id: uuid('api_key_id'),
    pat_id: uuid('pat_id'),
    oauth_client_id: uuid('oauth_client_id'),
    oauth_token_family_id: uuid('oauth_token_family_id'),
    client_name: text('client_name'),
    client_version: text('client_version'),
    protocol_version: text('protocol_version').notNull(),
    client_capabilities: jsonb('client_capabilities')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    toolsets: text('toolsets').array().notNull(),
    read_only: boolean('read_only').notNull().default(false),
    granted_permissions: text('granted_permissions').array().notNull(),
    narrowed_permissions: text('narrowed_permissions').array(),
    status: text('status', { enum: MCP_SESSION_STATUSES }).notNull().default('active'),
    end_reason: text('end_reason', { enum: MCP_END_REASONS }),
    tool_call_count: integer('tool_call_count').notNull().default(0),
    mutation_count: integer('mutation_count').notNull().default(0),
    error_count: integer('error_count').notNull().default(0),
    ip: inet('ip'),
    user_agent: text('user_agent'),
    started_at: timestamptz('started_at').notNull().defaultNow(),
    last_activity_at: timestamptz('last_activity_at').notNull().defaultNow(),
    ended_at: timestamptz('ended_at'),
  },
  (t) => [
    tenantIsolation('organization'),
    index('mcp_session_started_idx').on(t.organization_id, t.environment_id, t.started_at.desc()),
    index('mcp_session_status_idx').on(t.environment_id, t.status, t.last_activity_at),
    index('mcp_session_user_idx').on(t.user_account_id, t.started_at.desc()),
  ],
);

export const MCP_TOOL_KINDS = ['read', 'write', 'destructive'] as const;
export const MCP_CONFIRMATIONS = [
  'not_required',
  'requested',
  'confirmed_elicitation',
  'confirmed_token',
  'declined',
  'expired',
] as const;
export const MCP_CALL_STATUSES = [
  'success',
  'error',
  'confirmation_required',
  'denied',
  'rate_limited',
] as const;

/**
 * F04 §5.16 (O/E), partitioned monthly by `started_at`. The partitioning clause, the partitions
 * and `create_mcp_tool_call_partition(month)` are in migration 0009, which Drizzle cannot express
 * (columns and indexes below match it). The primary key contains the partition key.
 */
export const mcpToolCall = pgTable(
  'mcp_tool_call',
  {
    id: uuid('id').$defaultFn(newId).notNull(),
    organization_id: organizationId(),
    environment_id: uuid('environment_id'),
    mcp_session_id: uuid('mcp_session_id').notNull(),
    sequence: integer('sequence').notNull(),
    tool_name: text('tool_name').notNull(),
    operation_names: text('operation_names').array().notNull(),
    is_composite: boolean('is_composite').notNull().default(false),
    kind: text('kind', { enum: MCP_TOOL_KINDS }).notNull(),
    arguments: jsonb('arguments').$type<unknown>().notNull(),
    arguments_hash: bytea('arguments_hash').notNull(),
    dry_run: boolean('dry_run').notNull().default(false),
    confirmation: text('confirmation', { enum: MCP_CONFIRMATIONS })
      .notNull()
      .default('not_required'),
    status: text('status', { enum: MCP_CALL_STATUSES }).notNull(),
    error_code: text('error_code'),
    result_summary: jsonb('result_summary').$type<Record<string, unknown>>(),
    result_bytes: integer('result_bytes'),
    domain_event_count: integer('domain_event_count').notNull().default(0),
    audit_log_entry_ids: uuid('audit_log_entry_ids').array(),
    request_id: text('request_id').notNull(),
    cost_units: integer('cost_units').notNull().default(1),
    started_at: timestamptz('started_at').notNull(),
    duration_ms: integer('duration_ms'),
  },
  (t) => [
    tenantIsolation('organization'),
    primaryKey({ columns: [t.id, t.started_at] }),
    index('mcp_tool_call_started_idx').on(t.organization_id, t.environment_id, t.started_at.desc()),
    index('mcp_tool_call_session_idx').on(t.mcp_session_id, t.sequence),
    index('mcp_tool_call_tool_idx').on(t.environment_id, t.tool_name, t.started_at.desc()),
  ],
);
