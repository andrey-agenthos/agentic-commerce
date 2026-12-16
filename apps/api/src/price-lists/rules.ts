// F12 §5.10–5.12, §7.3–7.4, §8.7 (slice F12.10): channel price rules, their runs and locks. The
// arithmetic is in `rules-engine.ts`; target listings are written through F07
// (`ChannelListingWriter`) and rates come from F05 (`ExchangeRateLookup`).
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  parseRate,
  priceListError,
  type ChannelPriceLock,
  type ChannelPriceRule,
  type ChannelPriceRuleCounts,
  type ChannelPriceRuleRun,
  type PriceListScope,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emit, writeAudit } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { estimateDisplayPrices } from '../taxes/calculation.js';
import { parseDecimal } from '../taxes/engine/money.js';
import { inScope, type ListScope, type VariantInput } from './engine.js';
import type { ChannelPriceChange, PriceListDependencies, ScopeFacts } from './ports.js';
import {
  effectiveRate,
  money,
  planVariant,
  type NetFactor,
  type RuleMath,
  type VariantPlan,
} from './rules-engine.js';
import { scopeToApi } from './support.js';

export type RuleRow = typeof schema.channelPriceRule.$inferSelect;
export type RunRow = typeof schema.channelPriceRuleRun.$inferSelect;
export type RunTrigger = RunRow['trigger'];

export const rulePublicId = (id: string) => encodePublicId('cpr', id);
export const runPublicId = (id: string) => encodePublicId('cpx', id);
const iso = (value: Date | null) => (value === null ? null : value.toISOString());
const RATE_ONE = 10n ** 10n;
const formatRate10 = (value: bigint) =>
  `${(value / RATE_ONE).toString()}.${(value % RATE_ONE).toString().padStart(10, '0')}`;
const BATCH = 500;
/** §5.10: A→B→C is allowed, never deeper than three channels in a chain. */
const MAX_CHAIN = 3;

export const EMPTY_COUNTS: ChannelPriceRuleCounts = {
  evaluated: 0,
  updated: 0,
  unchanged: 0,
  created: 0,
  skipped_locked: 0,
  skipped_margin: 0,
  raised_to_margin: 0,
  flagged_margin: 0,
  skipped_no_source_price: 0,
  skipped_no_target: 0,
  errors: 0,
};

export type ChannelInfo = { id: string; currency: string; decimals: number };

export async function channelInfo(id: string, field: string): Promise<ChannelInfo> {
  const rows = await db.execute<{ id: string; currency: string; decimals: number | null }>(sql`
    select c.id, c.currency_code as currency, cur.decimals
    from channel c left join currency cur on cur.code = c.currency_code
    where c.id = ${id}::uuid`);
  const row = rows.rows[0];
  if (!row) throw new ApiError({ code: 'NOT_FOUND', field, details: { resource: 'channel' } });
  return { id: row.id, currency: row.currency, decimals: row.decimals ?? 2 };
}

export function decodeChannel(ref: string, field: string): string {
  const id = decodePublicId('chn', ref);
  if (id === undefined) throw new ApiError({ code: 'NOT_FOUND', field });
  return id;
}

export async function findRule(ref: string, lock = false): Promise<RuleRow> {
  const id = decodePublicId('cpr', ref);
  if (id === undefined)
    throw new ApiError({
      code: 'NOT_FOUND',
      field: 'id',
      details: { resource: 'channel_price_rule' },
    });
  const query = db
    .select()
    .from(schema.channelPriceRule)
    .where(sql`${schema.channelPriceRule.id} = ${id}`)
    .limit(1);
  const row = (await (lock ? query.for('update') : query))[0];
  if (!row)
    throw new ApiError({
      code: 'NOT_FOUND',
      field: 'id',
      details: { resource: 'channel_price_rule' },
    });
  return row;
}

/** The effective rate of a rule now (with `rate_adjust_percent`), or null when none exists. */
export async function ruleRate(
  deps: PriceListDependencies,
  rule: Pick<RuleRow, 'rate_source' | 'fixed_rate' | 'rate_adjust_percent'>,
  source: ChannelInfo,
  target: ChannelInfo,
  at: Date,
): Promise<{ rate: bigint; effective_from: Date | null } | null> {
  let base: { rate: bigint; effective_from: Date | null } | null;
  if (source.currency === target.currency) base = { rate: RATE_ONE, effective_from: null };
  else if (rule.rate_source === 'fixed')
    base =
      rule.fixed_rate === null ? null : { rate: parseRate(rule.fixed_rate), effective_from: null };
  else {
    const found = await deps.rates.rate(source.currency, target.currency, at);
    base = found ? { rate: parseRate(found.rate), effective_from: found.effective_from } : null;
  }
  if (!base) return null;
  return {
    rate: effectiveRate(base.rate, parseDecimal(rule.rate_adjust_percent)),
    effective_from: base.effective_from,
  };
}

export function ruleMath(rule: RuleRow, rate: bigint, decimals: number): RuleMath {
  return {
    rate,
    markup: parseDecimal(rule.markup_percent),
    rounding: rule.rounding,
    customEnding: rule.custom_ending === null ? null : parseDecimal(rule.custom_ending),
    roundingMinPrice: parseDecimal(rule.rounding_min_price),
    applyToCompareAt: rule.apply_to_compare_at,
    convertCost: rule.convert_cost,
    minMargin: rule.min_margin_percent === null ? null : parseDecimal(rule.min_margin_percent),
    marginPolicy: rule.margin_policy,
    decimals,
  };
}

/** PRICE_RULE_CYCLE (§5.10): `source → target` must not close a loop nor chain past three channels. */
export async function assertNoCycle(ruleId: string | null, source: string, target: string) {
  const rows = await db
    .select({
      id: schema.channelPriceRule.id,
      source: schema.channelPriceRule.source_channel_id,
      target: schema.channelPriceRule.target_channel_id,
    })
    .from(schema.channelPriceRule);
  const edges = rows
    .filter((row) => row.id !== ruleId)
    .map((row) => [row.source, row.target] as const)
    .concat([[source, target] as const]);
  const next = (from: string) => edges.filter(([s]) => s === from).map(([, t]) => t);
  const prev = (to: string) => edges.filter(([, t]) => t === to).map(([s]) => s);
  // A cycle: `source` is reachable from `target`.
  const seen = new Set<string>();
  const stack = [target];
  while (stack.length > 0) {
    const at = stack.pop() as string;
    if (at === source) throw priceListError('PRICE_RULE_CYCLE', 'target_channel_id');
    if (seen.has(at)) continue;
    seen.add(at);
    stack.push(...next(at));
  }
  // The longest chain through the new edge (edges, not channels: A→B→C is two edges).
  const depth = (node: string, step: (n: string) => string[]): number =>
    Math.max(0, ...step(node).map((n) => 1 + depth(n, step)));
  if (depth(source, prev) + 1 + depth(target, next) > MAX_CHAIN - 1) {
    throw priceListError('PRICE_RULE_CYCLE', 'target_channel_id', { reason: 'chain_too_deep' });
  }
}

export async function assertTargetFree(rule: RuleRow): Promise<void> {
  const rows = await db.execute(sql`
    select 1 from channel_price_rule
    where target_channel_id = ${rule.target_channel_id}::uuid and status <> 'draft' and id <> ${rule.id}::uuid`);
  if (rows.rows.length > 0) throw priceListError('PRICE_RULE_TARGET_TAKEN', 'target_channel_id');
}

export function presentRun(row: RunRow): ChannelPriceRuleRun {
  return {
    id: runPublicId(row.id),
    rule_id: rulePublicId(row.channel_price_rule_id),
    trigger: row.trigger,
    dry_run: row.dry_run,
    status: row.status,
    rate_used: row.rate_used,
    rate_effective_from: iso(row.rate_effective_from),
    variant_ids: row.variant_ids ? row.variant_ids.map((id) => encodePublicId('var', id)) : null,
    counts: { ...EMPTY_COUNTS, ...row.counts },
    diff_asset_id: row.diff_asset_id ? encodePublicId('ast', row.diff_asset_id) : null,
    has_diff: row.diff_csv !== null || row.diff_asset_id !== null,
    errors: row.errors.map((error) => ({
      ...error,
      variant_id: encodePublicId('var', error.variant_id),
    })),
    started_at: iso(row.started_at),
    finished_at: iso(row.finished_at),
    created_at: row.created_at.toISOString(),
  };
}

export async function presentRule(
  deps: PriceListDependencies,
  row: RuleRow,
): Promise<ChannelPriceRule> {
  const source = await channelInfo(row.source_channel_id, 'source_channel_id');
  const target = await channelInfo(row.target_channel_id, 'target_channel_id');
  const rate = await ruleRate(deps, row, source, target, deps.now());
  const lastRun = row.last_run_id
    ? (
        await db
          .select()
          .from(schema.channelPriceRuleRun)
          .where(sql`${schema.channelPriceRuleRun.id} = ${row.last_run_id}`)
          .limit(1)
      )[0]
    : undefined;
  const locks = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from channel_price_lock where channel_id = ${row.target_channel_id}::uuid`);
  return {
    id: rulePublicId(row.id),
    name: row.name,
    source_channel_id: encodePublicId('chn', row.source_channel_id),
    target_channel_id: encodePublicId('chn', row.target_channel_id),
    source_currency: source.currency,
    target_currency: target.currency,
    rate_source: row.rate_source,
    fixed_rate: row.fixed_rate,
    rate_adjust_percent: row.rate_adjust_percent,
    markup_percent: row.markup_percent,
    rounding: row.rounding,
    custom_ending: row.custom_ending,
    rounding_min_price: row.rounding_min_price,
    apply_to_compare_at: row.apply_to_compare_at,
    convert_cost: row.convert_cost,
    min_margin_percent: row.min_margin_percent,
    margin_policy: row.margin_policy,
    scope: scopeToApi(row.scope),
    create_missing_listings: row.create_missing_listings,
    publish_created_listings: row.publish_created_listings,
    mode: row.mode,
    sync_on: row.sync_on as ChannelPriceRule['sync_on'],
    lock_on_manual_edit: row.lock_on_manual_edit,
    max_rate_change_guard_percent: row.max_rate_change_guard_percent,
    status: row.status,
    paused_reason: row.paused_reason,
    current_rate: rate ? formatRate10(rate.rate) : null,
    last_rate: row.last_rate,
    last_run_at: iso(row.last_run_at),
    last_run: lastRun ? presentRun(lastRun) : null,
    lock_count: locks.rows[0]?.n ?? 0,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function presentLocks(
  deps: PriceListDependencies,
  rows: (typeof schema.channelPriceLock.$inferSelect)[],
): Promise<ChannelPriceLock[]> {
  const variants = await deps.catalog.variants(rows.map((row) => row.variant_id));
  return rows.map((row) => {
    const variant = variants.get(row.variant_id);
    return {
      channel_id: encodePublicId('chn', row.channel_id),
      variant_id: encodePublicId('var', row.variant_id),
      sku: variant?.sku ?? null,
      product_id: variant ? encodePublicId('prd', variant.product_id) : '',
      product_name: variant?.product_name ?? '',
      reason: row.reason,
      note: row.note,
      locked_at: row.locked_at.toISOString(),
      locked_by: row.locked_by_type ? { type: row.locked_by_type, id: row.locked_by_id } : null,
    };
  });
}

/** The variants of a rule's scope among `candidates` (gift cards never: fixed denominations). */
export async function scopedVariants(
  deps: PriceListDependencies,
  scope: PriceListScope | ListScope,
  candidates: readonly string[],
) {
  const stored = scope;
  const variants = await deps.catalog.variants(candidates);
  const needsFacts =
    (stored.category_ids?.length ?? 0) > 0 ||
    (stored.collection_ids?.length ?? 0) > 0 ||
    (stored.exclude?.collection_ids?.length ?? 0) > 0;
  const facts = needsFacts
    ? await deps.catalog.scopeFacts(candidates)
    : new Map<string, ScopeFacts>();
  return candidates.flatMap((id) => {
    const variant = variants.get(id);
    if (!variant || variant.is_gift_card) return [];
    const input: VariantInput = {
      variant_id: id,
      product_id: variant.product_id,
      is_gift_card: false,
      product_type_id: variant.product_type_id,
      brand_id: variant.brand_id,
      scope: facts.get(id),
    };
    return inScope(stored, input) ? [variant] : [];
  });
}

/** Net of 100.0000 per variant in the target channel (BR-F12-65); 100 when taxes are unknown. */
async function netFactors(
  deps: PriceListDependencies,
  channelId: string,
  variantIds: readonly string[],
): Promise<Map<string, NetFactor>> {
  const out = new Map<string, NetFactor>();
  const classes = await deps.taxClasses.forVariants(variantIds);
  try {
    const prices = await estimateDisplayPrices(
      channelId,
      undefined,
      variantIds.map((id) => ({
        amount: 1_000_000n,
        tax_class_id: classes.get(id) ?? null,
        gift_card: false,
      })),
    );
    variantIds.forEach((id, index) => {
      const net = prices[index]?.net;
      out.set(id, { net100: net === undefined ? 1_000_000n : parseDecimal(net) });
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    for (const id of variantIds) out.set(id, { net100: 1_000_000n });
  }
  return out;
}

export type PlannedVariant = {
  variant_id: string;
  sku: string | null;
  product_name: string;
  source_price: string | null;
  current: { price: string | null; compare_at: string | null; cost: string | null } | undefined;
  plan: VariantPlan;
};

/** §8.7.1 for one batch of variants, without writing. */
export async function planBatch(
  deps: PriceListDependencies,
  rule: RuleRow,
  math: RuleMath,
  source: ChannelInfo,
  target: ChannelInfo,
  variantIds: readonly string[],
): Promise<PlannedVariant[]> {
  const variants = await scopedVariants(deps, rule.scope, variantIds);
  const ids = variants.map((variant) => variant.variant_id);
  if (ids.length === 0) return [];
  const [sources, targets, factors] = await Promise.all([
    deps.catalog.listings(source.id, ids),
    deps.catalog.listings(target.id, ids),
    netFactors(deps, target.id, ids),
  ]);
  const locks = await db.execute<{ variant_id: string }>(sql`
    select variant_id from channel_price_lock
    where channel_id = ${target.id}::uuid and variant_id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  const locked = new Set(locks.rows.map((row) => row.variant_id));
  return variants.map((variant) => {
    const id = variant.variant_id;
    const current = targets.get(id);
    return {
      variant_id: id,
      sku: variant.sku,
      product_name: variant.product_name,
      source_price: sources.get(id)?.price ?? null,
      current,
      plan: planVariant({
        rule: math,
        source: sources.get(id),
        target: current,
        locked: locked.has(id),
        createMissing: rule.create_missing_listings,
        factor: factors.get(id) ?? { net100: 1_000_000n },
      }),
    };
  });
}

const csvCell = (value: string | null | undefined) => {
  const text = value ?? '';
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const DIFF_HEADER = [
  'variant_id',
  'sku',
  'product',
  'old_price',
  'new_price',
  'old_compare_at',
  'new_compare_at',
  'old_cost',
  'new_cost',
  'flags',
];

function diffLine(item: PlannedVariant, decimals: number): string {
  const p = item.plan;
  return [
    encodePublicId('var', item.variant_id),
    item.sku,
    item.product_name,
    item.current?.price ?? null,
    money(p.price, decimals),
    item.current?.compare_at ?? null,
    money(p.compareAt, decimals),
    item.current?.cost ?? null,
    money(p.cost, decimals),
    p.flags.join('|'),
  ]
    .map(csvCell)
    .join(',');
}

function tally(counts: ChannelPriceRuleCounts, plan: VariantPlan) {
  counts.evaluated += 1;
  const has = (flag: VariantPlan['flags'][number]) => plan.flags.includes(flag);
  if (has('no_source_price')) counts.skipped_no_source_price += 1;
  else if (has('locked')) counts.skipped_locked += 1;
  else if (has('no_target_listing')) counts.skipped_no_target += 1;
  else if (has('skipped_margin')) counts.skipped_margin += 1;
  else if (has('unchanged')) counts.unchanged += 1;
  else if (has('created')) counts.created += 1;
  else counts.updated += 1;
  if (has('raised_to_margin')) counts.raised_to_margin += 1;
  if (has('below_margin')) counts.flagged_margin += 1;
}

const AUTOMATIC: readonly RunTrigger[] = ['source_price_changed', 'exchange_rate_updated', 'daily'];

/**
 * `run_rule(rule, trigger, variant_ids?, dry_run)` of §8.7.1, in the caller's transaction. Runs of
 * one rule are serialized by the rule's row lock (PRICE_RULE_RUN_IN_PROGRESS when it is held).
 */
export async function executeRun(
  deps: PriceListDependencies,
  context: OperationContext,
  ruleId: string,
  options: { trigger: RunTrigger; dryRun: boolean; variantIds?: readonly string[] | undefined },
): Promise<{ rule: RuleRow; run: RunRow }> {
  let rule: RuleRow;
  try {
    rule = await db.transaction(async () => {
      const [row] = await db
        .select()
        .from(schema.channelPriceRule)
        .where(sql`${schema.channelPriceRule.id} = ${ruleId}`)
        .for('update', { noWait: true });
      if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      return row;
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw priceListError('PRICE_RULE_RUN_IN_PROGRESS', 'id');
  }
  const at = deps.now();
  const actor = context.principal.actor;
  const source = await channelInfo(rule.source_channel_id, 'source_channel_id');
  const target = await channelInfo(rule.target_channel_id, 'target_channel_id');
  const rate = await ruleRate(deps, rule, source, target, at);
  const counts: ChannelPriceRuleCounts = { ...EMPTY_COUNTS };
  const errors: { variant_id: string; code: string; message: string }[] = [];
  let status: RunRow['status'];
  let diff: string | null = null;
  if (!rate) {
    status = 'failed';
  } else {
    const math = ruleMath(rule, rate.rate, target.decimals);
    const candidates = options.variantIds
      ? [...new Set(options.variantIds)]
      : await deps.catalog.pricedVariants(source.id);
    const lines = [DIFF_HEADER.join(',')];
    for (let index = 0; index < candidates.length; index += BATCH) {
      const planned = await planBatch(
        deps,
        rule,
        math,
        source,
        target,
        candidates.slice(index, index + BATCH),
      );
      const changes: ChannelPriceChange[] = [];
      for (const item of planned) {
        tally(counts, item.plan);
        if (item.plan.flags.length === 0 || item.plan.write)
          lines.push(diffLine(item, target.decimals));
        if (!item.plan.write || item.plan.price === null) continue;
        changes.push({
          variant_id: item.variant_id,
          price: money(item.plan.price, target.decimals) as string,
          compare_at: money(item.plan.compareAt, target.decimals),
          cost: money(item.plan.cost, target.decimals),
          create: item.current === undefined,
        });
      }
      if (!options.dryRun && changes.length > 0) {
        const failures = await deps.listingWriter.write(context, target.id, changes, {
          publish: rule.publish_created_listings,
        });
        for (const [variantId, failure] of failures) {
          counts.errors += 1;
          counts.updated -= 1;
          if (errors.length < 100) errors.push({ variant_id: variantId, ...failure });
        }
      }
    }
    diff = `${lines.join('\n')}\n`;
    status =
      counts.errors > 0 || counts.flagged_margin > 0 || counts.skipped_no_source_price > 0
        ? 'completed_with_warnings'
        : 'completed';
  }
  if (!rate) {
    errors.push({ variant_id: '', code: 'PRICE_RULE_RATE_NOT_FOUND', message: '' });
  }
  const [run] = await db
    .insert(schema.channelPriceRuleRun)
    .values({
      environment_id: rule.environment_id,
      channel_price_rule_id: rule.id,
      trigger: options.trigger,
      dry_run: options.dryRun,
      status,
      rate_used: rate ? formatRate10(rate.rate) : null,
      rate_effective_from: rate?.effective_from ?? null,
      variant_ids: options.variantIds ? [...options.variantIds] : null,
      counts,
      diff_csv: diff,
      errors: errors.filter((error) => error.variant_id !== ''),
      started_at: at,
      finished_at: deps.now(),
      created_by_type: actor.type as RunRow['created_by_type'],
      created_by_id: actor.id,
    })
    .returning();
  if (!run) throw new ApiError({ code: 'INTERNAL' });
  const automatic = AUTOMATIC.includes(options.trigger);
  const failedRuns = status === 'failed' && automatic ? rule.failed_runs + 1 : 0;
  const patch: Partial<typeof schema.channelPriceRule.$inferInsert> = {};
  if (!options.dryRun) {
    patch.last_run_id = run.id;
    patch.last_run_at = run.finished_at;
    if (rate) patch.last_rate = formatRate10(rate.rate);
    patch.failed_runs = failedRuns;
    if (failedRuns >= 3 && rule.status === 'active') {
      patch.status = 'paused';
      patch.paused_reason = 'FAILED_RUNS';
    }
    if (rule.mode === 'one_time' && status !== 'failed' && rule.status === 'active') {
      patch.status = 'draft';
    }
  }
  if (Object.keys(patch).length > 0) {
    [rule] = (await db
      .update(schema.channelPriceRule)
      .set({ ...patch, version: sql`${schema.channelPriceRule.version} + 1` })
      .where(sql`${schema.channelPriceRule.id} = ${rule.id}`)
      .returning()) as [RuleRow];
  }
  await emit(context, 'channel_price_rule.run_completed', rule.id, { run: presentRun(run) });
  await writeAudit(deps.audit, context, {
    operation: 'channel_price_rule.run',
    action: 'execute',
    resource: { type: 'channel_price_rule', id: rule.id, display: rule.name },
    context: { run_id: runPublicId(run.id), dry_run: run.dry_run, status: run.status, counts },
  });
  if (patch.status !== undefined) {
    await emit(context, 'channel_price_rule.updated', rule.id, {
      rule: await presentRule(deps, rule),
    });
  }
  return { rule, run };
}

export { formatRate10 };
