// F12 §10.2, BR-F12-62 – BR-F12-64 (slice F12.10): the `price_rules.tick` job. The worker's event
// consumer queues F07 `variant.price_changed` and F05 `exchange_rate.updated` as rows of
// `channel_price_rule_signal`; this tick drains them per environment:
//
// - a manual price change in the target channel of a rule with `lock_on_manual_edit` locks the
//   variant at once (`reason = manual_edit`);
// - price changes in the source channel of an active auto-sync rule run it incrementally once the
//   change is 60 s old (debounce), in batches of at most 1 000 variants;
// - a rate update of the rule's pair runs it over its whole scope, unless the FX guard trips (or F05
//   flagged the rate anomalous): then the rule is paused with `RATE_GUARD` and nothing changes;
// - rules with the `daily` trigger run once a day from 03:00 (UTC until store time zones reach F12).
import { randomUUID } from 'node:crypto';
import { parseRate } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, writeAudit } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { PriceListDependencies } from './ports.js';
import {
  channelInfo,
  executeRun,
  presentRule,
  presentRun,
  ruleRate,
  scopedVariants,
  type RuleRow,
} from './rules.js';
import { setLocks } from './rules.handlers.js';
import { guardTripped } from './rules-engine.js';
import { parseDecimal } from '../taxes/engine/money.js';

export const PRICE_RULES_TICK_JOB = 'price_rules.tick';
const DEBOUNCE_MS = 60_000;
const INCREMENTAL_LIMIT = 1000;
const DAILY_HOUR_UTC = 3;

type Environment = { environment_id: string; organization_id: string; store_id: string };

/** The context of the tick's writes: the system, with the rights the rules act with. */
export function systemRuleContext(env: Environment): OperationContext {
  return {
    requestId: `req_${randomUUID().replaceAll('-', '')}`,
    operation: PRICE_RULES_TICK_JOB,
    inputHash: '',
    principal: {
      actor: { type: 'system', id: null },
      organizationId: env.organization_id,
      environmentId: env.environment_id,
      environmentAccess: 'all',
      permissions: new Set(['price_lists:write', 'products:write']),
    },
    scope: {
      kind: 'environment',
      organizationId: env.organization_id,
      environmentId: env.environment_id,
    },
    environment: {
      id: env.environment_id,
      organizationId: env.organization_id,
      storeId: env.store_id,
      kind: 'production',
      status: 'active',
    },
    apiVersion: '',
    request: { ip: null, userAgent: null },
    response: {},
  } as unknown as OperationContext;
}

const sync = (rule: RuleRow, trigger: string) =>
  rule.status === 'active' && rule.mode === 'auto_sync' && rule.sync_on.includes(trigger);

/** Pauses a rule for the FX guard and records a cancelled run (§7.4), announcing both. */
async function pauseForGuard(
  deps: PriceListDependencies,
  context: OperationContext,
  rule: RuleRow,
  rate: string | null,
) {
  const [paused] = (await db
    .update(schema.channelPriceRule)
    .set({
      status: 'paused',
      paused_reason: 'RATE_GUARD',
      version: sql`${schema.channelPriceRule.version} + 1`,
    })
    .where(sql`${schema.channelPriceRule.id} = ${rule.id}`)
    .returning()) as [RuleRow];
  const at = deps.now();
  const [run] = await db
    .insert(schema.channelPriceRuleRun)
    .values({
      environment_id: rule.environment_id,
      channel_price_rule_id: rule.id,
      trigger: 'exchange_rate_updated',
      status: 'cancelled',
      rate_used: rate,
      errors: [],
      started_at: at,
      finished_at: at,
      created_by_type: 'system',
    })
    .returning();
  if (run)
    await emit(context, 'channel_price_rule.run_completed', rule.id, { run: presentRun(run) });
  await emit(context, 'channel_price_rule.updated', rule.id, {
    rule: await presentRule(deps, paused),
  });
  await writeAudit(deps.audit, context, {
    operation: 'channel_price_rule.pause',
    action: 'update',
    resource: { type: 'channel_price_rule', id: rule.id, display: rule.name },
    before: rule,
    after: paused,
    context: { reason: 'RATE_GUARD', rate },
  });
}

/** One environment's queue and due daily runs, inside its scope. Returns the runs started. */
export async function drainEnvironment(
  deps: PriceListDependencies,
  context: OperationContext,
): Promise<number> {
  const now = deps.now();
  let runs = 0;
  const rules = await db.select().from(schema.channelPriceRule);
  const signals = await db
    .select()
    .from(schema.channelPriceRuleSignal)
    .orderBy(schema.channelPriceRuleSignal.requested_at)
    .for('update', { skipLocked: true });

  // 1. Manual edits in target channels lock at once (BR-F12-62); the row stays for the debounce.
  const fresh = signals.filter((s) => s.kind === 'price_changed' && s.cause !== 'done');
  const byTarget = new Map<string, Set<string>>();
  for (const signal of fresh) {
    if (signal.cause === 'price_rule' || !signal.channel_id || !signal.variant_id) continue;
    const ids = byTarget.get(signal.channel_id) ?? new Set<string>();
    ids.add(signal.variant_id);
    byTarget.set(signal.channel_id, ids);
  }
  for (const [channelId, ids] of byTarget) {
    const rule = rules.find(
      (r) => r.target_channel_id === channelId && r.status !== 'draft' && r.lock_on_manual_edit,
    );
    if (!rule) continue;
    const scoped = await scopedVariants(deps, rule.scope, [...ids]);
    await setLocks(
      deps,
      context,
      channelId,
      scoped.map((v) => v.variant_id),
      'manual_edit',
      null,
    );
  }
  if (fresh.length > 0) {
    await db.execute(sql`
      update channel_price_rule_signal set cause = 'done'
      where id in (${sql.join(
        fresh.map((s) => sql`${s.id}::uuid`),
        sql`, `,
      )})`);
  }

  // 2. Source price changes, debounced (BR-F12-63).
  const due = signals.filter(
    (s) => s.kind === 'price_changed' && now.getTime() - s.requested_at.getTime() >= DEBOUNCE_MS,
  );
  const bySource = new Map<string, Set<string>>();
  for (const signal of due) {
    if (!signal.channel_id || !signal.variant_id) continue;
    const ids = bySource.get(signal.channel_id) ?? new Set<string>();
    ids.add(signal.variant_id);
    bySource.set(signal.channel_id, ids);
  }
  for (const [channelId, ids] of bySource) {
    for (const rule of rules.filter(
      (r) => r.source_channel_id === channelId && sync(r, 'source_price_changed'),
    )) {
      const all = [...ids];
      for (let at = 0; at < all.length; at += INCREMENTAL_LIMIT) {
        await executeRun(deps, context, rule.id, {
          trigger: 'source_price_changed',
          dryRun: false,
          variantIds: all.slice(at, at + INCREMENTAL_LIMIT),
        });
        runs += 1;
      }
    }
  }

  // 3. Rate updates: full runs behind the FX guard (BR-F12-64).
  const rates = signals.filter((s) => s.kind === 'rate_updated');
  const handled = new Set<string>();
  for (const signal of rates) {
    for (const rule of rules) {
      if (handled.has(rule.id) || !sync(rule, 'exchange_rate_updated')) continue;
      if (rule.rate_source !== 'exchange_rate') continue;
      const source = await channelInfo(rule.source_channel_id, 'source_channel_id');
      const target = await channelInfo(rule.target_channel_id, 'target_channel_id');
      const pair = [source.currency, target.currency];
      if (!pair.includes(signal.base_currency ?? '') || !pair.includes(signal.quote_currency ?? ''))
        continue;
      if (source.currency === target.currency) continue;
      handled.add(rule.id);
      const rate = await ruleRate(deps, rule, source, target, now);
      const text = rate ? formatRate(rate.rate) : null;
      const last = rule.last_rate === null ? null : parseRate(rule.last_rate);
      if (
        signal.anomaly ||
        (rate && guardTripped(rate.rate, last, parseDecimal(rule.max_rate_change_guard_percent)))
      ) {
        await pauseForGuard(deps, context, rule, text);
        continue;
      }
      await executeRun(deps, context, rule.id, { trigger: 'exchange_rate_updated', dryRun: false });
      runs += 1;
    }
  }

  const finished = [...due, ...rates];
  if (finished.length > 0) {
    await db.execute(sql`
      delete from channel_price_rule_signal where id in (${sql.join(
        finished.map((s) => sql`${s.id}::uuid`),
        sql`, `,
      )})`);
  }

  // 4. Daily full runs from 03:00 (BR-F12-63).
  const dailyFrom = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), DAILY_HOUR_UTC),
  );
  if (now >= dailyFrom) {
    for (const rule of rules) {
      if (!sync(rule, 'daily') || handled.has(rule.id)) continue;
      if (rule.last_run_at && rule.last_run_at >= dailyFrom) continue;
      const current = (
        await db
          .select()
          .from(schema.channelPriceRule)
          .where(sql`${schema.channelPriceRule.id} = ${rule.id}`)
      )[0];
      if (!current || !sync(current, 'daily')) continue;
      if (current.last_run_at && current.last_run_at >= dailyFrom) continue;
      await executeRun(deps, context, rule.id, { trigger: 'daily', dryRun: false });
      runs += 1;
    }
  }
  return runs;
}

const formatRate = (value: bigint) => {
  const one = 10n ** 10n;
  return `${(value / one).toString()}.${(value % one).toString().padStart(10, '0')}`;
};

/** The tick: every environment with queued signals or an active daily rule. */
export function priceRulesTick(deps: PriceListDependencies) {
  return {
    async tick(): Promise<number> {
      const environments = await runCrossEnv('price_rule_signals', async () => {
        const rows = await db.execute<Environment>(sql`
          select e.id as environment_id, e.organization_id, e.store_id from environment e
          where exists (select 1 from channel_price_rule_signal s where s.environment_id = e.id)
             or exists (select 1 from channel_price_rule r where r.environment_id = e.id
                          and r.status = 'active' and 'daily' = any(r.sync_on))`);
        return rows.rows;
      });
      let runs = 0;
      for (const env of environments) {
        runs += await runInScope(
          {
            kind: 'environment',
            organizationId: env.organization_id,
            environmentId: env.environment_id,
          },
          () => drainEnvironment(deps, systemRuleContext(env)),
        );
      }
      return runs;
    },
  };
}
