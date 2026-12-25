import {
  encodePublicId,
  LOYALTY_REDEMPTION_TYPE_VALUES,
  LOYALTY_RULE_REPORT_WINDOW_DAYS,
  type LoyaltyFlow,
  type LoyaltyLiabilityGroup,
  type LoyaltyLiabilityReport,
  type loyaltyReportBreakdown,
  type loyaltyReportLiability,
  type loyaltyReportOverview,
  type loyaltyReportRules,
  type loyaltyReportTierDistribution,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import {
  influencedOrders,
  orderTotalsByMembership,
  type OrderSum,
} from '../orders/loyalty-links.js';
import type { LoyaltyChannels } from './ports.js';

// F20 §8.13, §9.3, §12.2 and §12.10 reports (slice F20.13). Everything is computed from F20's own
// tables: the ledger and lots (balances at a date), members, tiers and tier history, redemptions,
// rewards, earn rules and referrals; revenue comes from F18's `orders/loyalty-links.ts`. Days are
// UTC days.

type ProgramRow = schema.LoyaltyProgramRow;
type RedemptionType = (typeof LOYALTY_REDEMPTION_TYPE_VALUES)[number];
type Granularity = 'day' | 'week' | 'month';

const DAY = 86_400_000;
const PERIOD_DAYS = { '7d': 7, '30d': 30, '90d': 90, '12m': 365 } as const;

// ---------------------------------------------------------------------------------------------
// Dates and money

/** `YYYY-MM-DD` of a UTC instant. */
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const parseDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY);

/** The instant balances are taken at: the end of the `as_of` UTC day, or now for today. */
function asOfInstant(asOf: string | undefined, now: Date): { day: string; at: Date } {
  const today = dayOf(now);
  if (asOf === undefined || asOf === today) return { day: today, at: now };
  if (asOf > today) throw invalid('as_of', 'in_future');
  return { day: asOf, at: new Date(addDays(parseDay(asOf), 1).getTime() - 1) };
}

/** A decimal string with up to 4 places as an integer of 1e-4 units. */
function units4(value: string): bigint {
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = value.replace('-', '').split('.');
  const scaled = BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0').slice(0, 4));
  return negative ? -scaled : scaled;
}

/** `numerator / denominator` rounded half up (away from zero). */
function roundDiv(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  const quotient = (n * 2n + denominator) / (denominator * 2n);
  return negative ? -quotient : quotient;
}

/** Cents as a 2-place decimal string. */
function cents(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const text = `${String(abs / 100n)}.${String(abs % 100n).padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}

/** points × point value, and the same after the expected breakage (§8.13), to 2 places. */
function valueOf(points: number, pointValue: string, breakagePercent: string | null) {
  const raw = BigInt(points) * units4(pointValue); // 1e-4 units
  const amount = cents(roundDiv(raw * 100n, 10_000n));
  if (breakagePercent === null) return { amount, expected: null };
  const keep = 1_000_000n - units4(breakagePercent); // (100 % − breakage) in 1e-4 percent
  return { amount, expected: cents(roundDiv(raw * keep * 100n, 10_000n * 1_000_000n)) };
}

/** `part / whole` in percent with 2 places; null when `whole` is 0. */
const rate = (part: number, whole: number) =>
  whole === 0 ? null : ((part * 100) / whole).toFixed(2);

/**
 * Runs the queries one after another: the handler's transaction has one connection, which must not
 * get concurrent queries.
 */
async function inOrder<T extends unknown[]>(
  ...tasks: { [K in keyof T]: () => PromiseLike<T[K]> }
): Promise<T> {
  const results: unknown[] = [];
  for (const task of tasks) results.push(await task());
  return results as T;
}

const num = (value: string | number | null | undefined) => Number(value ?? 0);

// ---------------------------------------------------------------------------------------------
// Program

async function requireProgram(environmentId: string): Promise<ProgramRow> {
  const [row] = await db
    .select()
    .from(schema.loyaltyProgram)
    .where(eq(schema.loyaltyProgram.environment_id, environmentId))
    .limit(1);
  if (!row) throw notFound();
  return row;
}

// ---------------------------------------------------------------------------------------------
// Liability (§8.13)

type MemberBalance = {
  member_id: string;
  pending: number;
  available: number;
  debt: number;
};

/**
 * Each member's pending, available and debt points at `at`, rebuilt from the ledger: a lot holds
 * its original points less every allocation of a debit up to `at`; it was pending while its
 * `available_at` was later (or it is still pending now). Debt is what debits did not take from
 * lots and did not write off, less what credits and `debt_settlement` entries repaid.
 */
async function balancesAt(programId: string, at: Date): Promise<MemberBalance[]> {
  const rows = await db.execute<{
    member_id: string;
    pending: string;
    available: string;
    debt: string;
  }>(sql`
    with used as (
      select (a->>'lot_id')::uuid as lot_id, sum((a->>'points')::bigint) as points
      from loyalty_points_ledger d
      cross join lateral jsonb_array_elements(d.lot_allocations) a
      where d.program_id = ${programId} and d.occurred_at <= ${at} and d.lot_allocations is not null
      group by 1
    ),
    lot_at as (
      select lot.member_id,
        (lot.status = 'pending' or lot.available_at is null or lot.available_at > ${at}) as pending,
        lot.points_original - coalesce(u.points, 0) as remaining
      from loyalty_points_lot lot
      join loyalty_points_ledger c on c.id = lot.ledger_entry_id
      left join used u on u.lot_id = lot.id
      where c.program_id = ${programId} and c.occurred_at <= ${at}
    ),
    debt as (
      select member_id,
        sum(case when points < 0
          then unallocated_points - coalesce((breakdown->>'written_off')::bigint, 0) else 0 end)
        - sum(debt_repaid_points)
        - sum(case when entry_type = 'debt_settlement' then -points else 0 end) as debt
      from loyalty_points_ledger
      where program_id = ${programId} and occurred_at <= ${at}
      group by member_id
    )
    select member_id::text as member_id, sum(pending)::bigint::text as pending,
      sum(available)::bigint::text as available, sum(debt)::bigint::text as debt
    from (
      select member_id, case when pending then remaining else 0 end as pending,
        case when pending then 0 else remaining end as available, 0 as debt
      from lot_at
      union all
      select member_id, 0, 0, debt from debt
    ) x
    group by member_id`);
  return rows.rows
    .map((row) => ({
      member_id: row.member_id,
      pending: num(row.pending),
      available: num(row.available),
      debt: num(row.debt),
    }))
    .filter((row) => row.pending !== 0 || row.available !== 0 || row.debt !== 0);
}

type Totals = { pending: number; available: number; debt: number; members: number };

function sumBalances(rows: MemberBalance[]): Totals {
  return rows.reduce(
    (sum, row) => ({
      pending: sum.pending + row.pending,
      available: sum.available + row.available,
      debt: sum.debt + row.debt,
      members: sum.members + 1,
    }),
    { pending: 0, available: 0, debt: 0, members: 0 },
  );
}

const outstandingOf = (totals: Totals) => totals.available + totals.pending - totals.debt;

/** Available points at `at` by the UTC month their lot expires in (`never` for no expiry). */
async function expiringAt(programId: string, at: Date) {
  const rows = await db.execute<{ month: string | null; points: string }>(sql`
    with used as (
      select (a->>'lot_id')::uuid as lot_id, sum((a->>'points')::bigint) as points
      from loyalty_points_ledger d
      cross join lateral jsonb_array_elements(d.lot_allocations) a
      where d.program_id = ${programId} and d.occurred_at <= ${at} and d.lot_allocations is not null
      group by 1
    )
    select to_char(lot.expires_at at time zone 'UTC', 'YYYY-MM') as month,
      sum(lot.points_original - coalesce(u.points, 0))::bigint::text as points
    from loyalty_points_lot lot
    join loyalty_points_ledger c on c.id = lot.ledger_entry_id
    left join used u on u.lot_id = lot.id
    where c.program_id = ${programId} and c.occurred_at <= ${at}
      and lot.status <> 'pending' and lot.available_at is not null and lot.available_at <= ${at}
    group by 1`);
  return rows.rows
    .map((row) => ({ month: row.month, points: num(row.points) }))
    .filter((row) => row.points !== 0);
}

async function liabilityReport(
  program: ProgramRow,
  input: { as_of?: string | undefined; group_by: 'none' | 'channel' | 'tier' },
  context: OperationContext,
): Promise<LoyaltyLiabilityReport> {
  const environment = environmentOf(context);
  const { day, at } = asOfInstant(input.as_of, new Date());
  const balances = await balancesAt(program.id, at);
  const totals = sumBalances(balances);
  const outstanding = outstandingOf(totals);
  const breakage = program.expected_breakage_percent;
  const currency = program.liability_currency;
  const pointValue = program.liability_point_value_amount;
  const value = valueOf(outstanding, pointValue, breakage);

  // Expiring points by month: 12 months from the as-of month; earlier (expiry job pending) counts
  // in the first month.
  const months: string[] = [];
  const start = parseDay(day);
  for (let i = 0; i < 12; i += 1) {
    const month = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
    months.push(month.toISOString().slice(0, 7));
  }
  const expiringPoints = new Map(months.map((month) => [month, 0]));
  let later = 0;
  let never = 0;
  const first = months[0] ?? '';
  const last = months[months.length - 1] ?? '';
  for (const row of await expiringAt(program.id, at)) {
    if (row.month === null) never += row.points;
    else if (row.month > last) later += row.points;
    else {
      const key = row.month < first ? first : row.month;
      expiringPoints.set(key, (expiringPoints.get(key) ?? 0) + row.points);
    }
  }

  return {
    as_of: day,
    as_of_time: at.toISOString(),
    outstanding_points: outstanding,
    pending_points: totals.pending,
    available_points: totals.available,
    debt_points: totals.debt,
    point_value: { amount: pointValue, currency },
    liability: { amount: value.amount, currency },
    expected_breakage_percent: breakage,
    expected_liability: value.expected === null ? null : { amount: value.expected, currency },
    expiring: months.map((month) => {
      const points = expiringPoints.get(month) ?? 0;
      return { month, points, amount: valueOf(points, pointValue, null).amount };
    }),
    expiring_later_points: later,
    never_expiring_points: never,
    by_group:
      input.group_by === 'tier'
        ? await byTier(program, balances, at)
        : input.group_by === 'channel'
          ? await byChannel(program, balances, at)
          : [],
    is_test_data: environment.kind !== 'production',
  };
}

function groupRow(
  key: string | null,
  label: string | null,
  channelIds: string[],
  rows: MemberBalance[],
  pointValue: string,
  currency: string,
  breakage: string | null,
): LoyaltyLiabilityGroup {
  const totals = sumBalances(rows);
  const outstanding = outstandingOf(totals);
  const value = valueOf(outstanding, pointValue, breakage);
  return {
    key,
    label,
    channel_ids: channelIds,
    members: totals.members,
    outstanding_points: outstanding,
    pending_points: totals.pending,
    available_points: totals.available,
    debt_points: totals.debt,
    point_value: { amount: pointValue, currency },
    liability: { amount: value.amount, currency },
    expected_liability: value.expected === null ? null : { amount: value.expected, currency },
  };
}

function groupBy<K>(rows: MemberBalance[], keyOf: (row: MemberBalance) => K) {
  const groups = new Map<K, MemberBalance[]>();
  for (const row of rows) {
    const key = keyOf(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return groups;
}

/** The tier each member held at `at`: the last tier history entry up to then. */
async function tiersAt(at: Date): Promise<Map<string, string>> {
  const rows = await db.execute<{ member_id: string; tier_id: string }>(sql`
    select distinct on (h.member_id) h.member_id::text as member_id, h.to_tier_id::text as tier_id
    from loyalty_tier_history h
    where h.occurred_at <= ${at}
    order by h.member_id, h.occurred_at desc, h.id desc`);
  return new Map(rows.rows.map((row) => [row.member_id, row.tier_id]));
}

async function byTier(program: ProgramRow, balances: MemberBalance[], at: Date) {
  const tiers = await db
    .select()
    .from(schema.loyaltyTier)
    .where(eq(schema.loyaltyTier.program_id, program.id));
  const byId = new Map(tiers.map((tier) => [tier.id, tier]));
  const tierOf = await tiersAt(at);
  const groups = groupBy(balances, (row) => tierOf.get(row.member_id) ?? null);
  const ordered = [...groups.entries()].sort(
    ([a], [b]) => (a ? (byId.get(a)?.rank ?? 99) : -1) - (b ? (byId.get(b)?.rank ?? 99) : -1),
  );
  return ordered.map(([tierId, rows]) =>
    groupRow(
      tierId ? encodePublicId('ltr', tierId) : null,
      tierId ? (byId.get(tierId)?.name ?? null) : null,
      [],
      rows,
      program.liability_point_value_amount,
      program.liability_currency,
      program.expected_breakage_percent,
    ),
  );
}

/**
 * §8.13 per-channel view: F20 does not keep the order channel, so members are split by the
 * currency of their last purchase earn and valued at the point value of the program channel in
 * that currency (the first one by creation when several share it); members without a purchase,
 * or whose currency no program channel has, count in the liability currency at the program value.
 */
async function byChannel(program: ProgramRow, balances: MemberBalance[], at: Date) {
  const channels = await db
    .select()
    .from(schema.loyaltyProgramChannel)
    .where(eq(schema.loyaltyProgramChannel.program_id, program.id))
    .orderBy(schema.loyaltyProgramChannel.created_at);
  const last = await db.execute<{ member_id: string; currency: string }>(sql`
    select distinct on (member_id) member_id::text as member_id, breakdown->>'currency' as currency
    from loyalty_points_ledger
    where program_id = ${program.id} and entry_type = 'earn' and source_type = 'order'
      and occurred_at <= ${at} and breakdown ? 'currency'
    order by member_id, occurred_at desc, id desc`);
  const currencyOf = new Map(last.rows.map((row) => [row.member_id, row.currency]));
  const known = new Set(channels.map((channel) => channel.currency.trim()));
  const groups = groupBy(balances, (row) => {
    const currency = currencyOf.get(row.member_id);
    return currency !== undefined && known.has(currency) ? currency : null;
  });
  return [...groups.entries()]
    .sort(([a], [b]) => (a ?? '').localeCompare(b ?? ''))
    .map(([currency, rows]) => {
      if (currency === null) {
        return groupRow(
          null,
          null,
          [],
          rows,
          program.liability_point_value_amount,
          program.liability_currency,
          program.expected_breakage_percent,
        );
      }
      const inCurrency = channels.filter((channel) => channel.currency.trim() === currency);
      return groupRow(
        currency,
        null,
        inCurrency.map((channel) => encodePublicId('chn', channel.channel_id)),
        rows,
        inCurrency[0]?.point_value_amount ?? program.liability_point_value_amount,
        currency,
        program.expected_breakage_percent,
      );
    });
}

// ---------------------------------------------------------------------------------------------
// Points flow (§9.3 breakdown)

type FlowRow = {
  bucket: string;
  entry_type: string;
  rule_type: string | null;
  redemption_type: RedemptionType | null;
  points: string;
  written_off: string;
};

const emptyFlow = (): LoyaltyFlow => ({
  earned: 0,
  earned_by_rule_type: {},
  reversed: 0,
  redeemed: 0,
  redeemed_by_type: Object.fromEntries(
    LOYALTY_REDEMPTION_TYPE_VALUES.map((type) => [type, 0]),
  ) as Record<RedemptionType, number>,
  expired: 0,
  adjusted: 0,
  written_off: 0,
  net_change: 0,
  breakage_rate: null,
  redemption_rate: null,
  members_enrolled: 0,
  active_members: 0,
});

function addRow(flow: LoyaltyFlow, row: FlowRow) {
  const points = num(row.points);
  flow.written_off += num(row.written_off);
  switch (row.entry_type) {
    case 'earn': {
      flow.earned += points;
      const type = row.rule_type ?? 'other';
      flow.earned_by_rule_type[type] = (flow.earned_by_rule_type[type] ?? 0) + points;
      break;
    }
    case 'earn_reversal':
      flow.reversed -= points;
      break;
    case 'redeem':
    case 'redeem_reversal':
      flow.redeemed -= points;
      if (row.redemption_type) flow.redeemed_by_type[row.redemption_type] -= points;
      break;
    case 'expire':
      flow.expired -= points;
      break;
    case 'adjust':
    case 'import':
      flow.adjusted += points;
      break;
    default:
      // debt_settlement moves points from a lot to the debt: no change of outstanding points.
      break;
  }
}

function finishFlow(flow: LoyaltyFlow): LoyaltyFlow {
  flow.net_change =
    flow.earned - flow.reversed - flow.redeemed - flow.expired + flow.adjusted + flow.written_off;
  flow.breakage_rate = rate(flow.expired, flow.expired + flow.redeemed);
  flow.redemption_rate = rate(flow.redeemed, flow.earned);
  return flow;
}

/**
 * Ledger movements, enrollments and active members of `[from, until)`, per bucket (the bucket's
 * first UTC day) or, without a granularity, as one bucket `all`.
 */
async function flows(
  programId: string,
  from: Date,
  until: Date,
  granularity: Granularity | null,
): Promise<Map<string, LoyaltyFlow>> {
  const bucket = (column: ReturnType<typeof sql>) =>
    granularity === null
      ? sql`'all'`
      : sql`to_char(date_trunc(${granularity}, ${column} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const [movements, enrolled, active] = await inOrder(
    () =>
      db.execute<FlowRow>(sql`
      select ${bucket(sql`e.occurred_at`)} as bucket, e.entry_type, e.rule_type,
        r.redemption_type, sum(e.points)::bigint::text as points,
        sum(coalesce((e.breakdown->>'written_off')::bigint, 0))::bigint::text as written_off
      from loyalty_points_ledger e
      left join loyalty_redemption r on e.source_type = 'redemption' and r.id = e.source_id
        and e.entry_type in ('redeem', 'redeem_reversal')
      where e.program_id = ${programId} and e.occurred_at >= ${from} and e.occurred_at < ${until}
      group by 1, 2, 3, 4`),
    () =>
      db.execute<{ bucket: string; count: number }>(sql`
      select ${bucket(sql`m.enrolled_at`)} as bucket, count(*)::int as count
      from loyalty_member m
      where m.program_id = ${programId} and m.enrolled_at >= ${from} and m.enrolled_at < ${until}
      group by 1`),
    () =>
      db.execute<{ bucket: string; count: number }>(sql`
      select ${bucket(sql`e.occurred_at`)} as bucket, count(distinct e.member_id)::int as count
      from loyalty_points_ledger e
      where e.program_id = ${programId} and e.occurred_at >= ${from} and e.occurred_at < ${until}
        and e.entry_type in ('earn', 'redeem')
      group by 1`),
  );
  const result = new Map<string, LoyaltyFlow>();
  const flowOf = (key: string) => {
    let flow = result.get(key);
    if (!flow) {
      flow = emptyFlow();
      result.set(key, flow);
    }
    return flow;
  };
  for (const row of movements.rows) addRow(flowOf(row.bucket), row);
  for (const row of enrolled.rows) flowOf(row.bucket).members_enrolled = row.count;
  for (const row of active.rows) flowOf(row.bucket).active_members = row.count;
  for (const flow of result.values()) finishFlow(flow);
  return result;
}

/** Bucket starts (UTC days) covering `[from, to]`. */
function bucketStarts(from: Date, to: Date, granularity: Granularity): string[] {
  let cursor: Date;
  if (granularity === 'month') {
    cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  } else if (granularity === 'week') {
    cursor = addDays(from, -((from.getUTCDay() + 6) % 7));
  } else {
    cursor = from;
  }
  const starts: string[] = [];
  while (cursor <= to) {
    starts.push(dayOf(cursor));
    cursor =
      granularity === 'month'
        ? new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))
        : addDays(cursor, granularity === 'week' ? 7 : 1);
  }
  return starts;
}

async function periodFlow(programId: string, from: string, to: string): Promise<LoyaltyFlow> {
  const totals = await flows(programId, parseDay(from), addDays(parseDay(to), 1), null);
  return totals.get('all') ?? finishFlow(emptyFlow());
}

// ---------------------------------------------------------------------------------------------
// Tier distribution

/** Tier changes of the `days` days up to `at`: from → to counts, upgrades and downgrades. */
async function tierMovements(programId: string, at: Date, days: number) {
  const rows = await db.execute<{
    from_tier_id: string | null;
    to_tier_id: string;
    direction: string;
    count: number;
  }>(sql`
  select h.from_tier_id::text as from_tier_id, h.to_tier_id::text as to_tier_id,
    h.direction, count(*)::int as count
  from loyalty_tier_history h
  join loyalty_member m on m.id = h.member_id
  where m.program_id = ${programId}
    and h.occurred_at > ${addDays(at, -days)} and h.occurred_at <= ${at}
  group by 1, 2, 3`);
  const matrix = new Map<string, { from: string | null; to: string; count: number }>();
  let upgrades = 0;
  let downgrades = 0;
  for (const row of rows.rows) {
    if (row.direction === 'upgrade') upgrades += row.count;
    if (row.direction === 'downgrade') downgrades += row.count;
    const key = `${row.from_tier_id ?? ''}>${row.to_tier_id}`;
    const cell = matrix.get(key) ?? { from: row.from_tier_id, to: row.to_tier_id, count: 0 };
    cell.count += row.count;
    matrix.set(key, cell);
  }
  return {
    days,
    upgrades,
    downgrades,
    matrix: [...matrix.values()]
      .sort((a, b) => b.count - a.count)
      .map((cell) => ({
        from_tier_id: cell.from ? encodePublicId('ltr', cell.from) : null,
        to_tier_id: encodePublicId('ltr', cell.to),
        count: cell.count,
      })),
  };
}

async function tierDistribution(program: ProgramRow, asOf: string | undefined) {
  const { day, at } = asOfInstant(asOf, new Date());
  const tiers = await db
    .select()
    .from(schema.loyaltyTier)
    .where(eq(schema.loyaltyTier.program_id, program.id));
  const counts = await db.execute<{ tier_id: string | null; count: number }>(sql`
    with tier_at as (
      select distinct on (h.member_id) h.member_id, h.to_tier_id
      from loyalty_tier_history h
      where h.occurred_at <= ${at}
      order by h.member_id, h.occurred_at desc, h.id desc
    )
    select t.to_tier_id::text as tier_id, count(*)::int as count
    from loyalty_member m
    left join tier_at t on t.member_id = m.id
    where m.program_id = ${program.id} and m.status = 'active' and m.enrolled_at <= ${at}
    group by 1`);
  const countOf = new Map(counts.rows.map((row) => [row.tier_id, row.count]));
  const movements = [];
  for (const days of [30, 90]) movements.push(await tierMovements(program.id, at, days));
  return {
    as_of: day,
    tiers: tiers
      .filter((tier) => tier.status === 'active' || (countOf.get(tier.id) ?? 0) > 0)
      .sort((a, b) => (a.status === b.status ? a.rank - b.rank : a.status === 'active' ? -1 : 1))
      .map((tier) => ({
        tier_id: encodePublicId('ltr', tier.id),
        name: tier.name,
        rank: tier.rank,
        status: tier.status,
        members: countOf.get(tier.id) ?? 0,
      })),
    members_without_tier: countOf.get(null) ?? 0,
    movements,
  };
}

// ---------------------------------------------------------------------------------------------
// Revenue (F18 orders in the liability currency)

type ToLiability = {
  /** Order sums in the liability currency; currencies without a rate are left out. */
  sum(rows: readonly OrderSum[]): Promise<number>;
  missing(): string[];
};

/** Converts at the F05 rate in effect now; each rate is read once. */
function toLiability(program: ProgramRow, channels: LoyaltyChannels): ToLiability {
  const target = program.liability_currency.trim();
  const now = new Date();
  const rates = new Map<string, number | null>();
  const rateOf = async (currency: string) => {
    const known = rates.get(currency);
    if (known !== undefined) return known;
    const found = await channels.exchangeRate(currency, target, now);
    const value = found === null ? null : Number(found);
    rates.set(currency, value);
    return value;
  };
  return {
    async sum(rows) {
      let total = 0;
      for (const row of rows) total += Number(row.amount) * ((await rateOf(row.currency)) ?? 0);
      return total;
    },
    missing: () =>
      [...rates].flatMap(([currency, value]) => (value === null ? [currency] : [])).sort(),
  };
}

// ---------------------------------------------------------------------------------------------
// Overview (§12.2)

async function kpis(program: ProgramRow, channels: LoyaltyChannels, from: string, to: string) {
  const programId = program.id;
  const until = addDays(parseDay(to), 1);
  const convert = toLiability(program, channels);
  const currency = program.liability_currency;
  const [flow, orders, members] = await inOrder(
    () => periodFlow(programId, from, to),
    () =>
      orderTotalsByMembership(
        sql`select customer_id, enrolled_at as joined_at, opted_out_at as left_at
          from loyalty_member where program_id = ${programId}`,
        parseDay(from),
        until,
      ),
    () =>
      db.execute<{ total: number; new: number }>(sql`
      select count(*) filter (where status <> 'closed')::int as total,
        count(*) filter (where enrolled_at >= ${parseDay(from)})::int as new
      from loyalty_member
      where program_id = ${programId} and enrolled_at < ${until}`),
  );
  const memberSums = orders.sums.filter((row) => row.as_member);
  const memberRevenue = await convert.sum(memberSums);
  const totalRevenue = await convert.sum(orders.sums);
  return {
    from,
    to,
    members_total: members.rows[0]?.total ?? 0,
    members_new: members.rows[0]?.new ?? 0,
    active_members: flow.active_members,
    points_earned: flow.earned,
    points_redeemed: flow.redeemed,
    redemption_rate: flow.redemption_rate,
    breakage_rate: flow.breakage_rate,
    points_cost: {
      amount: valueOf(flow.earned, program.liability_point_value_amount, null).amount,
      currency,
    },
    member_orders: memberSums.reduce((sum, row) => sum + row.orders, 0),
    member_revenue: { amount: memberRevenue.toFixed(2), currency },
    total_revenue: { amount: totalRevenue.toFixed(2), currency },
    member_revenue_share: rate(memberRevenue, totalRevenue),
    repeat_rate_members: rate(orders.members.repeat, orders.members.customers),
    repeat_rate_others: rate(orders.others.repeat, orders.others.customers),
    currencies_without_rate: convert.missing(),
  };
}

// ---------------------------------------------------------------------------------------------
// Rule return (§12.10)

async function ruleReport(
  program: ProgramRow,
  channels: LoyaltyChannels,
  input: { from: string; to: string },
  isTestData: boolean,
) {
  const from = parseDay(input.from);
  const until = addDays(parseDay(input.to), 1);
  const rules = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(eq(schema.loyaltyEarnRule.program_id, program.id));
  const publicIds = JSON.stringify(
    rules.map((rule) => ({ public_id: encodePublicId('ler', rule.id), id: rule.id })),
  );
  // The purchase entry holds the points of the multiplier and per-unit rules that applied: what
  // it gave above the plain channel rate (with the tier) goes to them, split evenly.
  const awards = sql`
    with entries as (
      select e.id, e.member_id, e.order_id, e.occurred_at, e.points::bigint as points, e.rule_type,
        coalesce(e.earn_rule_id::text, e.rule_type, 'other') as key,
        case when jsonb_array_length(coalesce(e.breakdown->'applied_rule_ids', '[]'::jsonb)) > 0
          then e.breakdown->'applied_rule_ids' end as applied,
        floor((e.breakdown->>'basis_total_minor')::numeric / 100
          * (e.breakdown->>'earn_points_per_unit')::numeric
          * coalesce((e.breakdown->'tier'->>'multiplier')::numeric, 1))::bigint as plain
      from loyalty_points_ledger e
      where e.program_id = ${program.id} and e.entry_type = 'earn'
        and e.occurred_at >= ${from} and e.occurred_at < ${until}
    ),
    shares as (
      select e.*, case when applied is null then 0
        else greatest(points - coalesce(plain, points), 0) / jsonb_array_length(applied) end as share
      from entries e
    ),
    awards as (
      select key, rule_type, member_id, order_id, occurred_at,
        points - share * coalesce(jsonb_array_length(applied), 0) as points
      from shares
      union all
      select coalesce(r.id::text, 'purchase'), 'purchase', s.member_id, s.order_id, s.occurred_at, s.share
      from shares s
      cross join lateral jsonb_array_elements_text(s.applied) a(public_id)
      left join jsonb_to_recordset(${publicIds}::jsonb) as r(public_id text, id uuid)
        on r.public_id = a.public_id
    )`;
  const totals = await db.execute<{
    key: string;
    rule_type: string | null;
    awards: number;
    members: number;
    points: string;
    for_orders: boolean;
  }>(sql`${awards}
    select key, max(rule_type) as rule_type, count(*)::int as awards,
      count(distinct member_id)::int as members, sum(points)::text as points,
      bool_and(order_id is not null) as for_orders
    from awards group by key`);
  const orderKeys = new Set(totals.rows.filter((row) => row.for_orders).map((row) => row.key));
  const influenced = await influencedOrders(
    sql`${awards}
      select distinct a.key, case when k.for_orders then a.order_id end as order_id,
        m.customer_id, a.occurred_at as awarded_at
      from awards a
      join loyalty_member m on m.id = a.member_id
      join (select key, bool_and(order_id is not null) as for_orders from awards group by key) k
        on k.key = a.key`,
    LOYALTY_RULE_REPORT_WINDOW_DAYS,
  );
  const convert = toLiability(program, channels);
  const currency = program.liability_currency;
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  const rows = [];
  for (const row of totals.rows) {
    const rule = byId.get(row.key);
    const orders = influenced.filter((entry) => entry.key === row.key);
    const revenue = await convert.sum(orders);
    const cost = valueOf(num(row.points), program.liability_point_value_amount, null).amount;
    rows.push({
      rule_id: rule ? encodePublicId('ler', rule.id) : null,
      name: rule?.name ?? null,
      rule_type: rule?.rule_type ?? row.rule_type ?? 'other',
      awards: row.awards,
      members: row.members,
      points: num(row.points),
      cost: { amount: cost, currency },
      attribution: orderKeys.has(row.key) ? ('order' as const) : ('after_award' as const),
      orders: orders.reduce((sum, entry) => sum + entry.orders, 0),
      revenue: { amount: revenue.toFixed(2), currency },
      revenue_per_cost: Number(cost) === 0 ? null : (revenue / Number(cost)).toFixed(2),
    });
  }
  return {
    from: input.from,
    to: input.to,
    rules: rows.sort((a, b) => b.points - a.points),
    currencies_without_rate: convert.missing(),
    is_test_data: isTestData,
  };
}

async function overview(
  program: ProgramRow,
  channels: LoyaltyChannels,
  period: keyof typeof PERIOD_DAYS,
  context: OperationContext,
) {
  const days = PERIOD_DAYS[period];
  const today = parseDay(dayOf(new Date()));
  const from = addDays(today, -(days - 1));
  const previousTo = addDays(from, -1);
  const previousFrom = addDays(previousTo, -(days - 1));
  const until = addDays(today, 1);
  const [current, previous, alerts, topRules, topRewards, funnel] = await inOrder(
    () => kpis(program, channels, dayOf(from), dayOf(today)),
    () => kpis(program, channels, dayOf(previousFrom), dayOf(previousTo)),
    () =>
      db.execute<{
        referrals_on_hold: number;
        custom_rewards_pending: number;
        members_with_debt: number;
        rules_budget_exhausted: number;
      }>(sql`
      select
        (select count(*)::int from referral r join referral_program p on p.id = r.referral_program_id
          where p.loyalty_program_id = ${program.id} and r.status = 'on_hold') as referrals_on_hold,
        (select count(*)::int from loyalty_redemption
          where program_id = ${program.id} and status = 'pending_fulfillment') as custom_rewards_pending,
        (select count(*)::int from loyalty_member
          where program_id = ${program.id} and points_debt > 0) as members_with_debt,
        (select count(*)::int from loyalty_earn_rule
          where program_id = ${program.id} and budget_points_total is not null
            and awarded_points_total >= budget_points_total) as rules_budget_exhausted`),
    () =>
      db.execute<{
        rule_id: string | null;
        name: string | null;
        rule_type: string | null;
        points: string;
      }>(sql`
      select e.earn_rule_id::text as rule_id, r.name, coalesce(r.rule_type, max(e.rule_type)) as rule_type,
        sum(e.points)::bigint::text as points
      from loyalty_points_ledger e
      left join loyalty_earn_rule r on r.id = e.earn_rule_id
      where e.program_id = ${program.id} and e.entry_type in ('earn', 'earn_reversal')
        and e.occurred_at >= ${from} and e.occurred_at < ${until}
      group by e.earn_rule_id, r.name, r.rule_type
      having sum(e.points) > 0
      order by sum(e.points) desc
      limit 5`),
    () =>
      db.execute<{ reward_id: string; name: string; redemptions: number; points: string }>(sql`
      select d.reward_id::text as reward_id, w.name, count(*)::int as redemptions,
        sum(d.points - d.points_restored)::bigint::text as points
      from loyalty_redemption d
      join loyalty_reward w on w.id = d.reward_id
      where d.program_id = ${program.id} and d.created_at >= ${from} and d.created_at < ${until}
        and d.status not in ('held', 'released', 'cancelled', 'reversed')
      group by d.reward_id, w.name
      order by count(*) desc, sum(d.points) desc
      limit 5`),
    () =>
      db.execute<{
        programs: number;
        clicks: string;
        signups: number;
        qualified: number;
        rewarded: number;
      }>(sql`
      select
        (select count(*)::int from referral_program where loyalty_program_id = ${program.id}) as programs,
        (select coalesce(sum(c.click_count), 0)::bigint::text from referral_code c
          join referral_program p on p.id = c.referral_program_id
          where p.loyalty_program_id = ${program.id}) as clicks,
        (select count(*)::int from referral r join referral_program p on p.id = r.referral_program_id
          where p.loyalty_program_id = ${program.id}) as signups,
        (select count(*)::int from referral r join referral_program p on p.id = r.referral_program_id
          where p.loyalty_program_id = ${program.id} and r.qualified_at is not null) as qualified,
        (select count(*)::int from referral r join referral_program p on p.id = r.referral_program_id
          where p.loyalty_program_id = ${program.id} and r.rewarded_at is not null) as rewarded`),
  );
  const liability = context.principal.permissions.has('analytics:read')
    ? await liabilityReport(program, { group_by: 'none' }, context)
    : null;
  const funnelRow = funnel.rows[0];
  return {
    period,
    current,
    previous,
    liability: liability
      ? {
          outstanding_points: liability.outstanding_points,
          liability: liability.liability,
          expected_liability: liability.expected_liability,
        }
      : null,
    alerts: alerts.rows[0] ?? {
      referrals_on_hold: 0,
      custom_rewards_pending: 0,
      members_with_debt: 0,
      rules_budget_exhausted: 0,
    },
    top_rules: topRules.rows.map((row) => ({
      rule_id: row.rule_id ? encodePublicId('ler', row.rule_id) : null,
      name: row.name,
      rule_type: row.rule_type,
      points: num(row.points),
    })),
    top_rewards: topRewards.rows.map((row) => ({
      reward_id: encodePublicId('lrw', row.reward_id),
      name: row.name,
      redemptions: row.redemptions,
      points: num(row.points),
    })),
    referral_funnel:
      funnelRow && funnelRow.programs > 0
        ? {
            clicks: num(funnelRow.clicks),
            signups: funnelRow.signups,
            qualified: funnelRow.qualified,
            rewarded: funnelRow.rewarded,
          }
        : null,
    is_test_data: environmentOf(context).kind !== 'production',
  };
}

// ---------------------------------------------------------------------------------------------

const MAX_DAYS: Record<Granularity, number> = { day: 400, week: 1100, month: 1100 };

export function reportHandlers(deps: { channels: LoyaltyChannels }) {
  return {
    liability: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      return liabilityReport(program, input, context);
    }) satisfies OperationHandler<typeof loyaltyReportLiability>,

    breakdown: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      const from = parseDay(input.from);
      const to = parseDay(input.to);
      if (to < from) throw invalid('to', 'before_from');
      const span = (to.getTime() - from.getTime()) / DAY + 1;
      if (span > MAX_DAYS[input.granularity]) {
        throw invalid('from', 'range_too_long', { max_days: MAX_DAYS[input.granularity] });
      }
      const until = addDays(to, 1);
      const [series, totals] = await inOrder(
        () => flows(program.id, from, until, input.granularity),
        () => flows(program.id, from, until, null),
      );
      return {
        from: input.from,
        to: input.to,
        granularity: input.granularity,
        series: bucketStarts(from, to, input.granularity).map((start) => ({
          start,
          ...(series.get(start) ?? finishFlow(emptyFlow())),
        })),
        totals: totals.get('all') ?? finishFlow(emptyFlow()),
      };
    }) satisfies OperationHandler<typeof loyaltyReportBreakdown>,

    tierDistribution: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      return tierDistribution(program, input.as_of);
    }) satisfies OperationHandler<typeof loyaltyReportTierDistribution>,

    overview: (async (input, context) => {
      const program = await requireProgram(environmentOf(context).id);
      return overview(program, deps.channels, input.period, context);
    }) satisfies OperationHandler<typeof loyaltyReportOverview>,

    rules: (async (input, context) => {
      const environment = environmentOf(context);
      const program = await requireProgram(environment.id);
      const span = (parseDay(input.to).getTime() - parseDay(input.from).getTime()) / DAY + 1;
      if (span < 1) throw invalid('to', 'before_from');
      if (span > MAX_DAYS.day) {
        throw invalid('from', 'range_too_long', { max_days: MAX_DAYS.day });
      }
      return ruleReport(program, deps.channels, input, environment.kind !== 'production');
    }) satisfies OperationHandler<typeof loyaltyReportRules>,
  };
}
