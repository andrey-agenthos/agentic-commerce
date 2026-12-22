// F19 send pipeline and tracking (slice F19.11): §5.21, §5.22, §5.27, §5.30, §8.12.3–8.12.5,
// §8.13, §9.8 (frequency caps), §9.9 (messages & analytics), §10.1 message events.
// Handlers: apps/api/src/automations/message*.ts and sending.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MESSAGE_CHANNEL_VALUES = [
  'email',
  'sms',
  'push',
  'in_app',
  'whatsapp',
  'viber',
  'webhook',
  'slack',
] as const;
export const MESSAGE_STATUS_VALUES = [
  'draft',
  'queued',
  'scheduled',
  'sending',
  'sent',
  'delivered',
  'bounced',
  'failed',
  'dropped',
  'expired',
] as const;
export const MESSAGE_DROP_REASON_VALUES = [
  'no_consent',
  'suppressed',
  'no_address',
  'frequency_cap',
  'quiet_hours_expired',
  'sandbox_blocked',
  'marketing_paused',
  'sunset',
  'invalid_address',
  'render_error',
  'aborted_by_template',
  'skip_condition',
  'duplicate',
  'holdout',
  'plan_limit',
  'channel_not_configured',
  'sender_unverified',
  'person_deleted',
  'broadcast_cancelled',
] as const;
export const MESSAGE_SOURCE_TYPE_VALUES = [
  'journey',
  'broadcast',
  'notification',
  'test',
  'api',
] as const;
export const MESSAGE_EVENT_TYPE_VALUES = [
  'queued',
  'scheduled',
  'sent',
  'deferred',
  'delivered',
  'opened',
  'clicked',
  'bounced',
  'complained',
  'unsubscribed',
  'failed',
  'dropped',
  'expired',
  'converted',
  'displayed',
  'dismissed',
  'push_opened',
  'read',
  'replied',
] as const;
export const FREQUENCY_CAP_CHANNEL_VALUES = [
  'email',
  'sms',
  'push',
  'in_app',
  'whatsapp',
  'viber',
  'any',
] as const;

const Timestamp = z.iso.datetime();
const Ref = z.string().min(1).max(64);
const Channel = z.enum(MESSAGE_CHANNEL_VALUES);
const TimestampOrNull = Timestamp.nullable();

// ---------------------------------------------------------------------------------------------
// §5.21 / §5.22 messages and their events

export const MessageEventSchema = z.object({
  event_type: z.enum(MESSAGE_EVENT_TYPE_VALUES),
  occurred_at: Timestamp,
  bounce_type: z.enum(['hard', 'soft', 'block', 'undetermined']).nullable(),
  bounce_code: z.string().nullable(),
  link_index: z.number().int().nullable(),
  url: z.string().nullable(),
  is_machine_open: z.boolean().nullable(),
  is_bot_click: z.boolean().nullable(),
  detail: z.record(z.string(), z.unknown()),
});
export type MessageEvent = z.infer<typeof MessageEventSchema>;

export const MessageSchema = z.object({
  id: z.string(),
  channel: Channel,
  message_class: z.enum(['marketing', 'transactional']),
  audience: z.enum(['customer', 'staff']),
  customer_id: z.string().nullable(),
  /** The address the message went to: masked unless the caller holds `customers:read`. */
  to_address: z.string().nullable(),
  source_type: z.enum(MESSAGE_SOURCE_TYPE_VALUES),
  journey_id: z.string().nullable(),
  node_id: z.string().nullable(),
  broadcast_id: z.string().nullable(),
  notification_key: z.string().nullable(),
  ab_variant_key: z.string().nullable(),
  template_id: z.string().nullable(),
  locale: z.string().nullable(),
  sender_identity_id: z.string().nullable(),
  channel_config_id: z.string().nullable(),
  topic_id: z.string().nullable(),
  /** The rendered subject; null without `messages:read_content` (BR-F19-131). */
  subject: z.string().nullable(),
  status: z.enum(MESSAGE_STATUS_VALUES),
  drop_reason: z.enum(MESSAGE_DROP_REASON_VALUES).nullable(),
  scheduled_for: TimestampOrNull,
  queued_at: Timestamp,
  sent_at: TimestampOrNull,
  delivered_at: TimestampOrNull,
  first_opened_at: TimestampOrNull,
  first_human_opened_at: TimestampOrNull,
  first_clicked_at: TimestampOrNull,
  open_count: z.number().int(),
  click_count: z.number().int(),
  unsubscribed_at: TimestampOrNull,
  complained_at: TimestampOrNull,
  bounced_at: TimestampOrNull,
  converted_at: TimestampOrNull,
  provider_message_id: z.string().nullable(),
  sms_segments: z.number().int().nullable(),
  attempts: z.number().int(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  is_test: z.boolean(),
  created_at: Timestamp,
});
export type Message = z.infer<typeof MessageSchema>;

export const MessageDetailSchema = MessageSchema.extend({
  events: z.array(MessageEventSchema),
  tracked_links: z.array(
    z.object({ i: z.number().int(), url: z.string(), label: z.string().nullable() }),
  ),
  /** The rendered body while it is retained; null without `messages:read_content`. */
  body: z
    .object({
      html: z.string().nullable(),
      text: z.string().nullable(),
      content: z.record(z.string(), z.unknown()).nullable(),
    })
    .nullable(),
});
export type MessageDetail = z.infer<typeof MessageDetailSchema>;

export const messageList = registry.define({
  name: 'message.list',
  surface: 'admin',
  kind: 'list',
  title: 'List messages',
  summary:
    'The message log (F19 §5.21), newest first: every email, SMS and other message the pipeline queued, sent, dropped or failed, with its drop reason and engagement. Filter by `customer_id`, `channel`, `status`, `drop_reason`, `source_type`, `journey_id`, `broadcast_id`, `notification_key` and the `from`/`to` creation window. Addresses are masked without `customers:read`; subjects need `messages:read_content`.',
  input: listInput({
    customer_id: Ref.optional(),
    channel: Channel.optional(),
    status: z.enum(MESSAGE_STATUS_VALUES).optional(),
    drop_reason: z.enum(MESSAGE_DROP_REASON_VALUES).optional(),
    source_type: z.enum(MESSAGE_SOURCE_TYPE_VALUES).optional(),
    journey_id: Ref.optional(),
    broadcast_id: Ref.optional(),
    notification_key: z.string().max(100).optional(),
    from: Timestamp.optional(),
    to: Timestamp.optional(),
  }),
  output: listOutput(MessageSchema),
  permissions: ['messages:read'],
});

export const messageGet = registry.define({
  name: 'message.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a message',
  summary:
    'One message with its event history (sent, delivered, opened, clicked, bounced …) and tracked links. The rendered body is included while it is retained (`message_body_retention_days`) and only for callers with `messages:read_content` (BR-F19-131); a sandbox-blocked message keeps its body for preview (BR-F19-130).',
  input: z.object({ id: Ref }),
  output: MessageDetailSchema,
  permissions: ['messages:read'],
});

export const messageResend = registry.define({
  name: 'message.resend',
  surface: 'admin',
  kind: 'action',
  title: 'Resend a message',
  summary:
    'Queues a new copy of a failed or bounced transactional message to the recipient’s current address and dispatches it. Eligibility applies again, so a suppressed address is dropped.',
  input: z.object({ id: Ref }),
  output: MessageSchema,
  permissions: ['messages:configure'],
  externalEffects: true,
});

export const messageSendTransactional = registry.define({
  name: 'message.send_transactional',
  surface: 'admin',
  kind: 'action',
  title: 'Send a transactional message',
  summary:
    'Sends one transactional message rendered from a published template (`template_key`) to a customer (`to.customer_id`) or a bare email address or phone number, with `data` as the Liquid trigger payload. Consent, caps and quiet hours do not apply; suppression with scope `all` does (BR-F19-71). The same `idempotency_key` never sends twice. Answers the message with its outcome (sent, dropped with a reason, or failed).',
  input: z.object({
    template_key: z.string().min(1).max(100),
    to: z
      .object({
        customer_id: Ref.optional(),
        email: z.string().min(3).max(254).optional(),
        phone: z.string().min(5).max(20).optional(),
      })
      .refine((to) => [to.customer_id, to.email, to.phone].filter(Boolean).length === 1, {
        error: 'Give exactly one of customer_id, email or phone.',
      }),
    data: z.record(z.string(), z.unknown()).optional(),
    locale: z.string().min(2).max(35).optional(),
    idempotency_key: z.string().min(1).max(200).optional(),
  }),
  output: MessageSchema,
  permissions: ['messages:send_transactional'],
  externalEffects: true,
});

// ---------------------------------------------------------------------------------------------
// §5.27 frequency caps

export const FrequencyCapPolicySchema = z.object({
  id: z.string(),
  name: z.string(),
  channel: z.enum(FREQUENCY_CAP_CHANNEL_VALUES),
  applies_to: z.enum(['all_marketing', 'journeys', 'broadcasts']),
  max_messages: z.number().int(),
  window_seconds: z.number().int(),
  on_exceed: z.enum(['drop', 'delay']),
  exempt_journey_ids: z.array(z.string()),
  is_active: z.boolean(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type FrequencyCapPolicy = z.infer<typeof FrequencyCapPolicySchema>;

const capWritable = {
  name: z.string().min(1).max(80),
  channel: z.enum(FREQUENCY_CAP_CHANNEL_VALUES),
  applies_to: z.enum(['all_marketing', 'journeys', 'broadcasts']).optional(),
  max_messages: z.number().int().min(1).max(1000),
  window_seconds: z.number().int().min(3600).max(2_592_000),
  on_exceed: z.enum(['drop', 'delay']).optional(),
  exempt_journey_ids: z.array(Ref).max(100).optional(),
  is_active: z.boolean().optional(),
};

export const frequencyCapPolicyList = registry.define({
  name: 'frequency_cap_policy.list',
  surface: 'admin',
  kind: 'list',
  title: 'List frequency caps',
  summary:
    'The marketing frequency caps of the environment (F19 §5.27). The three suggested caps (email 4 / 7 days, SMS 2 / 7 days, push 1 / day) are created inactive on first use.',
  input: listInput(),
  output: listOutput(FrequencyCapPolicySchema),
  permissions: ['messages:read'],
});

export const frequencyCapPolicyCreate = registry.define({
  name: 'frequency_cap_policy.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a frequency cap',
  summary:
    'Limits how many marketing messages one person receives on a channel (`any` counts every channel) in a rolling window (BR-F19-80). `on_exceed: delay` reschedules the message when the window frees up (at most 24 h), else it is dropped `frequency_cap`. At most 20 caps.',
  input: z.object(capWritable),
  output: FrequencyCapPolicySchema,
  permissions: ['messages:configure'],
});

export const frequencyCapPolicyUpdate = registry.define({
  name: 'frequency_cap_policy.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a frequency cap',
  summary: 'Changes a cap; it applies to the next dispatch.',
  input: z.object({ id: Ref, ...z.object(capWritable).partial().shape }),
  output: FrequencyCapPolicySchema,
  permissions: ['messages:configure'],
});

export const frequencyCapPolicyDelete = registry.define({
  name: 'frequency_cap_policy.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a frequency cap',
  summary: 'Removes a cap.',
  input: z.object({ id: Ref, expected_version: ExpectedVersionSchema.optional() }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ['messages:configure'],
});

// ---------------------------------------------------------------------------------------------
// §9.9 analytics

const Counters = z.object({
  queued: z.number().int(),
  sent: z.number().int(),
  delivered: z.number().int(),
  dropped: z.number().int(),
  bounced: z.number().int(),
  failed: z.number().int(),
  opened_unique: z.number().int(),
  opened_human_unique: z.number().int(),
  clicked_unique: z.number().int(),
  complained: z.number().int(),
  unsubscribed: z.number().int(),
});

export const analyticsMessagingOverview = registry.define({
  name: 'analytics.messaging_overview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Messaging overview',
  summary:
    'Message KPIs over a date range from the daily aggregates (§5.30): sent, delivered, human open rate (BR-F19-86), click rate, bounce, complaint and unsubscribe rates, and a daily series. Rates are fractions of delivered messages (bounce and drop: of sent and queued). Narrow by `channel` and `source_type`.',
  input: z.object({
    from: z.iso.date(),
    to: z.iso.date(),
    channel: Channel.optional(),
    source_type: z.enum(MESSAGE_SOURCE_TYPE_VALUES).optional(),
  }),
  output: z.object({
    totals: Counters,
    rates: z.object({
      delivery: z.number(),
      open_human: z.number(),
      open_all: z.number(),
      click: z.number(),
      bounce: z.number(),
      complaint: z.number(),
      unsubscribe: z.number(),
    }),
    series: z.array(Counters.extend({ day: z.iso.date() })),
  }),
  permissions: ['messages:read'],
  http: { method: 'GET' },
});

export const analyticsDeliverability = registry.define({
  name: 'analytics.deliverability',
  surface: 'admin',
  kind: 'read_action',
  title: 'Email deliverability',
  summary:
    'Email bounce, complaint and deferral rates by mailbox provider (gmail, outlook, yahoo, other) for messages sent in the window, the most frequent bounce codes, suppressions added per reason, and the verification status of the sender identities.',
  input: z.object({
    from: z.iso.date(),
    to: z.iso.date(),
    sender_identity_id: Ref.optional(),
  }),
  output: z.object({
    by_provider: z.array(
      z.object({
        domain_group: z.enum(['gmail', 'outlook', 'yahoo', 'other']),
        sent: z.number().int(),
        delivered: z.number().int(),
        bounced: z.number().int(),
        complained: z.number().int(),
        deferred: z.number().int(),
        bounce_rate: z.number(),
        complaint_rate: z.number(),
      }),
    ),
    top_bounce_codes: z.array(z.object({ code: z.string(), count: z.number().int() })),
    suppressions_added: z.array(z.object({ reason: z.string(), count: z.number().int() })),
    senders: z.array(
      z.object({
        id: z.string(),
        from_email: z.string().nullable(),
        domain: z.string().nullable(),
        verification_status: z.string(),
        dmarc_policy: z.string().nullable(),
      }),
    ),
  }),
  permissions: ['messages:read'],
  http: { method: 'GET' },
});

// ---------------------------------------------------------------------------------------------
// §10.1 message lifecycle events

const MessageEventData = z.object({
  message_id: z.string(),
  channel: Channel,
  message_class: z.enum(['marketing', 'transactional']),
  customer_id: z.string().nullable(),
  source_type: z.enum(MESSAGE_SOURCE_TYPE_VALUES),
  journey_id: z.string().nullable(),
  node_id: z.string().nullable(),
  broadcast_id: z.string().nullable(),
  notification_key: z.string().nullable(),
  template_id: z.string().nullable(),
  ab_variant_key: z.string().nullable(),
  status: z.enum(MESSAGE_STATUS_VALUES),
  drop_reason: z.enum(MESSAGE_DROP_REASON_VALUES).nullable(),
  bounce_type: z.string().nullable(),
  is_machine_open: z.boolean().nullable(),
  url: z.string().nullable(),
  occurred_at: Timestamp,
});
export type MessageEventData = z.infer<typeof MessageEventData>;

const sample = {
  message_id: 'msg_2KqX7mQ2nWc9RtYb1KzLpE',
  channel: 'email',
  message_class: 'marketing',
  customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpF',
  source_type: 'journey',
  journey_id: null,
  node_id: 'n_reminder',
  broadcast_id: null,
  notification_key: null,
  template_id: 'tpl_2KqX7mQ2nWc9RtYb1KzLpG',
  ab_variant_key: null,
  status: 'sent',
  drop_reason: null,
  bounce_type: null,
  is_machine_open: null,
  url: null,
  occurred_at: '2026-12-10T10:00:00.000Z',
} as const;

export const MESSAGE_LIFECYCLE_EVENTS = [
  ['message.queued', 'A message was queued for sending.'],
  ['message.sent', 'The provider accepted a message.'],
  ['message.delivered', 'The provider reported a message delivered.'],
  ['message.opened', 'A message was opened (machine opens are flagged, BR-F19-86).'],
  ['message.clicked', 'A tracked link of a message was clicked by a person.'],
  ['message.bounced', 'A message bounced.'],
  ['message.complained', 'The recipient reported a message as spam.'],
  ['message.unsubscribed', 'The recipient unsubscribed through a message link.'],
  ['message.failed', 'A message failed permanently or after its retries.'],
  ['message.dropped', 'A message was not sent: the eligibility check dropped it.'],
] as const;

export const messageLifecycleEvents = MESSAGE_LIFECYCLE_EVENTS.map(([type, description]) =>
  eventRegistry.define({
    type,
    emitterModule: 'F19',
    subjectType: 'message',
    description,
    data: MessageEventData,
    sample: { ...sample },
    requiredPermission: 'messages:read',
  }),
);
