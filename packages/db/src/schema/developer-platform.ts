// F04 developer platform tables. One writer: the T0-A track.
import { sql } from 'drizzle-orm';
import { customType, index, pgTable, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizationId, tenantIsolation, timestamptz } from '../columns.js';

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
