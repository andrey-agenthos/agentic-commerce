// F19 one-time emails (slice F19.19 part 1, §5.16, §8.14.1) and results (F19.20 part 1, §5.29,
// §8.17). Differences from the spec tables, recorded in F19 §16.1:
// - `broadcast` holds the MVP columns only (no A/B, follow-ups, throttling or recipient time zone).
// - `broadcast_recipient` is the "transient store" of §8.14.1: the audience as it was when sending
//   started, queued into `message` in batches.
// - `conversion_attribution` has no reporting-currency amount yet (amounts are added up per
//   currency only) and no A/B or holdout columns.
// - `attribution_signal` is the inbox of order events the results are computed from.
import { sql } from 'drizzle-orm';
import {
  char,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';
import { customer } from './customers.js';
import { environment } from './tenancy.js';

export const BROADCAST_STATUSES = [
  'draft',
  'scheduled',
  'sending',
  'paused',
  'sent',
  'cancelled',
  'failed',
] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];
export const BROADCAST_SEND_MODES = ['immediate', 'scheduled'] as const;

/** `broadcast.audience` (§5.16): raw segment uuids, the union of which is the audience. */
export type BroadcastAudience = { include_segment_ids: string[] };

export const broadcast = pgTable(
  'broadcast',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: text('status', { enum: BROADCAST_STATUSES }).notNull().default('draft'),
    channel: text('channel', { enum: ['email'] })
      .notNull()
      .default('email'),
    audience: jsonb('audience')
      .$type<BroadcastAudience>()
      .notNull()
      .default({ include_segment_ids: [] }),
    template_id: uuid('template_id'),
    /** Pinned when the email is scheduled. */
    template_version_id: uuid('template_version_id'),
    sender_identity_id: uuid('sender_identity_id'),
    topic_id: uuid('topic_id'),
    send_mode: text('send_mode', { enum: BROADCAST_SEND_MODES }),
    send_at: timestamptz('send_at'),
    audience_snapshot_at: timestamptz('audience_snapshot_at'),
    recipient_count: integer('recipient_count'),
    started_at: timestamptz('started_at'),
    completed_at: timestamptz('completed_at'),
    cancelled_at: timestamptz('cancelled_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_broadcast_due').on(t.environment_id, t.status, t.send_at),
    index('ix_broadcast_created').on(t.environment_id, t.created_at.desc()),
    check('broadcast_name', sql`char_length(${t.name}) BETWEEN 1 AND 120`),
  ],
);
export type BroadcastRow = typeof broadcast.$inferSelect;

export const broadcastRecipient = pgTable(
  'broadcast_recipient',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    broadcast_id: uuid('broadcast_id')
      .notNull()
      .references(() => broadcast.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    /** When the recipient's message was queued; null while it waits for its batch. */
    queued_at: timestamptz('queued_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.broadcast_id, t.customer_id] }),
    index('ix_broadcast_recipient_waiting')
      .on(t.environment_id, t.broadcast_id)
      .where(sql`${t.queued_at} IS NULL`),
  ],
);

// ---------------------------------------------------------------------------------------------
// §5.29 conversion_attribution

export const ATTRIBUTION_MODELS = ['last_touch', 'journey_goal'] as const;
export const ATTRIBUTION_TOUCH_TYPES = ['click', 'open', 'goal'] as const;

export const conversionAttribution = pgTable(
  'conversion_attribution',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id').notNull(),
    customer_id: uuid('customer_id'),
    model: text('model', { enum: ATTRIBUTION_MODELS }).notNull(),
    touch_type: text('touch_type', { enum: ATTRIBUTION_TOUCH_TYPES }).notNull(),
    message_id: uuid('message_id'),
    source_type: text('source_type', { enum: ['journey', 'broadcast', 'notification'] }).notNull(),
    journey_id: uuid('journey_id'),
    journey_version_id: uuid('journey_version_id'),
    enrollment_id: uuid('enrollment_id'),
    node_id: text('node_id'),
    broadcast_id: uuid('broadcast_id'),
    template_id: uuid('template_id'),
    channel: text('channel'),
    touch_at: timestamptz('touch_at').notNull(),
    order_created_at: timestamptz('order_created_at').notNull(),
    window_hours: integer('window_hours').notNull(),
    revenue_amount: numeric('revenue_amount', { precision: 19, scale: 4 }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    refunded_amount: numeric('refunded_amount', { precision: 19, scale: 4 }).notNull().default('0'),
    status: text('status', { enum: ['active', 'reversed'] })
      .notNull()
      .default('active'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    tenantIsolation('environment'),
    // Each order counts for at most one email.
    uniqueIndex('ux_conversion_attribution_order')
      .on(t.environment_id, t.order_id)
      .where(sql`${t.model} = 'last_touch'`),
    index('ix_conversion_attribution_journey').on(t.environment_id, t.journey_id, t.created_at),
    index('ix_conversion_attribution_broadcast').on(t.environment_id, t.broadcast_id),
    index('ix_conversion_attribution_message').on(t.environment_id, t.message_id),
  ],
);
export type ConversionAttributionRow = typeof conversionAttribution.$inferSelect;

/** Order events waiting to be counted (once per event id). */
export const attributionSignal = pgTable(
  'attribution_signal',
  {
    environment_id: environmentId(),
    event_id: uuid('event_id').notNull(),
    event_type: text('event_type').notNull(),
    order_id: uuid('order_id').notNull(),
    occurred_at: timestamptz('occurred_at').notNull(),
    status: text('status', { enum: ['pending', 'done', 'failed'] })
      .notNull()
      .default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    last_error: text('last_error'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.event_id] }),
    index('ix_attribution_signal_pending')
      .on(t.environment_id, t.created_at)
      .where(sql`${t.status} = 'pending'`),
  ],
);
