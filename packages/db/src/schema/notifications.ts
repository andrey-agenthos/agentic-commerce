// F19 transactional notifications (slice F19.12). Spec: F19 §5.28, §6.5, §8.16.
// Differences from the spec, recorded in F19 §16.1:
// - `notification_setting` rows exist only once a setting was changed: a missing row means the
//   catalog defaults (the catalog is code: packages/contracts/src/notifications.ts).
// - `notification_trigger` is the queue between the worker's event consumer and the API: the
//   consumer stores each domain event a notification listens to, the job
//   `automations.notification_dispatch` turns it into messages. One row per event (idempotent on
//   the outbox event id).
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { channel } from './channels.js';
import { messageTemplate } from './message-templates.js';
import { senderIdentity } from './messaging.js';
import { environment } from './tenancy.js';

export const NOTIFICATION_AUDIENCES = ['customer', 'staff'] as const;
export type NotificationAudience = (typeof NOTIFICATION_AUDIENCES)[number];
export const NOTIFICATION_CHANNELS = [
  'email',
  'sms',
  'push',
  'whatsapp',
  'viber',
  'in_app',
  'slack',
] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/** `notification_setting.staff_recipients` (§5.28). Raw uuids. */
export type NotificationStaffRecipients = {
  user_ids?: string[] | undefined;
  role_ids?: string[] | undefined;
  emails?: string[] | undefined;
  slack_channel?: string | null | undefined;
};
/** `notification_setting.conditions` (§5.28). */
export type NotificationConditions = {
  min_order_total?: { amount: string; currency: string }[] | undefined;
  payment_method_types?: string[] | undefined;
};

// ---------------------------------------------------------------------------------------------
// §5.28 notification_setting

export const notificationSetting = pgTable(
  'notification_setting',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    notification_key: text('notification_key').notNull(),
    audience: text('audience', { enum: NOTIFICATION_AUDIENCES }).notNull(),
    channel: text('channel', { enum: NOTIFICATION_CHANNELS }).notNull(),
    sales_channel_id: uuid('sales_channel_id').references(() => channel.id, {
      onDelete: 'cascade',
    }),
    is_enabled: boolean('is_enabled').notNull(),
    template_id: uuid('template_id').references(() => messageTemplate.id, {
      onDelete: 'set null',
    }),
    sender_identity_id: uuid('sender_identity_id').references(() => senderIdentity.id, {
      onDelete: 'set null',
    }),
    delay_seconds: integer('delay_seconds').notNull().default(0),
    conditions: jsonb('conditions').$type<NotificationConditions>().notNull().default({}),
    staff_recipients: jsonb('staff_recipients').$type<NotificationStaffRecipients>(),
    bcc_emails: text('bcc_emails')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    attach_invoice_pdf: boolean('attach_invoice_pdf').notNull().default(false),
    /** FK → journey.id once journeys exist (F19.13). */
    superseded_by_journey_id: uuid('superseded_by_journey_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_notification_setting').on(
      t.environment_id,
      t.notification_key,
      t.channel,
      sql`COALESCE(${t.sales_channel_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    check('notification_setting_delay', sql`${t.delay_seconds} BETWEEN 0 AND 604800`),
    check('notification_setting_bcc', sql`cardinality(${t.bcc_emails}) <= 5`),
  ],
);
export type NotificationSettingRow = typeof notificationSetting.$inferSelect;

// ---------------------------------------------------------------------------------------------
// The trigger queue (worker consumer → API job)

export const NOTIFICATION_TRIGGER_STATUSES = ['pending', 'processed', 'failed'] as const;
export type NotificationTriggerStatus = (typeof NOTIFICATION_TRIGGER_STATUSES)[number];

export const notificationTrigger = pgTable(
  'notification_trigger',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    /** The outbox event id. */
    event_id: uuid('event_id').notNull(),
    event_type: text('event_type').notNull(),
    subject_type: text('subject_type').notNull(),
    subject_id: text('subject_id'),
    channel_id: uuid('channel_id'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    occurred_at: timestamptz('occurred_at').notNull(),
    status: text('status', { enum: NOTIFICATION_TRIGGER_STATUSES }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    last_error: text('last_error'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    processed_at: timestamptz('processed_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.event_id] }),
    index('ix_notification_trigger_pending')
      .on(t.created_at)
      .where(sql`${t.status} = 'pending'`),
  ],
);
export type NotificationTriggerRow = typeof notificationTrigger.$inferSelect;
