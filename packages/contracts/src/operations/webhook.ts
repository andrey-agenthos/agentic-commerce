// F04 §9.4 and §9.7: webhook endpoints, deliveries and replay jobs. Handlers: apps/api/src/webhooks.
import { z } from 'zod';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const WebhookKindSchema = z.enum(['async', 'sync']);
export const WebhookEndpointStatusSchema = z.enum(['active', 'paused', 'disabled']);
export const WebhookDeliveryStatusSchema = z.enum([
  'pending',
  'in_flight',
  'retrying',
  'succeeded',
  'failed',
  'discarded',
  'blocked',
]);
export const WebhookDeliveryKindSchema = z.enum(['event', 'sync_call', 'test', 'replay']);

export const WebhookSubscriptionSchema = z.object({
  event_type: z.string().min(1).max(100),
  /** Predicate DSL (F04 §8.10), evaluated against the envelope. */
  filter: z.record(z.string(), z.unknown()).nullish(),
  priority: z.number().int().min(0).max(1000).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export const WebhookEndpointSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  kind: WebhookKindSchema,
  target_url: z.string(),
  secret_hint: z.string(),
  api_version: z.string().nullable(),
  payload_mode: z.enum(['full', 'thin']),
  fields: z.array(z.string()).nullable(),
  custom_header_names: z.array(z.string()).nullable(),
  status: WebhookEndpointStatusSchema,
  disabled_reason: z.string().nullable(),
  disabled_at: z.iso.datetime().nullable(),
  strict_ordering: z.boolean(),
  max_concurrency: z.number().int(),
  timeout_ms: z.number().int(),
  consecutive_failures: z.number().int(),
  failing_since: z.iso.datetime().nullable(),
  last_success_at: z.iso.datetime().nullable(),
  last_failure_at: z.iso.datetime().nullable(),
  subscriptions: z.array(WebhookSubscriptionSchema),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
});
export type WebhookEndpoint = z.infer<typeof WebhookEndpointSchema>;

const Config = {
  description: z.string().max(500).optional(),
  target_url: z.string().min(1).max(2048),
  api_version: z.string().max(40).optional(),
  payload_mode: z.enum(['full', 'thin']).optional(),
  fields: z.array(z.string().min(1).max(200)).max(200).nullish(),
  custom_headers: z.record(z.string(), z.string().max(1024)).nullish(),
  strict_ordering: z.boolean().optional(),
  max_concurrency: z.number().int().min(1).max(50).optional(),
  timeout_ms: z.number().int().min(1000).max(30000).optional(),
};

export const webhookEndpointList = registry.define({
  name: 'webhook_endpoint.list',
  surface: 'admin',
  kind: 'list',
  title: 'List webhook endpoints',
  summary: 'Lists the webhook endpoints of the environment.',
  input: listInput({
    status: WebhookEndpointStatusSchema.optional(),
    kind: WebhookKindSchema.optional(),
    event_type: z.string().max(100).optional(),
  }),
  output: listOutput(WebhookEndpointSchema),
  permissions: ['webhooks:read'],
});

export const webhookEndpointGet = registry.define({
  name: 'webhook_endpoint.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a webhook endpoint',
  summary: 'Reads one endpoint with its subscriptions. The secret is never returned.',
  input: z.object({ id: z.string() }),
  output: WebhookEndpointSchema,
  permissions: ['webhooks:read'],
});

export const webhookEndpointCreate = registry.define({
  name: 'webhook_endpoint.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a webhook endpoint',
  summary:
    'Creates an endpoint and its subscriptions. The signing secret (whsec_…) is returned once and stays readable with webhook_endpoint.reveal_secret.',
  input: z.object({
    name: z.string().min(1).max(100),
    kind: WebhookKindSchema.default('async'),
    subscriptions: z.array(WebhookSubscriptionSchema).min(1).max(100),
    ...Config,
  }),
  output: WebhookEndpointSchema.extend({ secret: z.string() }),
  permissions: ['webhooks:write'],
});

export const webhookEndpointUpdate = registry.define({
  name: 'webhook_endpoint.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a webhook endpoint',
  summary: 'Changes an endpoint. `subscriptions`, when given, replaces the whole set.',
  input: z.object({
    id: z.string(),
    expected_version: ExpectedVersionSchema.optional(),
    name: z.string().min(1).max(100).optional(),
    subscriptions: z.array(WebhookSubscriptionSchema).min(1).max(100).optional(),
    ...Config,
    target_url: Config.target_url.optional(),
  }),
  output: WebhookEndpointSchema,
  permissions: ['webhooks:write'],
  supportsExpectedVersion: true,
});

export const webhookEndpointDelete = registry.define({
  name: 'webhook_endpoint.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a webhook endpoint',
  summary:
    'Deletes an endpoint. Its pending deliveries are discarded; delivered ones stay in the log.',
  input: z.object({ id: z.string(), force: z.boolean().optional() }),
  output: z.object({ id: z.string() }),
  permissions: ['webhooks:delete'],
  destructive: true,
});

export const webhookEndpointPause = registry.define({
  name: 'webhook_endpoint.pause',
  surface: 'admin',
  kind: 'action',
  title: 'Pause a webhook endpoint',
  summary: 'Holds deliveries (up to 72 h) instead of sending them.',
  input: z.object({ id: z.string() }),
  output: WebhookEndpointSchema,
  permissions: ['webhooks:write'],
});

export const webhookEndpointResume = registry.define({
  name: 'webhook_endpoint.resume',
  surface: 'admin',
  kind: 'action',
  title: 'Resume a webhook endpoint',
  summary: 'Resumes a paused endpoint; the held deliveries are sent.',
  input: z.object({ id: z.string() }),
  output: WebhookEndpointSchema,
  permissions: ['webhooks:write'],
});

export const webhookEndpointReenable = registry.define({
  name: 'webhook_endpoint.reenable',
  surface: 'admin',
  kind: 'action',
  title: 'Re-enable a webhook endpoint',
  summary:
    'Re-enables a disabled endpoint. With `replay_since_disabled` (default true) a replay job re-matches the events since it was disabled.',
  input: z.object({ id: z.string(), replay_since_disabled: z.boolean().default(true) }),
  output: WebhookEndpointSchema.extend({ replay_job_id: z.string().nullable() }),
  permissions: ['webhooks:write'],
});

export const webhookEndpointRotateSecret = registry.define({
  name: 'webhook_endpoint.rotate_secret',
  surface: 'admin',
  kind: 'action',
  title: 'Rotate the signing secret',
  summary:
    'Makes a new secret current. The previous one stays valid for `overlap` (ISO 8601 duration, 0–7 days, default 24 h) and both signatures are sent.',
  input: z.object({ id: z.string(), overlap: z.string().max(20).default('PT24H') }),
  output: z.object({ secret: z.string() }),
  permissions: ['webhooks:write'],
});

export const webhookEndpointRevealSecret = registry.define({
  name: 'webhook_endpoint.reveal_secret',
  surface: 'admin',
  kind: 'action',
  title: 'Reveal the signing secret',
  summary: 'Returns the current secret (and the previous one during an overlap). Audited.',
  input: z.object({ id: z.string() }),
  output: z.object({ secret: z.string(), previous_secret: z.string().nullable() }),
  permissions: ['webhooks:write'],
});

export const webhookEndpointSendTest = registry.define({
  name: 'webhook_endpoint.send_test',
  surface: 'admin',
  kind: 'action',
  title: 'Send a test event',
  summary:
    'Sends one synthetic test event (the declared sample) to the endpoint and waits up to 30 s for the response. A test never retries and does not count towards the endpoint health.',
  input: z.object({ id: z.string(), event_type: z.string().min(1).max(100) }),
  output: z.object({
    delivery_id: z.string(),
    status: WebhookDeliveryStatusSchema,
    response_status: z.number().int().nullable(),
    duration_ms: z.number().int().nullable(),
    response_body: z.string().nullable(),
  }),
  permissions: ['webhooks:write'],
});

export const webhookSimulate = registry.define({
  name: 'webhook.simulate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Simulate a webhook',
  summary:
    'Shows what an endpoint would receive for an event type or a real event: which subscriptions match, how each filter evaluates, the shaped payload and the signature headers. Nothing is sent.',
  input: z.object({
    endpoint_id: z.string(),
    event_id: z.string().optional(),
    event_type: z.string().max(100).optional(),
  }),
  output: z.object({
    matched_subscriptions: z.array(z.string()),
    filter_results: z.array(
      z.object({
        event_type: z.string(),
        matched: z.boolean(),
        failed_conditions: z.array(z.string()),
      }),
    ),
    payload_preview: z.record(z.string(), z.unknown()),
    signature_headers_preview: z.record(z.string(), z.string()),
    payload_bytes: z.number().int(),
  }),
  permissions: ['webhooks:read'],
});

export const WebhookDeliverySchema = z.object({
  id: z.string(),
  webhook_endpoint_id: z.string(),
  kind: WebhookDeliveryKindSchema,
  domain_event_id: z.string().nullable(),
  event_type: z.string(),
  subject_id: z.string().nullable(),
  subject_sequence: z.number().int().nullable(),
  status: WebhookDeliveryStatusSchema,
  attempt_count: z.number().int(),
  next_attempt_at: z.iso.datetime().nullable(),
  last_attempted_at: z.iso.datetime().nullable(),
  succeeded_at: z.iso.datetime().nullable(),
  last_response_status: z.number().int().nullable(),
  last_error_kind: z.string().nullable(),
  duration_ms: z.number().int().nullable(),
  payload_bytes: z.number().int(),
  replay_of_delivery_id: z.string().nullable(),
  replay_job_id: z.string().nullable(),
  created_at: z.iso.datetime(),
});
export type WebhookDelivery = z.infer<typeof WebhookDeliverySchema>;

export const WebhookAttemptSchema = z.object({
  attempt_number: z.number().int(),
  started_at: z.iso.datetime(),
  duration_ms: z.number().int().nullable(),
  request_url: z.string(),
  resolved_ip: z.string().nullable(),
  request_headers: z.record(z.string(), z.string()),
  response_status: z.number().int().nullable(),
  response_headers: z.record(z.string(), z.string()).nullable(),
  response_body: z.string().nullable(),
  error_kind: z.string().nullable(),
  error_message: z.string().nullable(),
  next_retry_at: z.iso.datetime().nullable(),
});

export const webhookDeliveryList = registry.define({
  name: 'webhook_delivery.list',
  surface: 'admin',
  kind: 'list',
  title: 'List webhook deliveries',
  summary: 'Lists deliveries, newest first.',
  input: listInput({
    endpoint_id: z.string().optional(),
    status: WebhookDeliveryStatusSchema.optional(),
    event_type: z.string().max(100).optional(),
    subject_id: z.string().optional(),
    kind: WebhookDeliveryKindSchema.optional(),
    created_from: z.iso.datetime().optional(),
    created_to: z.iso.datetime().optional(),
  }),
  output: listOutput(WebhookDeliverySchema),
  permissions: ['webhooks:read'],
});

export const webhookDeliveryGet = registry.define({
  name: 'webhook_delivery.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a webhook delivery',
  summary: 'Reads a delivery with its attempts and the body sent.',
  input: z.object({ id: z.string() }),
  output: WebhookDeliverySchema.extend({
    attempts: z.array(WebhookAttemptSchema),
    payload: z.record(z.string(), z.unknown()).nullable(),
  }),
  permissions: ['webhooks:read'],
});

export const webhookDeliveryRetry = registry.define({
  name: 'webhook_delivery.retry',
  surface: 'admin',
  kind: 'action',
  title: 'Retry a webhook delivery',
  summary:
    'Creates a replay of a finished delivery (the original stays as it is). A delivery still pending or in flight cannot be retried.',
  input: z.object({ id: z.string() }),
  output: WebhookDeliverySchema,
  permissions: ['webhooks:replay'],
});

export const ReplaySelectorSchema = z.object({
  source: z.enum(['deliveries', 'events']),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  statuses: z.array(WebhookDeliveryStatusSchema).max(7).optional(),
  event_types: z.array(z.string().max(100)).max(50).optional(),
});

export const WebhookReplayJobSchema = z.object({
  id: z.string(),
  webhook_endpoint_id: z.string(),
  selector: ReplaySelectorSchema,
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
  total: z.number().int().nullable(),
  enqueued: z.number().int(),
  succeeded: z.number().int(),
  failed: z.number().int(),
  started_at: z.iso.datetime().nullable(),
  finished_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});

export const webhookReplayJobCreate = registry.define({
  name: 'webhook_replay_job.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a replay job',
  summary:
    'Replays deliveries or re-matches events of a time range against an endpoint (max 10 000, inside the event retention). New deliveries are sent in event order.',
  input: z.object({ endpoint_id: z.string(), selector: ReplaySelectorSchema }),
  output: WebhookReplayJobSchema,
  permissions: ['webhooks:replay'],
});

export const webhookReplayJobGet = registry.define({
  name: 'webhook_replay_job.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a replay job',
  summary: 'Reads a replay job and its progress.',
  input: z.object({ id: z.string() }),
  output: WebhookReplayJobSchema,
  permissions: ['webhooks:read'],
});

export const webhookReplayJobList = registry.define({
  name: 'webhook_replay_job.list',
  surface: 'admin',
  kind: 'list',
  title: 'List replay jobs',
  summary: 'Lists replay jobs, newest first.',
  input: listInput({ endpoint_id: z.string().optional() }),
  output: listOutput(WebhookReplayJobSchema),
  permissions: ['webhooks:read'],
});

export const webhookReplayJobCancel = registry.define({
  name: 'webhook_replay_job.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a replay job',
  summary: 'Cancels a pending or running job; its unsent deliveries are discarded.',
  input: z.object({ id: z.string() }),
  output: WebhookReplayJobSchema,
  permissions: ['webhooks:replay'],
});
