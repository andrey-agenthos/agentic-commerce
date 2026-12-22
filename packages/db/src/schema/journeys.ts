// F19 automations (slices F19.13 and F19.14, part 1). Spec: F19 §5.10–5.15.
// Differences from the spec tables, recorded in F19 §16.1:
// - only the columns the campaigns MVP (§1.4) reads; holdout, anonymous visitors, send throttle,
//   schedule window, folder and tags come with F19.14 part 2.
// - `journey_enrollment` has no lease columns: the Postgres engine takes a row lock for one
//   transaction instead. `next_step_at` is the business "next step at" time (EP-5).
// - `journey_step_execution` is not partitioned yet; its key is unique per environment.
// - `journey_signal` is the engine's inbox of domain events (not in the spec tables).
// Only the Postgres engine adapter reads or writes `scheduled_wakeup` (EP-4).
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { customer } from './customers.js';

export const journey = pgTable(
  'journey',
  {
    ...standardColumns(),
    environment_id: environmentId(),
    name: text('name').notNull(),
    description: text('description'),
    status: text('status').notNull().default('draft'),
    active_version_id: uuid('active_version_id'),
    draft_version_id: uuid('draft_version_id'),
    trigger_type: text('trigger_type').notNull(),
    message_class: text('message_class').notNull().default('marketing'),
    transactional_justification: text('transactional_justification'),
    priority: smallint('priority').notNull().default(50),
    default_topic_id: uuid('default_topic_id'),
    entry_stats: jsonb('entry_stats').$type<Record<string, number>>().notNull().default({}),
    recipe_key: text('recipe_key'),
    recipe_version: integer('recipe_version'),
    recipe_settings: jsonb('recipe_settings').$type<Record<string, unknown>>(),
    /** Where the canvas cards stand (§5.10): drawing only, never read by the executor. */
    layout: jsonb('layout').$type<Record<string, { x: number; y: number }>>(),
    activated_at: timestamptz('activated_at'),
    paused_at: timestamptz('paused_at'),
    stopped_at: timestamptz('stopped_at'),
    archived_at: timestamptz('archived_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('journey_status_idx').on(t.environment_id, t.status),
    uniqueIndex('journey_recipe_key_idx')
      .on(t.environment_id, t.recipe_key)
      .where(sql`${t.recipe_key} is not null and ${t.status} in ('active', 'paused')`),
  ],
);

/** A published or superseded row changes only its status (trigger `journey_version_immutable`). */
export const journeyVersion = pgTable(
  'journey_version',
  {
    ...standardColumns(),
    environment_id: environmentId(),
    journey_id: uuid('journey_id')
      .notNull()
      .references(() => journey.id, { onDelete: 'cascade' }),
    version_number: integer('version_number').notNull(),
    status: text('status').notNull().default('draft'),
    trigger_type: text('trigger_type').notNull(),
    trigger_config: jsonb('trigger_config').notNull(),
    entry_filter: jsonb('entry_filter'),
    re_entry_policy: text('re_entry_policy').notNull().default('never'),
    re_entry_cooldown_seconds: integer('re_entry_cooldown_seconds'),
    concurrency_key: text('concurrency_key'),
    concurrency_conflict: text('concurrency_conflict').notNull().default('skip'),
    exit_conditions: jsonb('exit_conditions').notNull().default([]),
    goal: jsonb('goal'),
    graph: jsonb('graph').notNull(),
    validation: jsonb('validation').notNull().default({ errors: [], warnings: [] }),
    migration_policy: text('migration_policy'),
    change_note: text('change_note'),
    published_at: timestamptz('published_at'),
    published_by_type: text('published_by_type'),
    published_by_id: uuid('published_by_id'),
    graph_hash: text('graph_hash').notNull(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('journey_version_number_idx').on(t.environment_id, t.journey_id, t.version_number),
  ],
);

export const journeyEnrollment = pgTable(
  'journey_enrollment',
  {
    ...standardColumns(),
    environment_id: environmentId(),
    journey_id: uuid('journey_id')
      .notNull()
      .references(() => journey.id, { onDelete: 'cascade' }),
    journey_version_id: uuid('journey_version_id')
      .notNull()
      .references(() => journeyVersion.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    concurrency_value: text('concurrency_value').notNull().default(''),
    status: text('status').notNull().default('active'),
    engine: text('engine').notNull().default('postgres'),
    current_node_id: text('current_node_id'),
    waiting_for: jsonb('waiting_for').$type<Record<string, unknown>>(),
    next_step_at: timestamptz('next_step_at'),
    context: jsonb('context').$type<Record<string, unknown>>().notNull().default({}),
    trigger_type: text('trigger_type').notNull(),
    trigger_event_id: uuid('trigger_event_id'),
    trigger_subject_type: text('trigger_subject_type'),
    trigger_subject_id: text('trigger_subject_id'),
    entered_at: timestamptz('entered_at').notNull().defaultNow(),
    exited_at: timestamptz('exited_at'),
    exit_reason: text('exit_reason'),
    exit_detail: jsonb('exit_detail').$type<Record<string, unknown>>(),
    is_test: boolean('is_test').notNull().default(false),
    goal_deadline_at: timestamptz('goal_deadline_at'),
    converted_at: timestamptz('converted_at'),
    conversion_detail: jsonb('conversion_detail').$type<Record<string, unknown>>(),
    messages_sent: smallint('messages_sent').notNull().default(0),
    step_count: integer('step_count').notNull().default(0),
    last_step_at: timestamptz('last_step_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('journey_enrollment_active_idx')
      .on(t.environment_id, t.journey_id, t.customer_id, t.concurrency_value)
      .where(sql`${t.status} in ('active', 'waiting')`),
    uniqueIndex('journey_enrollment_trigger_idx')
      .on(t.environment_id, t.journey_id, t.trigger_event_id)
      .where(sql`${t.trigger_event_id} is not null`),
    index('journey_enrollment_customer_idx').on(t.environment_id, t.customer_id, t.status),
    index('journey_enrollment_journey_idx').on(t.environment_id, t.journey_id, t.status),
  ],
);

export const journeyStepExecution = pgTable(
  'journey_step_execution',
  {
    id: standardColumns().id,
    environment_id: environmentId(),
    enrollment_id: uuid('enrollment_id')
      .notNull()
      .references(() => journeyEnrollment.id, { onDelete: 'cascade' }),
    journey_id: uuid('journey_id').notNull(),
    journey_version_id: uuid('journey_version_id').notNull(),
    node_id: text('node_id').notNull(),
    node_type: text('node_type').notNull(),
    visit_no: smallint('visit_no').notNull().default(1),
    idempotency_key: text('idempotency_key').notNull(),
    status: text('status').notNull(),
    outcome_port: text('outcome_port'),
    output: jsonb('output').$type<Record<string, unknown>>(),
    skip_reason: text('skip_reason'),
    error_code: text('error_code'),
    error_message: text('error_message'),
    started_at: timestamptz('started_at').notNull().defaultNow(),
    finished_at: timestamptz('finished_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('journey_step_execution_key_idx').on(t.environment_id, t.idempotency_key),
    index('journey_step_execution_enrollment_idx').on(
      t.environment_id,
      t.enrollment_id,
      t.started_at,
    ),
  ],
);

export const journeyNodeStat = pgTable(
  'journey_node_stat',
  {
    environment_id: environmentId(),
    journey_version_id: uuid('journey_version_id')
      .notNull()
      .references(() => journeyVersion.id, { onDelete: 'cascade' }),
    node_id: text('node_id').notNull(),
    journey_id: uuid('journey_id').notNull(),
    entered: bigint('entered', { mode: 'number' }).notNull().default(0),
    completed: bigint('completed', { mode: 'number' }).notNull().default(0),
    waiting_now: bigint('waiting_now', { mode: 'number' }).notNull().default(0),
    skipped: bigint('skipped', { mode: 'number' }).notNull().default(0),
    failed: bigint('failed', { mode: 'number' }).notNull().default(0),
    exited_here: bigint('exited_here', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.journey_version_id, t.node_id] }),
  ],
);

/** Engine state of the Postgres executor. Nothing else reads or writes it (EP-4). */
export const scheduledWakeup = pgTable(
  'scheduled_wakeup',
  {
    id: standardColumns().id,
    environment_id: environmentId(),
    kind: text('kind').notNull(),
    enrollment_id: uuid('enrollment_id')
      .notNull()
      .references(() => journeyEnrollment.id, { onDelete: 'cascade' }),
    node_id: text('node_id'),
    wake_at: timestamptz('wake_at').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    last_error: text('last_error'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    // Deviation from 01 T-1 (F19 §5.14): the timer scanner reads across environments.
    index('scheduled_wakeup_due_idx')
      .on(t.wake_at)
      .where(sql`${t.status} = 'pending'`),
    index('scheduled_wakeup_enrollment_idx')
      .on(t.environment_id, t.enrollment_id)
      .where(sql`${t.status} = 'pending'`),
  ],
);

/** Domain events waiting to be matched against automations (entry, exit, goal). */
export const journeySignal = pgTable(
  'journey_signal',
  {
    environment_id: environmentId(),
    event_id: uuid('event_id').notNull(),
    event_type: text('event_type').notNull(),
    subject_type: text('subject_type'),
    subject_id: text('subject_id'),
    channel_id: uuid('channel_id'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    occurred_at: timestamptz('occurred_at').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    last_error: text('last_error'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.event_id] }),
    index('journey_signal_pending_idx')
      .on(t.environment_id, t.created_at)
      .where(sql`${t.status} = 'pending'`),
  ],
);
