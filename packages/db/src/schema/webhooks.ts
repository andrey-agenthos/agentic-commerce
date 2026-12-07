// F04.9/F04.10 async webhooks (F04 §5.9–5.12, §5.22). One writer: the T1-G track.
// Differences from the spec tables: `webhook_delivery` and `webhook_delivery_attempt` are plain
// tables, not monthly partitions, until the retention purge (F04.23) needs them; `app_id` is a plain
// uuid until F04.20 creates `app`; `secret_ref` holds the signing secret encrypted by the
// SecretVault of `@commerce/events` (`enc:v1:…`) until a KMS-backed secret store exists.
import { sql } from 'drizzle-orm';
import {
  boolean,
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
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';

export const WEBHOOK_KINDS = ['async', 'sync'] as const;
export const WEBHOOK_PAYLOAD_MODES = ['full', 'thin'] as const;
export const WEBHOOK_ENDPOINT_STATUSES = ['active', 'paused', 'disabled'] as const;
export const WEBHOOK_DISABLED_REASONS = [
  'manual',
  'auto_failure',
  'gone_410',
  'app_inactive',
  'ssrf_blocked',
] as const;
export const WEBHOOK_CIRCUIT_STATES = ['closed', 'open', 'half_open'] as const;

export const webhookEndpoint = pgTable(
  'webhook_endpoint',
  {
    ...standardColumns(),
    environment_id: environmentId(),
    app_id: uuid('app_id'),
    name: text('name').notNull(),
    description: text('description'),
    kind: text('kind', { enum: WEBHOOK_KINDS }).notNull().default('async'),
    target_url: text('target_url').notNull(),
    secret_ref: text('secret_ref').notNull(),
    secret_hint: text('secret_hint').notNull(),
    previous_secret_ref: text('previous_secret_ref'),
    previous_secret_expires_at: timestamptz('previous_secret_expires_at'),
    api_version: text('api_version'),
    payload_mode: text('payload_mode', { enum: WEBHOOK_PAYLOAD_MODES }).notNull().default('full'),
    fields: text('fields').array(),
    custom_headers_ref: text('custom_headers_ref'),
    custom_header_names: text('custom_header_names').array(),
    status: text('status', { enum: WEBHOOK_ENDPOINT_STATUSES }).notNull().default('active'),
    disabled_reason: text('disabled_reason', { enum: WEBHOOK_DISABLED_REASONS }),
    disabled_at: timestamptz('disabled_at'),
    strict_ordering: boolean('strict_ordering').notNull().default(false),
    max_concurrency: integer('max_concurrency').notNull().default(10),
    timeout_ms: integer('timeout_ms').notNull().default(15000),
    consecutive_failures: integer('consecutive_failures').notNull().default(0),
    failing_since: timestamptz('failing_since'),
    last_success_at: timestamptz('last_success_at'),
    last_failure_at: timestamptz('last_failure_at'),
    failure_notified_level: smallint('failure_notified_level').notNull().default(0),
    ssrf_block_streak: smallint('ssrf_block_streak').notNull().default(0),
    circuit_state: text('circuit_state', { enum: WEBHOOK_CIRCUIT_STATES })
      .notNull()
      .default('closed'),
    circuit_opened_at: timestamptz('circuit_opened_at'),
    // Soft delete: deliveries keep their endpoint (§5.11), so a deleted endpoint stays as a row.
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('webhook_endpoint_status_idx').on(t.environment_id, t.status, t.kind),
    index('webhook_endpoint_app_idx').on(t.environment_id, t.app_id),
  ],
);

export const webhookSubscription = pgTable(
  'webhook_subscription',
  {
    environment_id: environmentId(),
    webhook_endpoint_id: uuid('webhook_endpoint_id')
      .notNull()
      .references(() => webhookEndpoint.id, { onDelete: 'cascade' }),
    event_type: text('event_type').notNull(),
    filter: jsonb('filter').$type<Record<string, unknown>>(),
    priority: integer('priority').notNull().default(0),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.webhook_endpoint_id, t.event_type] }),
    index('webhook_subscription_type_idx').on(t.environment_id, t.event_type),
  ],
);

export const WEBHOOK_DELIVERY_KINDS = ['event', 'sync_call', 'test', 'replay'] as const;
export const WEBHOOK_DELIVERY_STATUSES = [
  'pending',
  'in_flight',
  'retrying',
  'succeeded',
  'failed',
  'discarded',
  'blocked',
] as const;
export const WEBHOOK_ERROR_KINDS = [
  'timeout',
  'connection',
  'dns',
  'tls',
  'ssrf_blocked',
  'http_status',
  'invalid_response',
  'payload_too_large',
] as const;

export const webhookReplayJob = pgTable(
  'webhook_replay_job',
  {
    ...standardColumns(),
    environment_id: environmentId(),
    webhook_endpoint_id: uuid('webhook_endpoint_id')
      .notNull()
      .references(() => webhookEndpoint.id, { onDelete: 'cascade' }),
    selector: jsonb('selector').$type<Record<string, unknown>>().notNull(),
    status: text('status', {
      enum: ['pending', 'running', 'completed', 'failed', 'cancelled'],
    })
      .notNull()
      .default('pending'),
    total: integer('total'),
    enqueued: integer('enqueued').notNull().default(0),
    succeeded: integer('succeeded').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    started_at: timestamptz('started_at'),
    finished_at: timestamptz('finished_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('webhook_replay_job_endpoint_idx').on(t.environment_id, t.webhook_endpoint_id),
  ],
);

export const webhookDelivery = pgTable(
  'webhook_delivery',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId(),
    webhook_endpoint_id: uuid('webhook_endpoint_id')
      .notNull()
      .references(() => webhookEndpoint.id),
    kind: text('kind', { enum: WEBHOOK_DELIVERY_KINDS }).notNull(),
    domain_event_id: uuid('domain_event_id'),
    event_type: text('event_type').notNull(),
    subject_type: text('subject_type'),
    subject_id: uuid('subject_id'),
    subject_sequence: integer('subject_sequence'),
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    payload_bytes: integer('payload_bytes').notNull(),
    status: text('status', { enum: WEBHOOK_DELIVERY_STATUSES }).notNull().default('pending'),
    status_note: text('status_note'),
    attempt_count: smallint('attempt_count').notNull().default(0),
    next_attempt_at: timestamptz('next_attempt_at'),
    first_attempted_at: timestamptz('first_attempted_at'),
    last_attempted_at: timestamptz('last_attempted_at'),
    succeeded_at: timestamptz('succeeded_at'),
    last_response_status: smallint('last_response_status'),
    last_error_kind: text('last_error_kind', { enum: WEBHOOK_ERROR_KINDS }),
    duration_ms: integer('duration_ms'),
    replay_of_delivery_id: uuid('replay_of_delivery_id'),
    replay_job_id: uuid('replay_job_id').references(() => webhookReplayJob.id),
    correlation_id: text('correlation_id'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('webhook_delivery_endpoint_idx').on(
      t.environment_id,
      t.webhook_endpoint_id,
      t.created_at,
    ),
    index('webhook_delivery_due_idx')
      .on(t.environment_id, t.status, t.next_attempt_at)
      .where(sql`${t.status} in ('pending', 'retrying')`),
    index('webhook_delivery_event_idx').on(t.environment_id, t.domain_event_id),
    index('webhook_delivery_subject_idx')
      .on(t.environment_id, t.webhook_endpoint_id, t.subject_id, t.subject_sequence)
      .where(sql`${t.status} in ('pending', 'retrying', 'blocked', 'in_flight')`),
    // Fan-out is idempotent: a consumer retry cannot create a second delivery (§8.9).
    uniqueIndex('webhook_delivery_event_once_uq')
      .on(t.webhook_endpoint_id, t.domain_event_id)
      .where(sql`${t.kind} = 'event'`),
  ],
);

export const webhookDeliveryAttempt = pgTable(
  'webhook_delivery_attempt',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId(),
    webhook_delivery_id: uuid('webhook_delivery_id')
      .notNull()
      .references(() => webhookDelivery.id),
    attempt_number: smallint('attempt_number').notNull(),
    started_at: timestamptz('started_at').notNull(),
    duration_ms: integer('duration_ms'),
    request_url: text('request_url').notNull(),
    resolved_ip: inet('resolved_ip'),
    request_headers: jsonb('request_headers').$type<Record<string, string>>().notNull(),
    response_status: smallint('response_status'),
    response_headers: jsonb('response_headers').$type<Record<string, string>>(),
    response_body: text('response_body'),
    error_kind: text('error_kind', { enum: WEBHOOK_ERROR_KINDS }),
    error_message: text('error_message'),
    next_retry_at: timestamptz('next_retry_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('webhook_delivery_attempt_idx').on(
      t.environment_id,
      t.webhook_delivery_id,
      t.attempt_number,
    ),
  ],
);
