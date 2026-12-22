// F19 send pipeline and tracking (slice F19.11). Spec: F19 §5.21, §5.22, §5.27, §5.30, §7.4, §8.13.
// Differences from the spec tables, recorded in F19 §16.1:
// - `message` and `message_event` are ordinary tables until the monthly partitions and the
//   retention purge arrive (the integration_log pattern); their primary key is the plain `id`.
// - `message.to_address` holds the address sealed with AES-256-GCM (key derived per environment
//   from `MESSAGING_TOKEN_KEY`); `to_address_hash` is the HMAC of §5.26.
// - `message.render_data` (the trigger payload the template is rendered with at dispatch),
//   `message.send_options` (tracking flags, quiet-hours/cap bypass, bcc) and
//   `message.recipient_domain_group` (gmail|outlook|yahoo|other, for the deliverability report)
//   are added. The rendered body lives in `message_content` (one row per message, deleted after
//   `message_body_retention_days`) instead of an object-store key (`body_storage_key`).
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';
import { environment } from './tenancy.js';

type Json = Record<string, unknown>;

export const MESSAGE_CHANNELS = [
  'email',
  'sms',
  'push',
  'in_app',
  'whatsapp',
  'viber',
  'webhook',
  'slack',
] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];
export const MESSAGE_CLASSES = ['marketing', 'transactional'] as const;
export type MessageClass = (typeof MESSAGE_CLASSES)[number];
export const MESSAGE_SOURCE_TYPES = [
  'journey',
  'broadcast',
  'notification',
  'test',
  'api',
] as const;
export type MessageSourceType = (typeof MESSAGE_SOURCE_TYPES)[number];
export const MESSAGE_STATUSES = [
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
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const MESSAGE_DROP_REASONS = [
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
export type MessageDropReason = (typeof MESSAGE_DROP_REASONS)[number];
export const MESSAGE_EVENT_TYPES = [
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
export type MessageEventType = (typeof MESSAGE_EVENT_TYPES)[number];
export const BOUNCE_TYPES = ['hard', 'soft', 'block', 'undetermined'] as const;
export type BounceType = (typeof BOUNCE_TYPES)[number];
export const RECIPIENT_DOMAIN_GROUPS = ['gmail', 'outlook', 'yahoo', 'other'] as const;
export type RecipientDomainGroup = (typeof RECIPIENT_DOMAIN_GROUPS)[number];

/** `message.tracked_links` (§5.21). */
export type TrackedLink = { i: number; url: string; label: string | null; block_id: string | null };
/** `message.send_options`: per-message switches of the pipeline (§8.13). */
export type MessageSendOptions = {
  track_opens?: boolean;
  track_clicks?: boolean;
  ignore_quiet_hours?: boolean;
  bypass_frequency_caps?: boolean;
  bcc?: string[];
  reply_to?: string | null;
};

// ---------------------------------------------------------------------------------------------
// §5.21 message (msg)

export const message = pgTable(
  'message',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: MESSAGE_CHANNELS }).notNull(),
    message_class: text('message_class', { enum: MESSAGE_CLASSES }).notNull(),
    audience: text('audience', { enum: ['customer', 'staff'] })
      .notNull()
      .default('customer'),
    customer_id: uuid('customer_id'),
    visitor_id: uuid('visitor_id'),
    staff_user_id: uuid('staff_user_id'),
    to_address: text('to_address'),
    to_address_hash: text('to_address_hash'),
    recipient_domain_group: text('recipient_domain_group', { enum: RECIPIENT_DOMAIN_GROUPS }),
    push_device_id: uuid('push_device_id'),
    source_type: text('source_type', { enum: MESSAGE_SOURCE_TYPES }).notNull(),
    journey_id: uuid('journey_id'),
    journey_version_id: uuid('journey_version_id'),
    enrollment_id: uuid('enrollment_id'),
    node_id: text('node_id'),
    broadcast_id: uuid('broadcast_id'),
    notification_key: text('notification_key'),
    ab_variant_key: text('ab_variant_key'),
    template_id: uuid('template_id'),
    template_version_id: uuid('template_version_id'),
    locale: text('locale'),
    sender_identity_id: uuid('sender_identity_id'),
    channel_config_id: uuid('channel_config_id'),
    topic_id: uuid('topic_id'),
    subject: text('subject'),
    status: text('status', { enum: MESSAGE_STATUSES }).notNull().default('queued'),
    drop_reason: text('drop_reason', { enum: MESSAGE_DROP_REASONS }),
    scheduled_for: timestamptz('scheduled_for'),
    queued_at: timestamptz('queued_at').notNull().defaultNow(),
    sent_at: timestamptz('sent_at'),
    delivered_at: timestamptz('delivered_at'),
    first_opened_at: timestamptz('first_opened_at'),
    first_human_opened_at: timestamptz('first_human_opened_at'),
    first_clicked_at: timestamptz('first_clicked_at'),
    open_count: integer('open_count').notNull().default(0),
    click_count: integer('click_count').notNull().default(0),
    unsubscribed_at: timestamptz('unsubscribed_at'),
    complained_at: timestamptz('complained_at'),
    bounced_at: timestamptz('bounced_at'),
    converted_at: timestamptz('converted_at'),
    provider_message_id: text('provider_message_id'),
    tracked_links: jsonb('tracked_links').$type<TrackedLink[]>().notNull().default([]),
    sms_segments: smallint('sms_segments'),
    fallback_of_message_id: uuid('fallback_of_message_id'),
    cost_amount: numeric('cost_amount', { precision: 19, scale: 4 }),
    cost_currency: char('cost_currency', { length: 3 }),
    attempts: smallint('attempts').notNull().default(0),
    error_code: text('error_code'),
    error_message: text('error_message'),
    idempotency_key: text('idempotency_key').notNull(),
    is_test: boolean('is_test').notNull().default(false),
    render_data: jsonb('render_data').$type<Json>().notNull().default({}),
    send_options: jsonb('send_options').$type<MessageSendOptions>().notNull().default({}),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_message_idempotency').on(t.environment_id, t.idempotency_key),
    index('ix_message_customer').on(t.environment_id, t.customer_id, t.created_at.desc()),
    index('ix_message_journey').on(t.environment_id, t.journey_id, t.node_id, t.created_at),
    index('ix_message_broadcast').on(t.environment_id, t.broadcast_id, t.status),
    index('ix_message_provider').on(t.environment_id, t.provider_message_id),
    index('ix_message_due')
      .on(t.environment_id, t.status, t.scheduled_for)
      .where(sql`${t.status} IN ('queued','scheduled')`),
    index('ix_message_address').on(t.environment_id, t.to_address_hash, t.created_at),
    index('ix_message_created').on(t.environment_id, t.created_at.desc()),
    check('message_subject', sql`char_length(${t.subject}) <= 998`),
    check('message_provider_id', sql`char_length(${t.provider_message_id}) <= 256`),
    check('message_error_message', sql`char_length(${t.error_message}) <= 2000`),
    check('message_attempts', sql`${t.attempts} BETWEEN 0 AND 5`),
  ],
);
export type MessageRow = typeof message.$inferSelect;

/** The rendered body of a message (§5.21 `body_storage_key`), purged after the retention. */
export const messageContent = pgTable(
  'message_content',
  {
    message_id: uuid('message_id')
      .primaryKey()
      .references(() => message.id, { onDelete: 'cascade' }),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    html: text('html'),
    text: text('text'),
    content: jsonb('content').$type<Json>(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_message_content_created').on(t.environment_id, t.created_at),
  ],
);
export type MessageContentRow = typeof messageContent.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.22 message_event (append-only)

export const messageEvent = pgTable(
  'message_event',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    message_id: uuid('message_id').notNull(),
    customer_id: uuid('customer_id'),
    event_type: text('event_type', { enum: MESSAGE_EVENT_TYPES }).notNull(),
    occurred_at: timestamptz('occurred_at').notNull(),
    received_at: timestamptz('received_at').notNull().defaultNow(),
    provider_event_id: text('provider_event_id'),
    bounce_type: text('bounce_type', { enum: BOUNCE_TYPES }),
    bounce_code: text('bounce_code'),
    link_index: smallint('link_index'),
    url: text('url'),
    is_machine_open: boolean('is_machine_open'),
    is_bot_click: boolean('is_bot_click'),
    user_agent_hash: text('user_agent_hash'),
    ip_hash: text('ip_hash'),
    detail: jsonb('detail').$type<Json>().notNull().default({}),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_message_event_provider')
      .on(t.environment_id, t.provider_event_id)
      .where(sql`${t.provider_event_id} IS NOT NULL`),
    index('ix_message_event_message').on(t.environment_id, t.message_id, t.occurred_at),
    index('ix_message_event_type').on(t.environment_id, t.event_type, t.occurred_at),
    index('ix_message_event_customer').on(t.environment_id, t.customer_id, t.occurred_at.desc()),
    check('message_event_bounce_code', sql`char_length(${t.bounce_code}) <= 64`),
    check('message_event_url', sql`char_length(${t.url}) <= 2048`),
  ],
);
export type MessageEventRow = typeof messageEvent.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.27 frequency_cap_policy (fcp)

export const FREQUENCY_CAP_CHANNELS = [
  'email',
  'sms',
  'push',
  'in_app',
  'whatsapp',
  'viber',
  'any',
] as const;
export type FrequencyCapChannel = (typeof FREQUENCY_CAP_CHANNELS)[number];
export const FREQUENCY_CAP_SCOPES = ['all_marketing', 'journeys', 'broadcasts'] as const;

export const frequencyCapPolicy = pgTable(
  'frequency_cap_policy',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    channel: text('channel', { enum: FREQUENCY_CAP_CHANNELS }).notNull(),
    applies_to: text('applies_to', { enum: FREQUENCY_CAP_SCOPES })
      .notNull()
      .default('all_marketing'),
    max_messages: integer('max_messages').notNull(),
    window_seconds: integer('window_seconds').notNull(),
    on_exceed: text('on_exceed', { enum: ['drop', 'delay'] })
      .notNull()
      .default('drop'),
    exempt_journey_ids: uuid('exempt_journey_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    is_active: boolean('is_active').notNull().default(true),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_frequency_cap_policy_active').on(t.environment_id, t.is_active),
    check('frequency_cap_policy_name', sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check('frequency_cap_policy_max', sql`${t.max_messages} BETWEEN 1 AND 1000`),
    check('frequency_cap_policy_window', sql`${t.window_seconds} BETWEEN 3600 AND 2592000`),
  ],
);
export type FrequencyCapPolicyRow = typeof frequencyCapPolicy.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.30 message_daily_stat

export const MESSAGE_STAT_COUNTERS = [
  'queued',
  'sent',
  'delivered',
  'dropped',
  'bounced_hard',
  'bounced_soft',
  'failed',
  'opened',
  'opened_unique',
  'opened_human_unique',
  'clicked',
  'clicked_unique',
  'complained',
  'unsubscribed',
  'converted',
] as const;
export type MessageStatCounter = (typeof MESSAGE_STAT_COUNTERS)[number];

const counter = (name: string) => integer(name).notNull().default(0);

export const messageDailyStat = pgTable(
  'message_daily_stat',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    source_type: text('source_type', { enum: MESSAGE_SOURCE_TYPES }).notNull(),
    source_id: uuid('source_id'),
    node_id: text('node_id'),
    notification_key: text('notification_key'),
    template_id: uuid('template_id'),
    channel: text('channel').notNull(),
    ab_variant_key: text('ab_variant_key'),
    queued: counter('queued'),
    sent: counter('sent'),
    delivered: counter('delivered'),
    dropped: counter('dropped'),
    bounced_hard: counter('bounced_hard'),
    bounced_soft: counter('bounced_soft'),
    failed: counter('failed'),
    opened: counter('opened'),
    opened_unique: counter('opened_unique'),
    opened_human_unique: counter('opened_human_unique'),
    clicked: counter('clicked'),
    clicked_unique: counter('clicked_unique'),
    complained: counter('complained'),
    unsubscribed: counter('unsubscribed'),
    converted: counter('converted'),
    revenue_reporting_amount: numeric('revenue_reporting_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0'),
    cost_reporting_amount: numeric('cost_reporting_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_message_daily_stat_key').on(
      t.environment_id,
      t.day,
      t.source_type,
      sql`COALESCE(${t.source_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`COALESCE(${t.node_id}, '')`,
      sql`COALESCE(${t.notification_key}, '')`,
      sql`COALESCE(${t.template_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.channel,
      sql`COALESCE(${t.ab_variant_key}, '')`,
    ),
    index('ix_message_daily_stat_day').on(t.environment_id, t.day),
  ],
);
export type MessageDailyStatRow = typeof messageDailyStat.$inferSelect;
