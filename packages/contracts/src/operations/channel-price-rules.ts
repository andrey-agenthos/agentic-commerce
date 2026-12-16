// F12 §5.10–5.12, §8.7, §9.6 (slice F12.10): channel price rules derive the prices of a target
// channel from a source channel (exchange rate, markup, psychological rounding, margin floor),
// their runs (dry runs with a diff), and the locks that keep a rule away from a variant.
// Handlers: apps/api/src/price-lists/rules.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema } from '../list.js';
import { PriceListScopeSchema } from './price-lists.js';
import { registry } from './registry.js';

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
/** Per-variant outcome of a run or a preview (§8.7.1). */
export const CHANNEL_PRICE_RULE_FLAGS = [
  'locked',
  'no_source_price',
  'no_target_listing',
  'raised_to_margin',
  'below_margin',
  'skipped_margin',
  'unchanged',
  'created',
] as const;

const Id = z.string().min(1).max(300);
/** A decimal that may be negative, at most four places. */
const Percent = (min: number, max: number) =>
  z
    .string()
    .regex(/^-?\d{1,4}(\.\d{1,4})?$/)
    .refine((value) => Number(value) >= min && Number(value) <= max, {
      error: `between ${String(min)} and ${String(max)}`,
    });
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Rate = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,10})?$/)
  .refine((value) => Number(value) > 0, { error: 'greater than 0' });

export const ChannelPriceRuleCountsSchema = z.object({
  evaluated: z.number().int(),
  updated: z.number().int(),
  unchanged: z.number().int(),
  created: z.number().int(),
  skipped_locked: z.number().int(),
  skipped_margin: z.number().int(),
  raised_to_margin: z.number().int(),
  flagged_margin: z.number().int(),
  skipped_no_source_price: z.number().int(),
  skipped_no_target: z.number().int(),
  errors: z.number().int(),
});
export type ChannelPriceRuleCounts = z.infer<typeof ChannelPriceRuleCountsSchema>;

export const ChannelPriceRuleRunSchema = z.object({
  /** `cpx_…` */
  id: z.string(),
  /** `cpr_…` */
  rule_id: z.string(),
  trigger: z.enum(CHANNEL_PRICE_RULE_RUN_TRIGGERS),
  dry_run: z.boolean(),
  status: z.enum(CHANNEL_PRICE_RULE_RUN_STATUSES),
  /** The effective rate incl. `rate_adjust_percent`, ten decimals. */
  rate_used: z.string().nullable(),
  rate_effective_from: z.iso.datetime().nullable(),
  /** `var_…`; null = the whole scope. */
  variant_ids: z.array(z.string()).nullable(),
  counts: ChannelPriceRuleCountsSchema,
  /** `ast_…` once the diff is an F09 asset; until then `has_diff` and `channel_price_rule_run.diff`. */
  diff_asset_id: z.string().nullable(),
  has_diff: z.boolean(),
  errors: z.array(z.object({ variant_id: z.string(), code: z.string(), message: z.string() })),
  started_at: z.iso.datetime().nullable(),
  finished_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});
export type ChannelPriceRuleRun = z.infer<typeof ChannelPriceRuleRunSchema>;

export const ChannelPriceRuleSchema = z.object({
  /** `cpr_…` */
  id: z.string(),
  name: z.string(),
  source_channel_id: z.string(),
  target_channel_id: z.string(),
  source_currency: z.string(),
  target_currency: z.string(),
  rate_source: z.enum(['fixed', 'exchange_rate']),
  fixed_rate: z.string().nullable(),
  rate_adjust_percent: z.string(),
  markup_percent: z.string(),
  rounding: z.enum(CHANNEL_PRICE_RULE_ROUNDINGS),
  custom_ending: z.string().nullable(),
  rounding_min_price: z.string(),
  apply_to_compare_at: z.boolean(),
  convert_cost: z.boolean(),
  min_margin_percent: z.string().nullable(),
  margin_policy: z.enum(CHANNEL_PRICE_RULE_MARGIN_POLICIES),
  scope: PriceListScopeSchema,
  create_missing_listings: z.boolean(),
  publish_created_listings: z.boolean(),
  mode: z.enum(['auto_sync', 'one_time']),
  sync_on: z.array(z.enum(CHANNEL_PRICE_RULE_SYNC_TRIGGERS)),
  lock_on_manual_edit: z.boolean(),
  max_rate_change_guard_percent: z.string(),
  status: z.enum(CHANNEL_PRICE_RULE_STATUSES),
  /** `RATE_GUARD`, `FAILED_RUNS` or `manual`. */
  paused_reason: z.string().nullable(),
  /** The rate the rule would use now (with `rate_adjust_percent`); null when none is available. */
  current_rate: z.string().nullable(),
  /** The rate of the last executed run, which the FX guard compares with. */
  last_rate: z.string().nullable(),
  last_run_at: z.iso.datetime().nullable(),
  last_run: ChannelPriceRuleRunSchema.nullable(),
  lock_count: z.number().int(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type ChannelPriceRule = z.infer<typeof ChannelPriceRuleSchema>;

export const ChannelPriceLockSchema = z.object({
  channel_id: z.string(),
  variant_id: z.string(),
  sku: z.string().nullable(),
  product_id: z.string(),
  product_name: z.string(),
  reason: z.enum(CHANNEL_PRICE_LOCK_REASONS),
  note: z.string().nullable(),
  locked_at: z.iso.datetime(),
  locked_by: z.object({ type: z.string(), id: z.string().nullable() }).nullable(),
});
export type ChannelPriceLock = z.infer<typeof ChannelPriceLockSchema>;

/** The writable fields of a rule (§5.10). */
const RuleFields = {
  name: z.string().trim().min(1).max(100).optional(),
  rate_source: z.enum(['fixed', 'exchange_rate']).optional(),
  fixed_rate: Rate.nullable().optional(),
  rate_adjust_percent: Percent(-50, 50).optional(),
  markup_percent: Percent(-90, 1000).optional(),
  rounding: z.enum(CHANNEL_PRICE_RULE_ROUNDINGS).optional(),
  custom_ending: z
    .string()
    .regex(/^\d{1,2}(\.\d{1,4})?$/)
    .nullable()
    .optional(),
  rounding_min_price: Money.optional(),
  apply_to_compare_at: z.boolean().optional(),
  convert_cost: z.boolean().optional(),
  min_margin_percent: Percent(0, 99).nullable().optional(),
  margin_policy: z.enum(CHANNEL_PRICE_RULE_MARGIN_POLICIES).optional(),
  scope: PriceListScopeSchema.optional(),
  create_missing_listings: z.boolean().optional(),
  publish_created_listings: z.boolean().optional(),
  mode: z.enum(['auto_sync', 'one_time']).optional(),
  sync_on: z.array(z.enum(CHANNEL_PRICE_RULE_SYNC_TRIGGERS)).max(3).optional(),
  lock_on_manual_edit: z.boolean().optional(),
  max_rate_change_guard_percent: Percent(0, 100).optional(),
};

const TOOLSETS = ['pricing'];

export const channelPriceRuleList = registry.define({
  name: 'channel_price_rule.list',
  surface: 'admin',
  kind: 'get',
  title: 'List channel price rules',
  summary:
    'The rules that derive channel prices from another channel, with the rate they would use now and their last run. Filter by status, source or target channel.',
  input: z.object({
    status: z.array(z.enum(CHANNEL_PRICE_RULE_STATUSES)).optional(),
    source_channel_id: Id.optional(),
    target_channel_id: Id.optional(),
  }),
  output: z.object({ items: z.array(ChannelPriceRuleSchema) }),
  permissions: ['price_lists:read'],
  http: { method: 'GET', path: '/channel-price-rule' },
  toolsets: TOOLSETS,
});

export const channelPriceRuleGet = registry.define({
  name: 'channel_price_rule.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a channel price rule',
  summary: 'One rule by id (`cpr_…`) with its current rate and last run.',
  input: z.object({ id: Id }),
  output: ChannelPriceRuleSchema,
  permissions: ['price_lists:read'],
  toolsets: TOOLSETS,
});

export const channelPriceRuleCreate = registry.define({
  name: 'channel_price_rule.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a channel price rule',
  summary:
    'Creates a draft rule that derives the prices of `target_channel_id` from `source_channel_id`: source price × rate × (1 + markup), psychologically rounded, with an optional margin floor over the converted cost. One active or paused rule per target channel (PRICE_RULE_TARGET_TAKEN on activation); rules may chain up to three deep but never form a cycle (PRICE_RULE_CYCLE). A fixed rate needs `fixed_rate`; `custom_ending` rounding needs `custom_ending`.',
  input: z.object({
    ...RuleFields,
    source_channel_id: Id,
    target_channel_id: Id,
  }),
  output: ChannelPriceRuleSchema,
  permissions: ['price_lists:write', 'products:write'],
  toolsets: TOOLSETS,
});

export const channelPriceRuleUpdate = registry.define({
  name: 'channel_price_rule.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a channel price rule',
  summary:
    'Changes the fields of a rule. The source and target channels may change while the rule is a draft. Active rules apply the change at their next run.',
  input: z.object({
    id: Id,
    ...RuleFields,
    source_channel_id: Id.optional(),
    target_channel_id: Id.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: ChannelPriceRuleSchema,
  permissions: ['price_lists:write', 'products:write'],
  supportsExpectedVersion: true,
  toolsets: TOOLSETS,
});

export const channelPriceRuleActivate = registry.define({
  name: 'channel_price_rule.activate',
  surface: 'admin',
  kind: 'action',
  title: 'Activate a channel price rule',
  summary:
    'Draft → active, and (unless `run_now` is false) runs the rule over its whole scope at once. A one-time rule returns to draft after that run. PRICE_RULE_TARGET_TAKEN when another rule is active or paused for the target channel.',
  input: z.object({ id: Id, run_now: z.boolean().default(true) }),
  output: z.object({ rule: ChannelPriceRuleSchema, run: ChannelPriceRuleRunSchema.nullable() }),
  permissions: ['price_lists:write', 'products:write'],
  toolsets: TOOLSETS,
});

export const channelPriceRuleDeactivate = registry.define({
  name: 'channel_price_rule.deactivate',
  surface: 'admin',
  kind: 'action',
  title: 'Deactivate a channel price rule',
  summary:
    'Active or paused → draft: the rule stops writing prices. Prices it wrote and its locks stay.',
  input: z.object({ id: Id }),
  output: ChannelPriceRuleSchema,
  permissions: ['price_lists:write', 'products:write'],
  idempotent: true,
  toolsets: TOOLSETS,
});

export const channelPriceRulePause = registry.define({
  name: 'channel_price_rule.pause',
  surface: 'admin',
  kind: 'action',
  title: 'Pause a channel price rule',
  summary: 'Active → paused (`paused_reason = manual`): automatic runs stop until resumed.',
  input: z.object({ id: Id }),
  output: ChannelPriceRuleSchema,
  permissions: ['price_lists:write', 'products:write'],
  idempotent: true,
  toolsets: TOOLSETS,
});

export const channelPriceRuleResume = registry.define({
  name: 'channel_price_rule.resume',
  surface: 'admin',
  kind: 'action',
  title: 'Resume a channel price rule',
  summary:
    'Paused → active. A rule paused by the exchange-rate guard needs `confirm_rate: true` (else RATE_CONFIRMATION_REQUIRED); the confirmed rate becomes the guard reference and the rule runs over its whole scope.',
  input: z.object({ id: Id, confirm_rate: z.boolean().optional() }),
  output: z.object({ rule: ChannelPriceRuleSchema, run: ChannelPriceRuleRunSchema.nullable() }),
  permissions: ['price_lists:write', 'products:write'],
  toolsets: TOOLSETS,
});

export const channelPriceRuleDelete = registry.define({
  name: 'channel_price_rule.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a channel price rule',
  summary:
    'Deletes a draft or paused rule with its run history. Prices it wrote stay. `delete_locks` also removes the locks of its target channel.',
  input: z.object({ id: Id, delete_locks: z.coerce.boolean().optional() }),
  output: z.object({ ok: z.literal(true) }),
  permissions: ['price_lists:write', 'products:write'],
  destructive: true,
  toolsets: TOOLSETS,
});

export const channelPriceRuleRun = registry.define({
  name: 'channel_price_rule.run',
  surface: 'admin',
  kind: 'action',
  title: 'Run a channel price rule',
  summary:
    'Runs a rule now over its scope or over `variant_ids`: converts, rounds and applies the margin floor, skips locked variants, and writes the target listings through the catalog (price history source `price_rule`). `dry_run: true` writes nothing and keeps the diff. The run is returned when it ends; PRICE_RULE_RUN_IN_PROGRESS while another run of the rule is running.',
  input: z.object({
    id: Id,
    dry_run: z.boolean().default(false),
    variant_ids: z.array(Id).min(1).max(1000).optional(),
  }),
  output: ChannelPriceRuleRunSchema,
  permissions: ['price_lists:write', 'products:write'],
  toolsets: TOOLSETS,
});

const PreviewItemSchema = z.object({
  variant_id: z.string(),
  sku: z.string().nullable(),
  product_name: z.string(),
  source_price: z.string().nullable(),
  rate: z.string().nullable(),
  /** source × rate × (1 + markup), before rounding. */
  raw: z.string().nullable(),
  rounded: z.string().nullable(),
  cost: z.string().nullable(),
  /** Net margin over the converted cost, percent; null without cost. */
  margin_percent: z.string().nullable(),
  result: z.string().nullable(),
  current_price: z.string().nullable(),
  compare_at: z.string().nullable(),
  flags: z.array(z.enum(CHANNEL_PRICE_RULE_FLAGS)),
});

export const channelPriceRulePreview = registry.define({
  name: 'channel_price_rule.preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview a channel price rule',
  summary:
    'What a rule (saved with `id`, or unsaved fields with the two channels) would write for up to 50 variants: a sample of its scope or `variant_ids`. Nothing is written.',
  input: z.object({
    id: Id.optional(),
    ...RuleFields,
    source_channel_id: Id.optional(),
    target_channel_id: Id.optional(),
    sample_size: z.number().int().min(1).max(50).default(20),
    variant_ids: z.array(Id).min(1).max(50).optional(),
  }),
  output: z.object({ items: z.array(PreviewItemSchema), rate: z.string().nullable() }),
  permissions: ['price_lists:read'],
  http: { method: 'POST', path: '/channel-price-rule/preview' },
  toolsets: TOOLSETS,
});

export const channelPriceRuleRunList = registry.define({
  name: 'channel_price_rule_run.list',
  surface: 'admin',
  kind: 'get',
  title: 'List the runs of a channel price rule',
  summary: 'The runs of one rule, newest first (at most 100).',
  input: z.object({
    rule_id: Id,
    first: z.coerce.number().int().min(1).max(100).default(20),
  }),
  output: z.object({ items: z.array(ChannelPriceRuleRunSchema) }),
  permissions: ['price_lists:read'],
  http: { method: 'GET', path: '/channel-price-rule/{rule_id}/runs' },
  toolsets: TOOLSETS,
});

export const channelPriceRuleRunGet = registry.define({
  name: 'channel_price_rule_run.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a channel price rule run',
  summary: 'One run (`cpx_…`) with its counts and errors.',
  input: z.object({ id: Id }),
  output: ChannelPriceRuleRunSchema,
  permissions: ['price_lists:read'],
  toolsets: TOOLSETS,
});

export const channelPriceRuleRunDiff = registry.define({
  name: 'channel_price_rule_run.diff',
  surface: 'admin',
  kind: 'read_action',
  title: 'Download the diff of a channel price rule run',
  summary:
    'The CSV of what a run changed (or, for a dry run, would change): variant, SKU, old and new price, compare-at and cost, and flags.',
  input: z.object({ id: Id }),
  output: z.object({
    filename: z.string(),
    content_type: z.literal('text/csv'),
    content: z.string(),
  }),
  permissions: ['price_lists:read'],
  toolsets: TOOLSETS,
});

export const channelPriceLockList = registry.define({
  name: 'channel_price_lock.list',
  surface: 'admin',
  kind: 'get',
  title: 'List channel price locks',
  summary:
    'The variants of a channel that channel price rules leave alone, with why and since when. `search` matches SKU and product name.',
  input: z.object({
    channel_id: Id,
    variant_id: Id.optional(),
    reason: z.enum(CHANNEL_PRICE_LOCK_REASONS).optional(),
    search: z.string().max(100).optional(),
    first: z.coerce.number().int().min(1).max(500).default(100),
  }),
  output: z.object({ items: z.array(ChannelPriceLockSchema) }),
  permissions: ['price_lists:read'],
  http: { method: 'GET', path: '/channel-price-lock' },
  toolsets: TOOLSETS,
});

const LockChange = z.object({
  channel_id: Id,
  variant_ids: z.array(Id).min(1).max(500),
});

export const channelPriceLockSet = registry.define({
  name: 'channel_price_lock.set',
  surface: 'admin',
  kind: 'action',
  title: 'Lock channel prices',
  summary:
    'Keeps channel price rules away from variants in a channel (`reason` explicit by default). Locking a locked variant keeps the lock.',
  input: LockChange.extend({
    reason: z.enum(CHANNEL_PRICE_LOCK_REASONS).default('explicit'),
    note: z.string().max(500).optional(),
  }),
  output: z.object({ locked: z.number().int(), unchanged: z.number().int() }),
  permissions: ['price_lists:write'],
  http: { method: 'POST', path: '/channel-price-lock/set' },
  toolsets: TOOLSETS,
});

export const channelPriceLockRemove = registry.define({
  name: 'channel_price_lock.remove',
  surface: 'admin',
  kind: 'action',
  title: 'Unlock channel prices',
  summary: 'Lets channel price rules write the variants again from their next run.',
  input: LockChange,
  output: z.object({ removed: z.number().int() }),
  permissions: ['price_lists:write'],
  http: { method: 'POST', path: '/channel-price-lock/remove' },
  toolsets: TOOLSETS,
});

// ---- events (§10.1) -------------------------------------------------------------------------

const EVENT = { emitterModule: 'F12', requiredPermission: 'price_lists:read' };

const sampleRun: ChannelPriceRuleRun = {
  id: 'cpx_sample',
  rule_id: 'cpr_sample',
  trigger: 'manual',
  dry_run: false,
  status: 'completed',
  rate_used: '0.2372520000',
  rate_effective_from: '2026-12-01T00:00:00.000Z',
  variant_ids: null,
  counts: {
    evaluated: 3,
    updated: 2,
    unchanged: 0,
    created: 0,
    skipped_locked: 1,
    skipped_margin: 0,
    raised_to_margin: 0,
    flagged_margin: 0,
    skipped_no_source_price: 0,
    skipped_no_target: 0,
    errors: 0,
  },
  diff_asset_id: null,
  has_diff: true,
  errors: [],
  started_at: '2026-12-01T03:00:00.000Z',
  finished_at: '2026-12-01T03:00:01.000Z',
  created_at: '2026-12-01T03:00:00.000Z',
};

const sampleRule: ChannelPriceRule = {
  id: 'cpr_sample',
  name: 'PL → EU',
  source_channel_id: 'chn_sample_pl',
  target_channel_id: 'chn_sample_eu',
  source_currency: 'PLN',
  target_currency: 'EUR',
  rate_source: 'exchange_rate',
  fixed_rate: null,
  rate_adjust_percent: '2.0000',
  markup_percent: '5.0000',
  rounding: 'up_to_99',
  custom_ending: null,
  rounding_min_price: '0.0000',
  apply_to_compare_at: true,
  convert_cost: true,
  min_margin_percent: null,
  margin_policy: 'raise_to_min_margin',
  scope: { all: true },
  create_missing_listings: false,
  publish_created_listings: false,
  mode: 'auto_sync',
  sync_on: ['source_price_changed', 'exchange_rate_updated'],
  lock_on_manual_edit: true,
  max_rate_change_guard_percent: '10.0000',
  status: 'active',
  paused_reason: null,
  current_rate: '0.2372520000',
  last_rate: '0.2372520000',
  last_run_at: '2026-12-01T03:00:01.000Z',
  last_run: sampleRun,
  lock_count: 1,
  version: 2,
  created_at: '2026-11-30T10:00:00.000Z',
  updated_at: '2026-12-01T03:00:01.000Z',
};

const RuleEventData = z.object({ rule: ChannelPriceRuleSchema });

export const channelPriceRuleCreated = eventRegistry.define({
  type: 'channel_price_rule.created',
  ...EVENT,
  subjectType: 'channel_price_rule',
  description: 'A channel price rule was created (as a draft).',
  data: RuleEventData,
  sample: { rule: sampleRule },
});

export const channelPriceRuleUpdated = eventRegistry.define({
  type: 'channel_price_rule.updated',
  ...EVENT,
  subjectType: 'channel_price_rule',
  description:
    'A channel price rule changed: its fields or its status (activate, deactivate, pause, resume, or paused by the exchange-rate guard).',
  data: RuleEventData,
  sample: { rule: sampleRule },
});

export const channelPriceRuleDeleted = eventRegistry.define({
  type: 'channel_price_rule.deleted',
  ...EVENT,
  subjectType: 'channel_price_rule',
  description: 'A channel price rule was deleted with its runs.',
  data: z.object({ id: z.string(), name: z.string(), locks_deleted: z.number().int() }),
  sample: { id: 'cpr_sample', name: 'PL → EU', locks_deleted: 0 },
});

export const channelPriceRuleRunCompleted = eventRegistry.define({
  type: 'channel_price_rule.run_completed',
  ...EVENT,
  subjectType: 'channel_price_rule',
  description:
    'A run of a channel price rule ended (completed, with warnings, failed or cancelled by the exchange-rate guard), dry runs included.',
  data: z.object({ run: ChannelPriceRuleRunSchema }),
  sample: { run: sampleRun },
});

export const channelPriceLockChanged = eventRegistry.define({
  type: 'channel_price_lock.changed',
  ...EVENT,
  subjectType: 'channel',
  description:
    'Variants of a channel were locked or unlocked for channel price rules, by hand or automatically after a manual price edit.',
  data: z.object({
    channel_id: z.string(),
    variant_ids: z.array(z.string()),
    action: z.enum(['locked', 'unlocked']),
    reason: z.enum(CHANNEL_PRICE_LOCK_REASONS).nullable(),
  }),
  sample: {
    channel_id: 'chn_sample_eu',
    variant_ids: ['var_sample'],
    action: 'locked',
    reason: 'manual_edit',
  },
});
