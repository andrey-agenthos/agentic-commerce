import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { customer } from './customers.js';
import { environment } from './tenancy.js';

// F14 customer groups (slice F14.7): `customer_group` (cgr) and `customer_group_member`.
// Spec: F14 §5.7, §5.8, §8.5. F12 `price_list_assignment.customer_group_id` points here
// (ON DELETE RESTRICT); the F13 promotion and F16 payment method arrays stay plain uuids.

export const CUSTOMER_GROUP_KINDS = ['static', 'rule_based'] as const;
export type CustomerGroupKind = (typeof CUSTOMER_GROUP_KINDS)[number];
export const CUSTOMER_GROUP_STATUSES = ['active', 'archived'] as const;
export type CustomerGroupStatus = (typeof CUSTOMER_GROUP_STATUSES)[number];
export const CUSTOMER_GROUP_RECOMPUTE_STATUSES = ['idle', 'queued', 'running', 'failed'] as const;
export type CustomerGroupRecomputeStatus = (typeof CUSTOMER_GROUP_RECOMPUTE_STATUSES)[number];
export const CUSTOMER_GROUP_MEMBER_SOURCES = [
  'manual',
  'rule',
  'import',
  'api',
  'signup_default',
  'merge',
] as const;
export type CustomerGroupMemberSource = (typeof CUSTOMER_GROUP_MEMBER_SOURCES)[number];

/** F14 §5.7 `customer_group`. `kind` never changes after creation. */
export const customerGroup = pgTable(
  'customer_group',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    kind: text('kind').$type<CustomerGroupKind>().notNull().default('static'),
    rules: jsonb('rules').$type<Record<string, unknown>>(),
    status: text('status').$type<CustomerGroupStatus>().notNull().default('active'),
    color: text('color'),
    auto_assign_on_signup: boolean('auto_assign_on_signup').notNull().default(false),
    is_storefront_visible: boolean('is_storefront_visible').notNull().default(false),
    member_count: integer('member_count').notNull().default(0),
    recompute_status: text('recompute_status')
      .$type<CustomerGroupRecomputeStatus>()
      .notNull()
      .default('idle'),
    /** Not before this time: the retry backoff of a failed recompute (1, 5, 30 min, §7.6). */
    recompute_due_at: timestamptz('recompute_due_at'),
    recompute_attempts: smallint('recompute_attempts').notNull().default(0),
    last_recomputed_at: timestamptz('last_recomputed_at'),
    last_recompute_error: text('last_recompute_error'),
    rules_version: integer('rules_version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_customer_group_slug').on(t.environment_id, t.slug),
    uniqueIndex('ux_customer_group_name').on(t.environment_id, sql`lower(${t.name})`),
    index('ix_customer_group_recompute')
      .on(t.recompute_status)
      .where(sql`${t.recompute_status} in ('queued','failed')`),
    check('customer_group_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check(
      'customer_group_description_length',
      sql`${t.description} IS NULL OR char_length(${t.description}) <= 1000`,
    ),
    check('customer_group_kind_valid', sql`${t.kind} IN ('static','rule_based')`),
    check('customer_group_status_valid', sql`${t.status} IN ('active','archived')`),
    check(
      'customer_group_recompute_status_valid',
      sql`${t.recompute_status} IN ('idle','queued','running','failed')`,
    ),
    check('customer_group_color', sql`${t.color} IS NULL OR ${t.color} ~ '^#[0-9a-f]{6}$'`),
    check(
      'customer_group_rules_iff_rule_based',
      sql`(${t.kind} = 'rule_based') = (${t.rules} IS NOT NULL)`,
    ),
    check(
      'customer_group_auto_assign_static',
      sql`NOT ${t.auto_assign_on_signup} OR ${t.kind} = 'static'`,
    ),
  ],
);
export type CustomerGroupRow = typeof customerGroup.$inferSelect;

/** F14 §5.8 `customer_group_member`. Rule members carry the `rules_version` that admitted them. */
export const customerGroupMember = pgTable(
  'customer_group_member',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_group_id: uuid('customer_group_id')
      .notNull()
      .references(() => customerGroup.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    source: text('source').$type<CustomerGroupMemberSource>().notNull(),
    rules_version: integer('rules_version'),
    valid_until: timestamptz('valid_until'),
    added_at: timestamptz('added_at').notNull().defaultNow(),
    added_by_type: text('added_by_type').$type<ActorType>(),
    added_by_id: uuid('added_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.customer_group_id, t.customer_id] }),
    index('ix_cgm_customer').on(t.environment_id, t.customer_id),
    check(
      'customer_group_member_source_valid',
      sql`${t.source} IN ('manual','rule','import','api','signup_default','merge')`,
    ),
  ],
);
export type CustomerGroupMemberRow = typeof customerGroupMember.$inferSelect;
