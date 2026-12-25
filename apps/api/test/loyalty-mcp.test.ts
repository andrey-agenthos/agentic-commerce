import { decodePublicId, encodePublicId, registry } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateTools } from '../src/mcp/tools.js';
import { placedOrder } from './support/placed-order.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.14 MCP composites: `loyalty_setup_from_template` creates a draft program with its channels,
 * tiers, rewards and earn rules and is idempotent; `loyalty_member_explain_balance` explains lots,
 * pending points, expiries, debt and recent entries with codes; `loyalty_program_simulate`
 * estimates points and cost of proposed changes over the purchase earn history. AC-F20-24 (F23
 * import) waits for F23.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let bamChannel: string;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST', url: string, body?: Json, key = admin) =>
  app.call(key, method, url, body);

type Setup = {
  created: boolean;
  template: string;
  program: {
    id: string;
    status: string;
    tier_metric: string;
    liability_currency: string;
    channels: { channel_id: string; earn_points_per_unit: string; return_rate_percent: string }[];
  };
  tier_ids: string[];
  reward_ids: string[];
  earn_rule_ids: string[];
};
type Money = { amount: string; currency: string };
type Simulation = {
  source: string;
  orders_evaluated: number;
  truncated: boolean;
  points_issued_current: number;
  points_issued_proposed: number;
  est_cost_current: Money;
  est_cost_proposed: Money;
  est_monthly_cost_current: Money;
  tier_distribution_current: { tier_id: string | null; members: number }[];
  tier_distribution_proposed: { tier_id: string | null; members: number }[];
  assumptions: string[];
};
type Explanation = {
  member: { id: string; balance_available: number; points_debt: number };
  tier: { id: string; name: string } | null;
  spendable_points: number;
  lots: { status: string; points_remaining: number }[];
  pending_schedule: { available_on: string | null; points: number }[];
  expiries: { expires_on: string; points: number }[];
  debt_points: number;
  recent_entries: { entry_type: string; explanation: { code: string; params: Json } }[];
};

const setup = (template: string, extra: Json = {}, key = admin) =>
  call(
    'POST',
    '/loyalty/setup-from-template',
    {
      template,
      currency: 'BAM',
      target_return_percent: '5',
      name: 'Olymp Club',
      tier_names: ['Base', 'Silver', 'Gold'],
      ...extra,
    },
    key,
  );

async function enroll(email: string) {
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(sql`insert into customer (id, email) values (${raw}, ${email})`),
  );
  const customerId = encodePublicId('cus', raw);
  const member = ok<{ id: string }>(
    await call('POST', '/loyalty/members/enroll', { customer_id: customerId }),
  );
  return { customerId, memberId: member.id };
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-mcp' });
  admin = await app.seedKey([
    'loyalty:read',
    'loyalty:write',
    'loyalty:adjust_points',
    'customers:read',
    'channels:read',
  ]);
  reader = await app.seedKey(['loyalty:read']);
  // channel.list (the default channels of a template) reads the store settings.
  await app.inEnvironment(() =>
    db
      .insert(schema.storeSettings)
      .values({
        environment_id: app.env.id,
        store_name: 'Shop',
        default_country: 'BA',
        timezone: 'Europe/Sarajevo',
      })
      .onConflictDoNothing(),
  );
  bamChannel = (await app.seedChannel('LMCPBA', 'BAM')).id;
  await app.seedChannel('LMCPPL', 'PLN');
});

afterAll(async () => {
  await app.stop();
});

describe('F20.14 loyalty MCP composites', () => {
  it('exposes the three composites as MCP tools', () => {
    const tools = new Map(generateTools(registry).map((tool) => [tool.name, tool]));
    expect(tools.get('loyalty_program_simulate')?.readOnly).toBe(true);
    expect(tools.get('loyalty_member_explain_balance')?.readOnly).toBe(true);
    expect(tools.get('loyalty_setup_from_template')?.readOnly).toBe(false);
  });

  it('needs tier names for a template with tiers and loyalty:write', async () => {
    const missing = await call('POST', '/loyalty/setup-from-template', {
      template: 'tiered_club',
      currency: 'BAM',
      name: 'Olymp Club',
    });
    expect(missing.status).toBe(422);
    expect(errorOf(missing)).toMatchObject({ code: 'INVALID', field: 'tier_names' });
    expect((await setup('tiered_club', {}, reader)).status).toBe(403);
    const created = ok<Setup>(await setup('tiered_club'));
    expect(created.created).toBe(true);
  });

  it('sets up a draft program from a template, idempotently', async () => {
    const again = ok<Setup>(await setup('tiered_club'));
    expect(again.created).toBe(false);
    expect(again.program).toMatchObject({
      status: 'draft',
      tier_metric: 'points',
      liability_currency: 'BAM',
    });
    // Only the BAM channel, earning 5 points per BAM at 0.01 = 5 %.
    expect(again.program.channels).toHaveLength(1);
    expect(again.program.channels[0]).toMatchObject({
      channel_id: bamChannel,
      earn_points_per_unit: '5.0000',
    });
    expect(Number(again.program.channels[0]?.return_rate_percent)).toBe(5);
    expect(again.tier_ids).toHaveLength(3);
    expect(again.reward_ids).toHaveLength(4);
    expect(again.earn_rule_ids).toHaveLength(3);

    const tiers = ok<{ items: { name: string; threshold_value: string }[] }>(
      await call('GET', '/loyalty/tiers'),
    );
    expect(tiers.items.map((tier) => tier.name)).toEqual(['Base', 'Silver', 'Gold']);
    const rewards = ok<{ items: { points_cost: number; value_by_currency: Json }[] }>(
      await call('GET', '/loyalty/rewards'),
    );
    expect(rewards.items.map((reward) => reward.points_cost)).toEqual([500, 1000, 2000, 5000]);
    expect(rewards.items[0]?.value_by_currency).toEqual({ BAM: '5' });
    const rules = ok<{ items: { rule_type: string; points_fixed: number | null }[] }>(
      await call('GET', '/loyalty/earn-rules'),
    );
    expect(
      rules.items
        .filter((rule) => rule.rule_type !== 'purchase')
        .map((rule) => [rule.rule_type, rule.points_fixed]),
    ).toEqual([
      ['signup', 100],
      ['newsletter_opt_in', 50],
      ['review', 50],
    ]);

    // A program made from another template is not set up again.
    const other = await setup('simple_points');
    expect(other.status).toBe(409);
    expect(errorOf(other)).toMatchObject({ code: 'LOYALTY_PROGRAM_EXISTS' });
    ok(await call('POST', '/loyalty/program/activate', {}));
  });

  it('explains a member balance: lots, pending, expiries, debt and recent entries', async () => {
    const { memberId, customerId } = await enroll('explain@mcp.test');
    ok(
      await call('POST', '/loyalty/points/adjust', {
        customer_id: customerId,
        points: 600,
        reason_code: 'goodwill',
      }),
    );
    ok(
      await call('POST', '/loyalty/points/adjust', {
        customer_id: customerId,
        points: 200,
        reason_code: 'promotion',
        available_immediately: false,
      }),
    );
    ok(
      await call('POST', '/loyalty/points/adjust', {
        customer_id: customerId,
        points: -100,
        reason_code: 'correction',
      }),
    );
    const explained = ok<Explanation>(
      await call('POST', '/loyalty/member/explain-balance', { id: memberId }, reader),
    );
    expect(explained.member.id).toBe(memberId);
    expect(explained.member.balance_available).toBe(500);
    expect(explained.spendable_points).toBe(500);
    expect(explained.debt_points).toBe(0);
    expect(explained.tier?.name).toBe('Base');
    expect(explained.lots.map((lot) => [lot.status, lot.points_remaining]).sort()).toEqual([
      ['available', 500],
      ['pending', 200],
    ]);
    expect(explained.pending_schedule.reduce((sum, row) => sum + row.points, 0)).toBe(200);
    // Template programs expire lots after 12 months.
    expect(explained.expiries).toHaveLength(1);
    expect(explained.expiries[0]?.points).toBe(500);
    expect(explained.recent_entries.map((entry) => entry.explanation.code)).toEqual([
      'adjust.correction',
      'adjust.promotion',
      'adjust.goodwill',
    ]);
    expect(explained.recent_entries[0]?.explanation.params).toMatchObject({ points: -100 });

    // By customer id, the same member.
    const byCustomer = ok<Explanation>(
      await call('POST', '/loyalty/member/explain-balance', { customer_id: customerId }),
    );
    expect(byCustomer.member.id).toBe(memberId);
    expect((await call('POST', '/loyalty/member/explain-balance', {})).status).toBe(422);
  });

  it('estimates a program without earnings from the orders of the store', async () => {
    const channelId = decodePublicId('chn', bamChannel) ?? '';
    const order = { channelId, email: 'guest@mcp.test', currency: 'BAM', placedAt: new Date() };
    await placedOrder(app, { ...order, total: '100.00', refunded: '40.00' });
    await placedOrder(app, { ...order, total: '90.00', status: 'cancelled' });
    const estimate = ok<Simulation>(
      await call('POST', '/loyalty/program/simulate', {
        changes: { channels: [{ channel_id: bamChannel, earn_points_per_unit: '10' }] },
        sample: { last_n_days: 30 },
      }),
    );
    expect(estimate).toMatchObject({
      source: 'order_history',
      orders_evaluated: 1,
      points_issued_current: 300,
      points_issued_proposed: 600,
      est_monthly_cost_current: { amount: '3.00', currency: 'BAM' },
    });
    expect(estimate.assumptions).toContain('all_orders_earn');
  });

  it('simulates a new earn rate and an order cap over the purchase earn history', async () => {
    const { memberId, customerId } = await enroll('simulate@mcp.test');
    const program = ok<{ id: string }>(await call('GET', '/loyalty/program'));
    const programRaw = decodePublicId('lpg', program.id) ?? '';
    const memberRaw = decodePublicId('lmb', memberId) ?? '';
    const customerRaw = decodePublicId('cus', customerId) ?? '';
    const earn = async (orderId: string, points: number, breakdown: Json, key: string) =>
      app.inEnvironment(() =>
        db.execute(sql`insert into loyalty_points_ledger
          (id, program_id, member_id, customer_id, entry_type, points, credit_status, source_type,
           source_id, order_id, rule_type, breakdown, idempotency_key, balance_after_available,
           balance_after_pending, actor_type)
          values (${newId()}, ${programRaw}, ${memberRaw}, ${customerRaw}, 'earn', ${points},
           'available', 'order', ${orderId}, ${orderId}, 'purchase', ${JSON.stringify(breakdown)}::jsonb,
           ${key}, 0, 0, 'system')`),
      );
    const base = {
      currency: 'BAM',
      raw: '500.0000',
      earn_points_per_unit: '5.0000',
      campaign_mult: '1.000',
      rounding_mode: 'floor',
      tier: null,
      applied_rule_ids: [],
    };
    const first = newId();
    const second = newId();
    await earn(first, 500, base, `earn:order:${first}:purchase`);
    await earn(first, 50, { raw: '50', campaign_mult: '1.000' }, `earn:order:${first}:bonus`);
    await earn(second, 500, base, `earn:order:${second}:purchase`);

    const unchanged = ok<Simulation>(await call('POST', '/loyalty/program/simulate', {}, reader));
    expect(unchanged).toMatchObject({
      orders_evaluated: 2,
      truncated: false,
      points_issued_current: 1050,
      points_issued_proposed: 1050,
      est_cost_current: { amount: '10.50', currency: 'BAM' },
    });

    // 10 points per BAM doubles the base points; the bonus stays.
    const doubled = ok<Simulation>(
      await call('POST', '/loyalty/program/simulate', {
        changes: { channels: [{ channel_id: bamChannel, earn_points_per_unit: '10' }] },
        sample: { last_n_days: 30 },
      }),
    );
    expect(doubled.points_issued_proposed).toBe(2050);
    expect(doubled.est_cost_proposed).toEqual({ amount: '20.50', currency: 'BAM' });
    expect(doubled.est_monthly_cost_current).toEqual({ amount: '10.50', currency: 'BAM' });
    expect(doubled.assumptions).toContain('bonus_rules_unchanged');
    expect(doubled.tier_distribution_current.reduce((sum, row) => sum + row.members, 0)).toBe(2);

    // A cap per order and a lower point value.
    const capped = ok<Simulation>(
      await call('POST', '/loyalty/program/simulate', {
        changes: {
          channels: [{ channel_id: bamChannel, earn_points_per_unit: '10' }],
          program: { max_points_per_order: 800, liability_point_value_amount: '0.005' },
        },
      }),
    );
    expect(capped.points_issued_proposed).toBe(1600);
    expect(capped.est_cost_proposed).toEqual({ amount: '8.00', currency: 'BAM' });

    // A channel outside the program is refused; nothing is written.
    const outside = await call('POST', '/loyalty/program/simulate', {
      changes: { channels: [{ channel_id: 'chn_unknown', earn_points_per_unit: '10' }] },
    });
    expect(outside.status).toBe(422);
  });

  it('simulates changed earn rules', async () => {
    const rules = ok<{ items: { id: string; rule_type: string; is_system: boolean }[] }>(
      await call('GET', '/loyalty/earn-rules'),
    ).items;
    const signup = rules.find((rule) => rule.rule_type === 'signup')?.id ?? '';
    const campaign = ok<{ id: string }>(
      await call('POST', '/loyalty/earn-rules', {
        rule_type: 'purchase',
        name: 'Double points',
        award_mode: 'multiplier',
        multiplier: '2',
      }),
      201,
    ).id;
    // One more order of 100 BAM with the campaign, and one sign-up award.
    const { memberId, customerId } = await enroll('rules@mcp.test');
    const [program, member, customer] = [
      decodePublicId('lpg', ok<{ id: string }>(await call('GET', '/loyalty/program')).id) ?? '',
      decodePublicId('lmb', memberId) ?? '',
      decodePublicId('cus', customerId) ?? '',
    ];
    const order = newId();
    const entry = (rule: string | null, type: string, points: number, breakdown: Json | null) =>
      app.inEnvironment(() =>
        db.execute(sql`insert into loyalty_points_ledger
          (id, program_id, member_id, customer_id, entry_type, points, credit_status, source_type,
           source_id, order_id, rule_type, earn_rule_id, breakdown, idempotency_key,
           balance_after_available, balance_after_pending, actor_type)
          values (${newId()}, ${program}, ${member}, ${customer}, 'earn', ${points}, 'available',
           ${breakdown ? 'order' : 'customer'}, ${breakdown ? order : customer},
           ${breakdown ? order : null}, ${type}, ${rule},
           ${breakdown ? JSON.stringify(breakdown) : null}::jsonb, ${newId()}, 0, 0, 'system')`),
      );
    await entry(null, 'purchase', 1000, {
      currency: 'BAM',
      raw: '500.0000',
      earn_points_per_unit: '5.0000',
      campaign_mult: '2.000',
      tier: null,
      applied_rule_ids: [campaign],
      lines: [{ points: '500.0000', rate: '5.0000', line_mult: '1.000' }],
    });
    await entry(decodePublicId('ler', signup) ?? '', 'signup', 100, null);
    const simulate = async (changes: Json[]) =>
      ok<Simulation>(
        await call('POST', '/loyalty/program/simulate', { changes: { rules: changes } }),
      );
    // 1 050 points of the two orders before, and the 1 000 of this one.
    const triple = await simulate([{ rule_id: campaign, multiplier: '3' }]);
    expect(triple.points_issued_current).toBe(2050);
    expect(triple.points_issued_proposed).toBe(2550);
    const off = await simulate([
      { rule_id: campaign, is_active: false },
      { rule_id: signup, points_fixed: 250 },
    ]);
    expect(off.points_issued_current).toBe(2150);
    expect(off.points_issued_proposed).toBe(1050 + 500 + 250);
    const unknown = await call('POST', '/loyalty/program/simulate', {
      changes: { rules: [{ rule_id: 'ler_unknown', is_active: false }] },
    });
    expect(unknown.status).toBe(422);
  });
});
