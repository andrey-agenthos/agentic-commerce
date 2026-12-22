// F19 audiences (slice F19.5 part 1). Spec: F19 §5.8, §5.9. As built (F19 §16.1): audiences are
// compiled on demand, so there is no build status, plan cache or incremental evaluation; only
// dynamic audiences exist, and `segment_membership` is the snapshot the daily comparison of
// audiences that start an automation works against.
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { customer } from './customers.js';
import { environment } from './tenancy.js';

export const segment = pgTable(
  'segment',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    kind: text('kind', { enum: ['dynamic'] })
      .notNull()
      .default('dynamic'),
    /** The §8.4 grammar; the only stored form of the rule (BR-F19-158). */
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    member_count: integer('member_count').notNull().default(0),
    member_count_reachable_email: integer('member_count_reachable_email').notNull().default(0),
    counted_at: timestamptz('counted_at'),
    /** When `segment_membership` last matched the rule; null until the first comparison. */
    compared_at: timestamptz('compared_at'),
    archived_at: timestamptz('archived_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_segment_name')
      .on(t.environment_id, sql`lower(${t.name})`)
      .where(sql`${t.archived_at} IS NULL`),
    check('segment_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 120`),
    check('segment_description_length', sql`char_length(${t.description}) <= 1000`),
  ],
);
export type SegmentRow = typeof segment.$inferSelect;

export const segmentMembership = pgTable(
  'segment_membership',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    segment_id: uuid('segment_id')
      .notNull()
      .references(() => segment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    entered_at: timestamptz('entered_at').notNull().defaultNow(),
    exited_at: timestamptz('exited_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_segment_membership_current')
      .on(t.environment_id, t.segment_id, t.customer_id)
      .where(sql`${t.exited_at} IS NULL`),
    index('ix_segment_membership_customer').on(t.environment_id, t.customer_id),
  ],
);
