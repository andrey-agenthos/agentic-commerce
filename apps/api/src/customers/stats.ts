import { newRequestId, type customerStatsRecompute } from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, environmentOf, writeAudit, type EventContext } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { refreshMemberships } from './groups.js';
import { findCustomer } from './lookup.js';
import type { CustomerDependencies, CustomerOrderSummary } from './ports.js';
import { cus, presentCustomers } from './present.js';

// F14 §8.3 customer stats and §8.4 RFM scoring (slice F14.6). Orders come from F18 through the
// `CustomerOrderHistory` port; the stats columns are a cache that only this code writes
// (BR-F14-10), and a stats change never emits `customer.updated`.

/** Amounts are kept as integers of 1/10 000 (the `numeric(19,4)` columns). */
const SCALE = 10_000n;

function toUnits(amount: string): bigint {
  const [whole = '0', fraction = ''] = amount.trim().split('.');
  const negative = whole.startsWith('-');
  const digits =
    BigInt(whole.replace('-', '') || '0') * SCALE +
    BigInt(fraction.padEnd(4, '0').slice(0, 4) || '0');
  return negative ? -digits : digits;
}

function fromUnits(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const text = `${(abs / SCALE).toString()}.${(abs % SCALE).toString().padStart(4, '0')}`;
  return negative ? `-${text}` : text;
}

/** Half away from zero, at 4 decimals. */
function divide(units: bigint, by: bigint): bigint {
  if (by === 0n) return 0n;
  const twice = (units * 2n) / by;
  return twice >= 0n ? (twice + 1n) / 2n : (twice - 1n) / 2n;
}

/** Multiplies by a decimal rate (up to 10 decimals) and rounds to 4. */
function convert(units: bigint, rate: string): bigint {
  const [whole = '0', fraction = ''] = rate.split('.');
  const rateUnits = BigInt(whole) * 10n ** 10n + BigInt(fraction.padEnd(10, '0').slice(0, 10));
  return divide(units * rateUnits, 10n ** 10n);
}

/** JSON with sorted keys: `jsonb` does not keep key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

type CurrencyStats = {
  orders_count: number;
  total_spent: string;
  refunded: string;
  net_spent: string;
  aov: string;
  last_order_at: string;
};

export type StatsResult = {
  changed: boolean;
  row: schema.CustomerRow;
  /** Currencies whose orders were left out of the lifetime value for want of a rate. */
  missingRates: string[];
};

/** `recompute_stats(customer_id)` of F14 §8.3, in the caller's environment transaction. */
export async function recomputeStats(
  deps: CustomerDependencies,
  context: EventContext,
  customerId: string,
): Promise<StatsResult> {
  const now = deps.now();
  const orders = await deps.orders.summariesOf(customerId);
  const perCurrency = new Map<
    string,
    { count: number; total: bigint; refunded: bigint; last: Date }
  >();
  for (const order of orders) {
    const entry = perCurrency.get(order.currency) ?? {
      count: 0,
      total: 0n,
      refunded: 0n,
      last: order.placedAt,
    };
    entry.count += 1;
    entry.total += toUnits(order.total);
    entry.refunded += toUnits(order.refunded);
    if (order.placedAt > entry.last) entry.last = order.placedAt;
    perCurrency.set(order.currency, entry);
  }
  const spendStats: Record<string, CurrencyStats> = {};
  for (const [currency, entry] of perCurrency) {
    const net = entry.total - entry.refunded;
    spendStats[currency] = {
      orders_count: entry.count,
      total_spent: fromUnits(entry.total),
      refunded: fromUnits(entry.refunded),
      net_spent: fromUnits(net),
      aov: fromUnits(divide(net, BigInt(entry.count))),
      last_order_at: entry.last.toISOString(),
    };
  }

  const reporting = orders.length > 0 ? await deps.references.reportingCurrency() : null;
  const rc = reporting ?? orders[0]?.currency ?? null;
  let ltv = 0n;
  let refunded = 0n;
  const missingRates: string[] = [];
  if (rc) {
    for (const [currency, entry] of perCurrency) {
      const net = entry.total - entry.refunded;
      if (currency === rc) {
        ltv += net;
        refunded += entry.refunded;
        continue;
      }
      const rate = await deps.references.exchangeRate(currency, rc, now);
      if (rate === null) {
        missingRates.push(currency);
        continue;
      }
      ltv += convert(net, rate);
      refunded += convert(entry.refunded, rate);
    }
  }
  const count = orders.length;
  const sorted = [...orders].sort((a, b) => a.placedAt.getTime() - b.placedAt.getTime());
  const first: CustomerOrderSummary | undefined = sorted[0];
  const last: CustomerOrderSummary | undefined = sorted.at(-1);
  const returns = await deps.orders.completedReturnsOf(customerId);

  const [before] = await db
    .select()
    .from(schema.customer)
    .where(eq(schema.customer.id, customerId))
    .for('update');
  if (!before) throw new Error('customer stats: customer not found');
  const next = {
    orders_count: count,
    spend_stats: spendStats,
    ltv_amount: fromUnits(ltv),
    ltv_currency: rc,
    aov_amount: fromUnits(divide(ltv, BigInt(Math.max(count, 1)))),
    first_order_at: first?.placedAt ?? null,
    last_order_at: last?.placedAt ?? null,
    last_order_id: last?.id ?? null,
    returns_count: returns,
    refunded_amount: fromUnits(refunded),
  };
  const changed =
    before.orders_count !== next.orders_count ||
    Number(before.ltv_amount) !== Number(next.ltv_amount) ||
    before.ltv_currency !== next.ltv_currency ||
    before.returns_count !== next.returns_count ||
    (before.last_order_at?.getTime() ?? null) !== (next.last_order_at?.getTime() ?? null) ||
    canonical(before.spend_stats) !== canonical(next.spend_stats);
  const [row] = await db
    .update(schema.customer)
    .set({ ...next, stats_refreshed_at: now })
    .where(eq(schema.customer.id, customerId))
    .returning();
  if (!row) throw new Error('customer stats: update');
  if (changed) {
    await emitStats(context, row);
    // §8.5.2 incremental: stats feed rule-based groups (AC-F14-10).
    await refreshMemberships(context, [customerId], now);
  }
  return { changed, row, missingRates };
}

export async function emitStats(context: EventContext, row: schema.CustomerRow): Promise<void> {
  await emit(context, 'customer.stats_updated', row.id, {
    customer_id: cus(row.id),
    orders_count: row.orders_count,
    ltv: { amount: row.ltv_amount, currency: row.ltv_currency },
    aov: { amount: row.aov_amount, currency: row.ltv_currency },
    last_order_at: row.last_order_at ? row.last_order_at.toISOString() : null,
    rfm: {
      recency: row.rfm_recency,
      frequency: row.rfm_frequency,
      monetary: row.rfm_monetary,
      segment: row.rfm_segment,
    },
  });
}

export function statsHandlers(deps: CustomerDependencies) {
  return {
    recompute: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.id, { lock: true, field: 'id' });
      const { row, missingRates } = await recomputeStats(deps, context, customer.id);
      await writeAudit(deps.audit, context, {
        operation: 'customer.stats_recompute',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
        ...(missingRates.length > 0 ? { context: { missing_rates: missingRates } } : {}),
      });
      const [presented] = await presentCustomers([row]);
      if (!presented) throw new Error('customer stats: present');
      return presented;
    }) satisfies OperationHandler<typeof customerStatsRecompute>,
  };
}

// ---------------------------------------------------------------------------------------------
// §8.4 RFM

/** Below this many ordering customers quintiles mean nothing (F14 §8.4). */
export const RFM_MIN_POPULATION = 50;
export const RFM_WINDOW_DAYS = 730;

/** The segment table of F14 §8.4; the first matching row wins. */
const SEGMENT_SQL = sql`case
  when r >= 4 and f >= 4 and m >= 4 then 'champions'
  when r >= 3 and f >= 4 then 'loyal'
  when r <= 2 and f >= 4 and m >= 4 then 'cannot_lose'
  when r <= 2 and f >= 3 then 'at_risk'
  when r >= 4 and f between 2 and 3 then 'potential_loyalist'
  when r >= 4 and f = 1 then 'new'
  when r = 3 and f = 1 then 'promising'
  when r = 3 and f between 2 and 3 then 'need_attention'
  when r = 2 and f <= 2 then 'about_to_sleep'
  when r = 1 and f between 2 and 3 then 'hibernating'
  else 'lost' end`;

/**
 * Scores every customer of the current environment (F14 §8.4). Quintiles are rank based
 * (`ceil(5 × cume_dist)`), so equal values share a score. Customers whose last order is older
 * than the window score against the population's thresholds with R = 1 and land in `lost`.
 * Returns how many customers were scored.
 */
export async function scoreRfm(now: Date): Promise<number> {
  const since = new Date(now.getTime() - RFM_WINDOW_DAYS * 86_400_000);
  const counted = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from customer
     where status in ('active','disabled') and last_order_at >= ${since}`);
  const population = counted.rows[0]?.n ?? 0;
  if (population < RFM_MIN_POPULATION) {
    const reset = await db.execute(sql`
      update customer set rfm_recency = null, rfm_frequency = null, rfm_monetary = null,
             rfm_segment = case when orders_count = 1 then 'new' else null end
       where rfm_recency is not null or rfm_segment is distinct from
             (case when orders_count = 1 then 'new' else null end)`);
    return reset.rowCount ?? 0;
  }
  const scored = await db.execute(sql`
    with pop as (
      select id,
             extract(epoch from (${now}::timestamptz - last_order_at)) as r_raw,
             orders_count as f_raw,
             ltv_amount as m_raw
        from customer
       where status in ('active','disabled') and last_order_at >= ${since}
    ),
    q as (
      select id, f_raw, m_raw,
             6 - ceil(5 * cume_dist() over (order by r_raw asc))::int as r,
             ceil(5 * cume_dist() over (order by f_raw asc))::int as f,
             ceil(5 * cume_dist() over (order by m_raw asc))::int as m
        from pop
    ),
    outside as (
      select c.id, 1 as r,
             coalesce((select max(q.f) from q where q.f_raw <= c.orders_count), 1) as f,
             coalesce((select max(q.m) from q where q.m_raw <= c.ltv_amount), 1) as m
        from customer c
       where c.status in ('active','disabled') and c.orders_count > 0
         and (c.last_order_at is null or c.last_order_at < ${since})
    ),
    scores as (
      select id, r, f, m, ${SEGMENT_SQL} as segment from q
      union all
      select id, r, f, m, 'lost' as segment from outside
    )
    update customer c
       set rfm_recency = s.r, rfm_frequency = s.f, rfm_monetary = s.m, rfm_segment = s.segment
      from scores s
     where c.id = s.id`);
  return scored.rowCount ?? 0;
}

export const RFM_JOB = 'customers.rfm';

/** The nightly run: every environment with ordering customers, each in its own scope. */
export async function rfmTick(now: () => Date = () => new Date()): Promise<number> {
  const environments = await runCrossEnv('customer_rfm_scan', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct c.environment_id, e.organization_id
        from customer c join environment e on e.id = c.environment_id
       where c.orders_count > 0 or c.rfm_segment is not null`);
    return found.rows;
  });
  let scored = 0;
  for (const environment of environments) {
    scored += await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organization_id,
        environmentId: environment.environment_id,
      },
      () => scoreRfm(now()),
    );
  }
  return scored;
}

/** A context for writes made by the system (jobs, consumers). */
export const systemContext = (): EventContext => ({
  requestId: newRequestId(),
  principal: { actor: { type: 'system', id: null } },
});
