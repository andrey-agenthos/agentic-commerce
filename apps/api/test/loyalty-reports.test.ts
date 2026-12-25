import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { placedOrder } from './support/placed-order.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.13 reports: the liability report values outstanding points at the program's point value and
 * after the expected breakage (AC-F20-29); its numbers reconcile with the ledger and the member
 * balances, the points flow explains the change of outstanding points, tier distribution follows
 * the tier history, and the overview gathers the KPIs and alerts.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let channelId: string;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST', url: string, body?: Json, key = admin) =>
  app.call(key, method, url, body);

type Money = { amount: string; currency: string };
type Liability = {
  as_of: string;
  outstanding_points: number;
  pending_points: number;
  available_points: number;
  debt_points: number;
  liability: Money;
  expected_liability: Money | null;
  expiring: { month: string; points: number; amount: string }[];
  expiring_later_points: number;
  never_expiring_points: number;
  by_group: {
    key: string | null;
    label: string | null;
    members: number;
    outstanding_points: number;
    liability: Money;
  }[];
};
type Flow = {
  earned: number;
  reversed: number;
  redeemed: number;
  redeemed_by_type: Record<string, number>;
  expired: number;
  adjusted: number;
  written_off: number;
  net_change: number;
  breakage_rate: string | null;
  redemption_rate: string | null;
  members_enrolled: number;
  active_members: number;
};
type Breakdown = { series: (Flow & { start: string })[]; totals: Flow };

const today = () => new Date().toISOString().slice(0, 10);
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

const members: Record<'a' | 'b' | 'c' | 'd', { customer: string; member: string }> = {
  a: { customer: '', member: '' },
  b: { customer: '', member: '' },
  c: { customer: '', member: '' },
  d: { customer: '', member: '' },
};

const adjust = (who: keyof typeof members, points: number, extra: Json = {}) =>
  call('POST', '/loyalty/points/adjust', {
    customer_id: members[who].customer,
    points,
    reason_code: points > 0 ? 'goodwill' : 'correction',
    ...extra,
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-reports' });
  admin = await app.seedKey([
    'loyalty:read',
    'loyalty:write',
    'loyalty:adjust_points',
    'customers:read',
    'channels:read',
    'analytics:read',
  ]);
  reader = await app.seedKey(['loyalty:read']);
  channelId = (await app.seedChannel('LOYR', 'PLN')).id;
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Report Club',
      liability_currency: 'PLN',
      liability_point_value_amount: '0.05',
      expected_breakage_percent: '20',
      channels: [{ channel_id: channelId, point_value_amount: '0.05' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  for (const who of Object.keys(members) as (keyof typeof members)[]) {
    const raw = newId();
    await app.inEnvironment(() =>
      db.execute(sql`insert into customer (id, email) values (${raw}, ${`${who}@reports.test`})`),
    );
    const customer = encodePublicId('cus', raw);
    const member = ok<{ id: string }>(
      await call('POST', '/loyalty/members/enroll', { customer_id: customer }),
    ).id;
    members[who] = { customer, member };
  }
});

afterAll(async () => {
  await app.stop();
});

describe('F20.13 loyalty reports', () => {
  it('values outstanding points and the expected liability (AC-F20-29)', async () => {
    ok(await adjust('a', 1_000_000));
    const report = ok<Liability>(await call('GET', '/loyalty/reports/liability'));
    expect(report).toMatchObject({
      as_of: today(),
      outstanding_points: 1_000_000,
      available_points: 1_000_000,
      pending_points: 0,
      debt_points: 0,
      liability: { amount: '50000.00', currency: 'PLN' },
      expected_liability: { amount: '40000.00', currency: 'PLN' },
    });
    // 12-month lots expire after the 12 months the report lists.
    expect(report.expiring).toHaveLength(12);
    expect(report.expiring_later_points).toBe(1_000_000);
    // The liability report also needs analytics:read.
    expect((await call('GET', '/loyalty/reports/liability', undefined, reader)).status).toBe(403);
  });

  it('reconciles with the ledger, the member balances and the points flow', async () => {
    ok(await adjust('b', 500, { expires_in_days: 10 }));
    ok(await adjust('b', 100, { available_immediately: false }));
    const tshirt = ok<{ id: string }>(
      await call('POST', '/loyalty/rewards', {
        reward_type: 'custom',
        name: 'Majica',
        points_cost: 300,
        fulfillment_instructions: 'Poslati majicu.',
      }),
      201,
    );
    ok(
      await call('POST', '/loyalty/redemptions', {
        customer_id: members.b.customer,
        reward_id: tshirt.id,
        channel_id: channelId,
      }),
      201,
    );
    ok(await adjust('c', 50));
    ok(await adjust('c', -80, { allow_debt: true }));
    ok(await adjust('d', 40));
    ok(
      await call('POST', `/loyalty/members/${members.d.member}/opt-out`, { id: members.d.member }),
    );
    ok(await adjust('a', -1000));

    const report = ok<Liability>(await call('GET', '/loyalty/reports/liability'));
    const outstanding = 1_000_000 + 500 + 100 - 300 + 50 - 80 + 40 - 40 - 1000;
    expect(report).toMatchObject({
      outstanding_points: outstanding,
      pending_points: 100,
      debt_points: 30,
      available_points: outstanding - 100 + 30,
      liability: { amount: '49963.50', currency: 'PLN' },
      expected_liability: { amount: '39970.80', currency: 'PLN' },
    });
    // Every available point is in exactly one expiry bucket; B's 10-day lot is in the first two.
    const expiring = report.expiring.reduce((sum, row) => sum + row.points, 0);
    expect(expiring + report.expiring_later_points + report.never_expiring_points).toBe(
      report.available_points,
    );
    expect((report.expiring[0]?.points ?? 0) + (report.expiring[1]?.points ?? 0)).toBe(200);

    // Ledger: Σ points (debt settlement moves points, it does not change the balance).
    const ledger = await app.inEnvironment(() =>
      db.execute<{ total: string }>(
        sql`select sum(points)::text as total from loyalty_points_ledger where entry_type <> 'debt_settlement'`,
      ),
    );
    expect(Number(ledger.rows[0]?.total)).toBe(outstanding);
    // Members: Σ available + pending − debt.
    const list = ok<{
      items: { balance_available: number; balance_pending: number; points_debt: number }[];
    }>(await call('GET', '/loyalty/members?first=100'));
    expect(
      list.items.reduce(
        (sum, item) => sum + item.balance_available + item.balance_pending - item.points_debt,
        0,
      ),
    ).toBe(outstanding);

    // Points flow: today's net change is the whole outstanding balance (nothing before today).
    const flow = ok<Breakdown>(
      await call(
        'GET',
        `/loyalty/reports/breakdown?from=${yesterday()}&to=${today()}&granularity=day`,
      ),
    );
    expect(flow.series.map((bucket) => bucket.start)).toEqual([yesterday(), today()]);
    expect(flow.series[0]?.net_change).toBe(0);
    expect(flow.totals).toMatchObject({
      earned: 0,
      reversed: 0,
      redeemed: 300,
      expired: 40,
      adjusted: 1_000_000 + 500 + 100 + 50 - 80 + 40 - 1000,
      written_off: 0,
      net_change: outstanding,
      breakage_rate: '11.76',
      redemption_rate: null,
      members_enrolled: 4,
      active_members: 1,
    });
    expect(flow.totals.redeemed_by_type['custom']).toBe(300);
    const before = ok<Liability>(
      await call('GET', `/loyalty/reports/liability?as_of=${yesterday()}`),
    );
    expect(before.outstanding_points).toBe(0);
    expect(before.outstanding_points + flow.totals.net_change).toBe(report.outstanding_points);

    // Groups add up to the total; without purchases every member is in the liability currency.
    const channels = ok<Liability>(
      await call('GET', '/loyalty/reports/liability?group_by=channel'),
    );
    expect(channels.by_group).toEqual([
      expect.objectContaining({ key: null, members: 3, outstanding_points: outstanding }),
    ]);
    expect(
      (await call('GET', `/loyalty/reports/breakdown?from=${today()}&to=${yesterday()}`)).status,
    ).toBe(422);
  });

  it('counts members per tier at a date and the tier movements', async () => {
    const base = ok<{ id: string }>(
      await call('POST', '/loyalty/tiers', { name: 'Base', threshold_value: '0' }),
      201,
    );
    const silver = ok<{ id: string }>(
      await call('POST', '/loyalty/tiers', { name: 'Silver', threshold_value: '5000' }),
      201,
    );
    const lock = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    ok(
      await call('POST', `/loyalty/members/${members.b.member}/tier`, {
        id: members.b.member,
        tier_id: silver.id,
        locked_until: lock,
      }),
    );
    type Distribution = {
      tiers: { tier_id: string; name: string; members: number }[];
      members_without_tier: number;
      movements: {
        days: number;
        upgrades: number;
        matrix: { from_tier_id: string | null; to_tier_id: string; count: number }[];
      }[];
    };
    const now = ok<Distribution>(await call('GET', '/loyalty/reports/tiers'));
    expect(now.tiers.map((tier) => [tier.name, tier.members])).toEqual([
      ['Base', 2],
      ['Silver', 1],
    ]);
    expect(now.members_without_tier).toBe(0);
    const month = now.movements.find((movement) => movement.days === 30);
    expect(month?.upgrades).toBe(1);
    expect(month?.matrix).toEqual(
      expect.arrayContaining([
        { from_tier_id: null, to_tier_id: base.id, count: 3 },
        { from_tier_id: base.id, to_tier_id: silver.id, count: 1 },
      ]),
    );
    const earlier = ok<Distribution>(
      await call('GET', `/loyalty/reports/tiers?as_of=${yesterday()}`),
    );
    expect(earlier.members_without_tier).toBe(0);
    expect(earlier.tiers.every((tier) => tier.members === 0)).toBe(true);

    const byTier = ok<Liability>(await call('GET', '/loyalty/reports/liability?group_by=tier'));
    expect(byTier.by_group.map((group) => [group.label, group.members])).toEqual([
      ['Base', 2],
      ['Silver', 1],
    ]);
    expect(byTier.by_group.reduce((sum, group) => sum + group.outstanding_points, 0)).toBe(
      byTier.outstanding_points,
    );
  });

  it('gathers the overview KPIs, alerts and top rewards', async () => {
    type Overview = {
      current: Record<string, unknown>;
      previous: Record<string, unknown>;
      liability: { outstanding_points: number; liability: Money } | null;
      alerts: Record<string, number>;
      top_rewards: { name: string; redemptions: number; points: number }[];
      referral_funnel: unknown;
    };
    const overview = ok<Overview>(await call('GET', '/loyalty/reports/overview?period=30d'));
    expect(overview.current).toMatchObject({
      to: today(),
      members_total: 4,
      members_new: 4,
      active_members: 1,
      points_earned: 0,
      points_redeemed: 300,
      breakage_rate: '11.76',
    });
    expect(overview.previous).toMatchObject({ members_total: 0, points_redeemed: 0 });
    expect(overview.liability?.liability.amount).toBe('49963.50');
    expect(overview.alerts).toMatchObject({ custom_rewards_pending: 1, members_with_debt: 1 });
    expect(overview.top_rewards).toMatchObject([{ name: 'Majica', redemptions: 1, points: 300 }]);
    expect(overview.referral_funnel).toBeNull();
    const limited = ok<Overview>(await call('GET', '/loyalty/reports/overview', undefined, reader));
    expect(limited.liability).toBeNull();
  });

  it('counts revenue and repeat purchases of members, and the return of earn rules', async () => {
    const DAY = 86_400_000;
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const channel = decodePublicId('chn', channelId) ?? channelId;
    const [customer, member] = [
      decodePublicId('cus', members.a.customer) ?? '',
      decodePublicId('lmb', members.a.member) ?? '',
    ];
    await app.inEnvironment(async () => {
      await db.execute(
        sql`update loyalty_member set enrolled_at = ${ago(20)} where id = ${member}`,
      );
      await db.execute(sql`insert into exchange_rate
        (id, base_currency, quote_currency, rate, source, effective_from, effective_on)
        values (${newId()}, 'EUR', 'PLN', '4', 'manual', ${ago(40)}, ${ago(40)}::date)`);
    });
    const order = { channelId: channel, currency: 'PLN' };
    const mine = { ...order, customerId: customer, email: 'a@reports.test' };
    // Before joining, 45 days ago: no member order, but it makes the next one a repeat purchase.
    await placedOrder(app, { ...mine, total: '10.00', placedAt: ago(45) });
    const bought = await placedOrder(app, {
      ...mine,
      total: '250.00',
      refunded: '50.00',
      placedAt: ago(10),
    });
    await placedOrder(app, { ...mine, total: '25.00', currency: 'EUR', placedAt: ago(5) });
    await placedOrder(app, { ...mine, total: '99.00', status: 'cancelled', placedAt: ago(4) });
    await placedOrder(app, { ...order, email: 'G@guest.test', total: '80.00', placedAt: ago(3) });
    await placedOrder(app, { ...order, email: 'h@guest.test', total: '20.00', placedAt: ago(2) });
    await placedOrder(app, { ...order, email: 'g@guest.test', total: '5.00', placedAt: ago(1) });
    await placedOrder(app, {
      ...order,
      currency: 'CHF',
      email: 'i@guest.test',
      total: '7.00',
      placedAt: ago(1),
    });

    const overview = ok<{ current: Json; previous: Json }>(
      await call('GET', '/loyalty/reports/overview?period=30d'),
    );
    expect(overview.current).toMatchObject({
      member_orders: 2,
      member_revenue: { amount: '300.00', currency: 'PLN' },
      total_revenue: { amount: '405.00', currency: 'PLN' },
      member_revenue_share: '74.07',
      repeat_rate_members: '100.00',
      repeat_rate_others: '33.33',
      currencies_without_rate: ['CHF'],
    });
    expect(overview.previous).toMatchObject({
      member_orders: 0,
      total_revenue: { amount: '10.00', currency: 'PLN' },
      repeat_rate_members: null,
      repeat_rate_others: '0.00',
    });

    // The purchase entry holds 200 plain points and 200 of the campaign; the sign-up gave 100.
    const rule = (body: Json) => call('POST', '/loyalty/earn-rules', body);
    const campaign = ok<{ id: string }>(
      await rule({
        rule_type: 'purchase',
        name: 'Double',
        award_mode: 'multiplier',
        multiplier: '2',
      }),
      201,
    ).id;
    const signup = ok<{ id: string }>(
      await rule({ rule_type: 'signup', name: 'Welcome', award_mode: 'fixed', points_fixed: 100 }),
      201,
    ).id;
    const program = ok<{ id: string }>(await call('GET', '/loyalty/program')).id;
    const earn = (input: {
      rule: string | null;
      type: string;
      points: number;
      order: string | null;
      breakdown: Json;
      at: Date;
    }) =>
      app.inEnvironment(() =>
        db.execute(sql`insert into loyalty_points_ledger
          (id, program_id, member_id, customer_id, entry_type, points, credit_status, source_type,
           source_id, order_id, rule_type, earn_rule_id, breakdown, idempotency_key,
           balance_after_available, balance_after_pending, actor_type, occurred_at)
          values (${newId()}, ${decodePublicId('lpg', program)}, ${member}, ${customer}, 'earn',
           ${input.points}, 'available', ${input.order ? 'order' : 'customer'},
           ${input.order ?? customer}, ${input.order}, ${input.type}, ${input.rule},
           ${JSON.stringify(input.breakdown)}::jsonb, ${newId()}, 0, 0, 'system', ${input.at})`),
      );
    await earn({
      rule: null,
      type: 'purchase',
      points: 400,
      order: bought,
      breakdown: {
        currency: 'PLN',
        basis_total_minor: 20_000,
        earn_points_per_unit: '1.0000',
        campaign_mult: '2.000',
        tier: null,
        applied_rule_ids: [campaign],
      },
      at: ago(9),
    });
    await earn({
      rule: decodePublicId('ler', signup) ?? '',
      type: 'signup',
      points: 100,
      order: null,
      breakdown: {},
      at: ago(20),
    });
    const day = (date: Date) => date.toISOString().slice(0, 10);
    const report = ok<{ rules: Json[] }>(
      await call(
        'GET',
        `/loyalty/reports/rules?from=${day(ago(29))}&to=${today()}`,
        undefined,
        reader,
      ),
    );
    expect(report.rules).toHaveLength(3);
    expect(report.rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule_id: null,
          rule_type: 'purchase',
          points: 200,
          cost: { amount: '10.00', currency: 'PLN' },
          attribution: 'order',
          orders: 1,
          revenue: { amount: '200.00', currency: 'PLN' },
          revenue_per_cost: '20.00',
        }),
        expect.objectContaining({ rule_id: campaign, name: 'Double', points: 200, orders: 1 }),
        // Both later orders of the member are within 30 days of the sign-up.
        expect.objectContaining({
          rule_id: signup,
          points: 100,
          attribution: 'after_award',
          orders: 2,
          revenue: { amount: '300.00', currency: 'PLN' },
        }),
      ]),
    );
    const wrong = await call('GET', `/loyalty/reports/rules?from=${today()}&to=${yesterday()}`);
    expect(wrong.status).toBe(422);
  });
});
