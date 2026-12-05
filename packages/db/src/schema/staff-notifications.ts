import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { environmentId, tenantIsolation, timestamptz } from '../columns.js';
import { userAccount } from './identity.js';
import { environment } from './tenancy.js';

// F05 §5.14, slice F05.13. A row exists only once a user changed an alert; a missing row means the
// catalog defaults (the catalog is code: packages/contracts/src/staff-alerts.ts).

export const STAFF_ALERT_DELIVERIES = ['immediate', 'hourly_digest', 'daily_digest'] as const;
export type StaffSlackTarget = { connection_id: string; channel?: string; user?: string };

export const staffNotificationPreference = pgTable(
  'staff_notification_preference',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    user_id: uuid('user_id')
      .notNull()
      .references(() => userAccount.id, { onDelete: 'cascade' }),
    alert_type: text('alert_type').notNull(),
    in_app: boolean('in_app').notNull(),
    email: boolean('email').notNull(),
    slack: boolean('slack').notNull().default(false),
    slack_target: jsonb('slack_target').$type<StaffSlackTarget>(),
    delivery: text('delivery', { enum: STAFF_ALERT_DELIVERIES }).notNull().default('immediate'),
    channel_ids: uuid('channel_ids').array(),
    config: jsonb('config')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    muted_until: timestamptz('muted_until'),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.user_id, t.alert_type] }),
    index('ix_snp_alert').on(t.environment_id, t.alert_type),
    check(
      'staff_notification_preference_delivery',
      sql`${t.delivery} in ('immediate', 'hourly_digest', 'daily_digest')`,
    ),
    check(
      'staff_notification_preference_slack_target',
      sql`not ${t.slack} or ${t.slack_target} is not null`,
    ),
  ],
);
