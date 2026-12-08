// F04 §9.4.6: request logs, the event explorer and consumer status/replay (slice F04.23).
// Handlers: apps/api/src/developer-logs.
import { z } from 'zod';
import { CONSUMER_KEYS, EVENT_ACTOR_TYPES } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const RequestLogSurfaceSchema = z.enum(['admin', 'storefront', 'mcp', 'oauth', 'org']);
export const RequestLogCredentialTypeSchema = z.enum([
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
]);
export const RequestLogSampledReasonSchema = z.enum([
  'error',
  'mutation',
  'sampled',
  'debug',
  'slow',
]);

export const RequestLogSchema = z.object({
  /** `req_…`, the `X-Request-Id` the caller got. */
  id: z.string(),
  surface: RequestLogSurfaceSchema,
  operation: z.string().nullable(),
  http_method: z.string(),
  path: z.string(),
  api_version: z.string().nullable(),
  status_code: z.number().int(),
  error_code: z.string().nullable(),
  duration_ms: z.number().int(),
  query_cost: z.number().int().nullable(),
  rate_limited: z.boolean(),
  credential_type: RequestLogCredentialTypeSchema,
  credential_id: z.string().nullable(),
  user_account_id: z.string().nullable(),
  mcp_session_id: z.string().nullable(),
  channel_id: z.string().nullable(),
  client_request_id: z.string().nullable(),
  idempotency_key: z.string().nullable(),
  ip: z.string().nullable(),
  user_agent: z.string().nullable(),
  origin: z.string().nullable(),
  sampled_reason: RequestLogSampledReasonSchema,
  started_at: z.iso.datetime(),
});
export type RequestLog = z.infer<typeof RequestLogSchema>;

export const apiRequestLogList = registry.define({
  name: 'api_request_log.list',
  surface: 'admin',
  kind: 'list',
  title: 'List API request logs',
  summary:
    'Lists logged API requests of the environment, newest first: every error and mutation, slow requests and a sample of reads (§8.20).',
  input: listInput({
    status_code: z.coerce.number().int().min(100).max(599).optional(),
    error_code: z.string().max(64).optional(),
    operation: z.string().max(100).optional(),
    credential_id: z.string().optional(),
    surface: RequestLogSurfaceSchema.optional(),
    request_id: z.string().optional(),
    client_request_id: z.string().max(128).optional(),
    mcp_session_id: z.string().optional(),
    started_from: z.iso.datetime().optional(),
    started_to: z.iso.datetime().optional(),
  }),
  output: listOutput(RequestLogSchema),
  permissions: ['developer_logs:read'],
  http: { path: '/api-request-logs' },
});

export const apiRequestLogGet = registry.define({
  name: 'api_request_log.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an API request log',
  summary:
    'Reads one logged request with its bodies. Secrets were never stored; personal data is masked unless the caller holds `developer_logs:read_payloads` and `customers:read`.',
  input: z.object({ id: z.string() }),
  output: RequestLogSchema.extend({
    request_body: z.unknown().nullable(),
    response_body: z.unknown().nullable(),
  }),
  permissions: ['developer_logs:read'],
  http: { path: '/api-request-logs/{id}' },
});

export const DomainEventSchema = z.object({
  id: z.string(),
  type: z.string(),
  schema_version: z.number().int(),
  occurred_at: z.iso.datetime(),
  sequence: z.number().int().nullable(),
  actor: z.object({ type: z.enum(EVENT_ACTOR_TYPES), id: z.string().nullable() }),
  subject: z.object({ type: z.string(), id: z.string() }),
  channel_id: z.string().nullable(),
  data: z.unknown(),
  changes: z.record(z.string(), z.unknown()).nullable(),
  correlation_id: z.string().nullable(),
  is_test: z.boolean(),
  published_at: z.iso.datetime().nullable(),
});
export type DomainEventView = z.infer<typeof DomainEventSchema>;

export const domainEventList = registry.define({
  name: 'domain_event.list',
  surface: 'admin',
  kind: 'list',
  title: 'List domain events',
  summary:
    'The event explorer: events of the environment, newest first. `type` takes a trailing wildcard (`product.*`). Personal data in payloads is masked unless the caller holds `developer_logs:read_payloads`.',
  input: listInput({
    type: z
      .string()
      .max(100)
      .regex(/^[a-z_.]+(\*)?$/)
      .optional(),
    subject_id: z.string().optional(),
    actor_type: z.enum(EVENT_ACTOR_TYPES).optional(),
    actor_id: z.string().optional(),
    correlation_id: z.string().max(128).optional(),
    channel_id: z.string().optional(),
    is_test: z.coerce.boolean().optional(),
    occurred_from: z.iso.datetime().optional(),
    occurred_to: z.iso.datetime().optional(),
  }),
  output: listOutput(DomainEventSchema),
  permissions: ['developer_logs:read'],
  http: { path: '/domain-events' },
});

export const domainEventGet = registry.define({
  name: 'domain_event.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a domain event',
  summary:
    'Reads one event with what each consumer made of it (processed per its cursor) and the webhook deliveries it caused.',
  input: z.object({ id: z.string() }),
  output: DomainEventSchema.extend({
    consumers: z.array(z.object({ consumer_key: z.string(), processed: z.boolean() })),
    deliveries: z.array(z.object({ id: z.string(), endpoint_id: z.string(), status: z.string() })),
  }),
  permissions: ['developer_logs:read'],
  http: { path: '/domain-events/{id}' },
});

export const EventConsumerStatusSchema = z.enum(['active', 'paused', 'replaying', 'failing']);
export const EventConsumerSchema = z.object({
  consumer_key: z.string(),
  status: EventConsumerStatusSchema,
  last_sequence: z.number().int(),
  latest_sequence: z.number().int(),
  lag: z.number().int(),
  last_event_at: z.iso.datetime().nullable(),
  error_count: z.number().int(),
  last_error: z.string().nullable(),
  dead_letter_count: z.number().int(),
  replay_from_sequence: z.number().int().nullable(),
  replay_to_sequence: z.number().int().nullable(),
});
export type EventConsumerView = z.infer<typeof EventConsumerSchema>;

/** Consumers whose work is safe to repeat (§9.4.6); the others have effects outside the platform. */
export const REPLAYABLE_CONSUMERS = [
  'search_indexer',
  'analytics',
  'recommendations',
  'cache_purge',
  'integrations',
] as const satisfies readonly (typeof CONSUMER_KEYS)[number][];

export const eventConsumerList = registry.define({
  name: 'event_consumer.list',
  surface: 'admin',
  kind: 'list',
  title: 'List event consumers',
  summary:
    'The internal event consumers of the environment with their cursor, lag behind the latest event, status and parked (dead-letter) count.',
  input: z.object({}),
  output: z.object({ items: z.array(EventConsumerSchema) }),
  permissions: ['developer_logs:read'],
  http: { path: '/event-consumers' },
});

export const eventConsumerReplay = registry.define({
  name: 'event_consumer.replay',
  surface: 'admin',
  kind: 'action',
  title: 'Replay events to a consumer',
  summary:
    'Rewinds a consumer to the first event at or after `from` and hands it every event since again; it shows `replaying` until caught up. Only consumers whose work is safe to repeat can be replayed.',
  input: z.object({
    consumer_key: z.enum(CONSUMER_KEYS),
    from: z.iso.datetime(),
  }),
  output: EventConsumerSchema,
  permissions: ['developer_logs:replay'],
  http: { method: 'POST', path: '/event-consumers/{consumer_key}/replay' },
  mcp: { dryRun: false },
});
