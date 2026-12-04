import { sql } from 'drizzle-orm';
import { integer, jsonb, pgPolicy, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { newId } from './id.js';

/** Actor types for `<x>_by_type` columns (01 §4, 03 R-18). */
export const ACTOR_TYPES = [
  'user',
  'app',
  'api_key',
  'customer',
  'system',
  'automation',
  'integration',
  'agent',
] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** `timestamptz`, the only timestamp type we store (01 §5). */
export function timestamptz(name: string) {
  return timestamp(name, { withTimezone: true, mode: 'date' });
}

/**
 * `environment_id` of an environment (E) table (01 T-1, 06 TN-03). The default takes the value
 * from the scoped transaction, so code that does not know the column still writes the right one;
 * repositories pass it explicitly anyway. Put it first in every composite index.
 */
export function environmentId() {
  return uuid('environment_id')
    .notNull()
    .default(sql`current_setting('app.environment_id')::uuid`);
}

/** `organization_id` of an organization (O) table (06 TN-03). */
export function organizationId() {
  return uuid('organization_id')
    .notNull()
    .default(sql`current_setting('app.organization_id')::uuid`);
}

/**
 * The standard columns of every mutable entity (01 §4), without `environment_id`/`organization_id`.
 * Spread into a table: `pgTable('product', { ...standardColumns(), environment_id: environmentId(), … })`.
 * Leave out what the owning spec says the table does not have.
 */
export function standardColumns() {
  return {
    id: uuid('id').primaryKey().$defaultFn(newId),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    private_metadata: jsonb('private_metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
  };
}

/**
 * The one isolation policy every E and O table has (06 TN-02). Add it in the table's extra config:
 * `pgTable('product', {...}, (t) => [tenantIsolation('environment'), index(...).on(t.environment_id, ...)])`.
 * drizzle-kit then enables RLS and creates the policy in the same migration as the table.
 */
export function tenantIsolation(level: 'environment' | 'organization') {
  const check =
    level === 'environment'
      ? sql`environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)`
      : sql`organization_id = (SELECT nullif(current_setting('app.organization_id', true), '')::uuid)`;
  return pgPolicy('tenant_isolation', {
    as: 'permissive',
    for: 'all',
    using: check,
    withCheck: check,
  });
}
