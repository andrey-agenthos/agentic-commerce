import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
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
import { newId } from '../id.js';
import { channel } from './channels.js';
import { asset } from './media.js';
import { productVariant } from './products.js';
import type { PriceListScope } from './price-lists.js';
import { environment } from './tenancy.js';

// F12 §5.10–5.12, slice F12.10: channel price rules derive the prices of a target channel from a
// source channel (exchange rate, markup, psychological rounding, margin floor), their runs, and the
// locks that keep a rule away from a variant. `channel_price_rule_signal` is the queue the worker's
// event consumer fills (F07 `variant.price_changed`, F05 `exchange_rate.updated`) and the API's
// `price_rules.tick` job drains (BR-F12-62, BR-F12-63).

export const CHANNEL_PRICE_RULE_RATE_SOURCES = ['fixed', 'exchange_rate'] as const;
export const CHANNEL_PRICE_RULE_ROUNDINGS = [
  'none',
  'nearest_minor',
  'nearest_unit',
  'up_to_99',
  'up_to_95',
  'up_to_90',
  'up_to_00',
  'nearest_5',
  'nearest_10',
  'custom_ending',
] as const;
export const CHANNEL_PRICE_RULE_MARGIN_POLICIES = [
  'raise_to_min_margin',
  'skip',
  'apply_and_flag',
] as const;
export const CHANNEL_PRICE_RULE_MODES = ['auto_sync', 'one_time'] as const;
export const CHANNEL_PRICE_RULE_SYNC_TRIGGERS = [
  'source_price_changed',
  'exchange_rate_updated',
  'daily',
] as const;
export const CHANNEL_PRICE_RULE_STATUSES = ['draft', 'active', 'paused'] as const;
export const CHANNEL_PRICE_RULE_RUN_TRIGGERS = [
  'manual',
  'source_price_changed',
  'exchange_rate_updated',
  'daily',
  'rule_activated',
  'channel_create',
] as const;
export const CHANNEL_PRICE_RULE_RUN_STATUSES = [
  'queued',
  'running',
  'completed',
  'completed_with_warnings',
  'failed',
  'cancelled',
] as const;
export const CHANNEL_PRICE_LOCK_REASONS = ['manual_edit', 'explicit', 'import'] as const;
export const CHANNEL_PRICE_RULE_SIGNAL_KINDS = ['price_changed', 'rate_updated'] as const;

export type ChannelPriceRuleRunCounts = {
  evaluated: number;
  updated: number;
  unchanged: number;
  created: number;
  skipped_locked: number;
  skipped_margin: number;
  raised_to_margin: number;
  flagged_margin: number;
  skipped_no_source_price: number;
  skipped_no_target: number;
  errors: number;
};

export type ChannelPriceRuleRunError = { variant_id: string; code: string; message: string };

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

export const channelPriceRule = pgTable(
  'channel_price_rule',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    source_channel_id: uuid('source_channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    target_channel_id: uuid('target_channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    rate_source: text('rate_source', { enum: CHANNEL_PRICE_RULE_RATE_SOURCES })
      .notNull()
      .default('exchange_rate'),
    fixed_rate: numeric('fixed_rate', { precision: 20, scale: 10 }),
    rate_adjust_percent: numeric('rate_adjust_percent', { precision: 7, scale: 4 })
      .notNull()
      .default('0'),
    markup_percent: numeric('markup_percent', { precision: 7, scale: 4 }).notNull().default('0'),
    rounding: text('rounding', { enum: CHANNEL_PRICE_RULE_ROUNDINGS })
      .notNull()
      .default('up_to_99'),
    custom_ending: numeric('custom_ending', { precision: 6, scale: 4 }),
    rounding_min_price: numeric('rounding_min_price', { precision: 19, scale: 4 })
      .notNull()
      .default('0'),
    apply_to_compare_at: boolean('apply_to_compare_at').notNull().default(true),
    convert_cost: boolean('convert_cost').notNull().default(true),
    min_margin_percent: numeric('min_margin_percent', { precision: 7, scale: 4 }),
    margin_policy: text('margin_policy', { enum: CHANNEL_PRICE_RULE_MARGIN_POLICIES })
      .notNull()
      .default('raise_to_min_margin'),
    scope: jsonb('scope').$type<PriceListScope>().notNull().default({ all: true }),
    create_missing_listings: boolean('create_missing_listings').notNull().default(false),
    publish_created_listings: boolean('publish_created_listings').notNull().default(false),
    mode: text('mode', { enum: CHANNEL_PRICE_RULE_MODES }).notNull().default('auto_sync'),
    sync_on: text('sync_on')
      .array()
      .notNull()
      .default(sql`'{source_price_changed,exchange_rate_updated}'::text[]`),
    lock_on_manual_edit: boolean('lock_on_manual_edit').notNull().default(true),
    max_rate_change_guard_percent: numeric('max_rate_change_guard_percent', {
      precision: 7,
      scale: 4,
    })
      .notNull()
      .default('10'),
    status: text('status', { enum: CHANNEL_PRICE_RULE_STATUSES }).notNull().default('draft'),
    paused_reason: text('paused_reason'),
    /** The run whose rate the FX guard compares with (no FK: runs reference their rule). */
    last_run_id: uuid('last_run_id'),
    last_run_at: timestamptz('last_run_at'),
    /** The effective rate of the last executed run (BR-F12-64). */
    last_rate: numeric('last_rate', { precision: 20, scale: 10 }),
    /** Consecutive failed automatic runs; three pause the rule (§7.3). */
    failed_runs: integer('failed_runs').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_cpr_target')
      .on(t.environment_id, t.target_channel_id)
      .where(sql`${t.status} <> 'draft'`),
    index('ix_cpr_source').on(t.environment_id, t.source_channel_id, t.status),
    oneOf('channel_price_rule_rate_source_enum', t.rate_source, CHANNEL_PRICE_RULE_RATE_SOURCES),
    oneOf('channel_price_rule_rounding_enum', t.rounding, CHANNEL_PRICE_RULE_ROUNDINGS),
    oneOf(
      'channel_price_rule_margin_policy_enum',
      t.margin_policy,
      CHANNEL_PRICE_RULE_MARGIN_POLICIES,
    ),
    oneOf('channel_price_rule_mode_enum', t.mode, CHANNEL_PRICE_RULE_MODES),
    oneOf('channel_price_rule_status_enum', t.status, CHANNEL_PRICE_RULE_STATUSES),
    check('channel_price_rule_name_length', sql`char_length(${t.name}) between 1 and 100`),
    check('channel_price_rule_channels', sql`${t.source_channel_id} <> ${t.target_channel_id}`),
    check(
      'channel_price_rule_fixed_rate',
      sql`(${t.rate_source} <> 'fixed' or ${t.fixed_rate} is not null) and (${t.fixed_rate} is null or ${t.fixed_rate} > 0)`,
    ),
    check(
      'channel_price_rule_custom_ending',
      sql`(${t.rounding} = 'custom_ending') = (${t.custom_ending} is not null)
        and (${t.custom_ending} is null or (${t.custom_ending} >= 0 and ${t.custom_ending} < 100))`,
    ),
    check(
      'channel_price_rule_ranges',
      sql`${t.rate_adjust_percent} between -50 and 50
        and ${t.markup_percent} between -90 and 1000
        and (${t.min_margin_percent} is null or ${t.min_margin_percent} between 0 and 99)
        and ${t.max_rate_change_guard_percent} between 0 and 100
        and ${t.rounding_min_price} >= 0`,
    ),
    check(
      'channel_price_rule_sync_on',
      sql`${t.sync_on} <@ array['source_price_changed', 'exchange_rate_updated', 'daily']::text[]`,
    ),
    check('channel_price_rule_scope_object', sql`jsonb_typeof(${t.scope}) = 'object'`),
  ],
);

export const channelPriceRuleRun = pgTable(
  'channel_price_rule_run',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel_price_rule_id: uuid('channel_price_rule_id')
      .notNull()
      .references(() => channelPriceRule.id, { onDelete: 'cascade' }),
    trigger: text('trigger', { enum: CHANNEL_PRICE_RULE_RUN_TRIGGERS }).notNull(),
    dry_run: boolean('dry_run').notNull().default(false),
    status: text('status', { enum: CHANNEL_PRICE_RULE_RUN_STATUSES }).notNull().default('queued'),
    rate_used: numeric('rate_used', { precision: 20, scale: 10 }),
    rate_effective_from: timestamptz('rate_effective_from'),
    /** Incremental runs (source price changes); NULL = the whole scope. */
    variant_ids: uuid('variant_ids').array(),
    counts: jsonb('counts').$type<Partial<ChannelPriceRuleRunCounts>>().notNull().default({}),
    diff_asset_id: uuid('diff_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    /** The diff as CSV until a generated file can become an F09 asset (F12 §5.12 note). */
    diff_csv: text('diff_csv'),
    bulk_operation_id: uuid('bulk_operation_id'),
    errors: jsonb('errors').$type<ChannelPriceRuleRunError[]>().notNull().default([]),
    started_at: timestamptz('started_at'),
    finished_at: timestamptz('finished_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_cprr_rule').on(t.environment_id, t.channel_price_rule_id, t.started_at.desc()),
    oneOf('channel_price_rule_run_trigger_enum', t.trigger, CHANNEL_PRICE_RULE_RUN_TRIGGERS),
    oneOf('channel_price_rule_run_status_enum', t.status, CHANNEL_PRICE_RULE_RUN_STATUSES),
    check(
      'channel_price_rule_run_variant_limit',
      sql`${t.variant_ids} is null or cardinality(${t.variant_ids}) <= 1000`,
    ),
  ],
);

export const channelPriceLock = pgTable(
  'channel_price_lock',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    reason: text('reason', { enum: CHANNEL_PRICE_LOCK_REASONS }).notNull(),
    note: text('note'),
    locked_at: timestamptz('locked_at').notNull().defaultNow(),
    locked_by_type: text('locked_by_type').$type<ActorType>(),
    locked_by_id: uuid('locked_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.channel_id, t.variant_id] }),
    oneOf('channel_price_lock_reason_enum', t.reason, CHANNEL_PRICE_LOCK_REASONS),
    check('channel_price_lock_note_length', sql`char_length(${t.note}) <= 500`),
  ],
);

export const channelPriceRuleSignal = pgTable(
  'channel_price_rule_signal',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: CHANNEL_PRICE_RULE_SIGNAL_KINDS }).notNull(),
    /** price_changed: the channel and variant, and the F07 `cause` of the change. */
    channel_id: uuid('channel_id'),
    variant_id: uuid('variant_id'),
    cause: text('cause'),
    /** rate_updated: the pair and whether F05 flagged it anomalous. */
    base_currency: text('base_currency'),
    quote_currency: text('quote_currency'),
    anomaly: boolean('anomaly').notNull().default(false),
    requested_at: timestamptz('requested_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_cprs_requested').on(t.environment_id, t.requested_at),
    oneOf('channel_price_rule_signal_kind_enum', t.kind, CHANNEL_PRICE_RULE_SIGNAL_KINDS),
  ],
);
