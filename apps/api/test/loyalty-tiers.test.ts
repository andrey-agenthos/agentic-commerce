import { encodePublicId, type Order } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { applyOrderWork } from '../src/loyalty/order-earn.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.6 tiers (part 1): the ladder rules (base tier, unique thresholds, ranks by threshold), the
 * initial tier of members, AC-F20-14 (immediate upgrade with history, event and the reach
 * bonus), the tier multiplier in purchase points, AC-F20-15 (grace, then downgrade) and AC-F20-16
 * (a manual tier locked against the daily job), member counts and archive.
 */

let app: CatalogApp;
let admin: string;
let customerId: string;
let channelId: string;
const DAY = 86_400_000;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const errorCode = (result: Result) => errorOf(result)?.code;

type Member = {
  id: string;
  tier_id: string | null;
  tier_valid_until: string | null;
  tier_grace_until: string | null;
  tier_locked_until: string | null;
  tier_qualifying_value: string;
  balance_available: number;
};
type Tier = { id: string; name: string; rank: number; member_count: number; version: number };
const member = () =>
  call('GET', `/loyalty/member?customer_id=${customerId}`).then((result) => ok<Member>(result));
const tier = (body: Json) => call('POST', '/loyalty/tiers', body);

function order(net: string): Order {
  return {
    id: encodePublicId('ord', newId()),
    origin: 'checkout',
    currency: 'BAM',
    customer: { id: customerId, email: null, first_name: null, last_name: null, is_guest: false },
    channel: { id: channelId, slug: 'tier', code: 'TIER', currency: 'BAM', color: null },
    lines: [
      {
        id: 'orl_0',
        product_id: null,
        variant_id: null,
        is_gift: false,
        is_gift_card: false,
        product_type_kind: 'physical',
        total_price: { net, gross: net },
        quantity: 1,
        quantity_refunded: 0,
        quantity_cancelled: 0,
      },
    ],
    totals: {
      shipping: { net: '0.00', gross: '0.00' },
      total: { net: '1000.00', gross: '1000.00' },
    },
    payment: { gift_card_tender: '0.00', store_credit_tender: '0.00' },
    refunds: [],
    paid_at: new Date().toISOString(),
    fulfilled_at: null,
  } as unknown as Order;
}

const environment = () => ({
  id: app.env.id,
  organization_id: app.orgId,
  store_id: app.env.storeId,
  type: 'production',
});

const paid = (value: Order) =>
  app.inEnvironment(async () => {
    const [row] = await db.select().from(schema.loyaltyProgram).limit(1);
    if (!row) throw new Error('no program');
    await applyOrderWork(
      environment(),
      row,
      { kind: 'paid', ref: value.id, occurred_at: new Date() },
      value,
      14,
      new Date(),
    );
  });

let base: Tier;
let silver: Tier;
let gold: Tier;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-tiers' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write', 'loyalty:adjust_points']);
  const channel = await app.seedChannel('TIER', 'BAM');
  channelId = channel.id;
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Tier Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      earn_basis_tax_mode: 'net',
      rounding_mode: 'floor',
      pending_mode: 'immediate',
      expiry_policy: 'none',
      tier_metric: 'points',
      tier_period: 'rolling_12_months',
      tier_retention_months: 12,
      tier_grace_days: 30,
      tier_downgrade_mode: 'to_qualified',
      channels: [{ channel_id: channel.id, point_value_amount: '0.01', earn_points_per_unit: '1' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(sql`insert into customer (id, email) values (${raw}, ${'tiers@example.com'})`),
  );
  customerId = encodePublicId('cus', raw);
  ok(await call('POST', '/loyalty/members/enroll', { customer_id: customerId }));
});

afterAll(async () => {
  await app.stop();
});

describe('F20.6 tiers', () => {
  it('builds a ladder from a base tier and ranks tiers by threshold', async () => {
    expect(errorCode(await tier({ name: 'Silver', threshold_value: '1000' }))).toBe(
      'LOYALTY_TIER_INVALID',
    );
    base = ok<Tier>(await tier({ name: 'Base', threshold_value: '0' }), 201);
    // Created out of order: ranks follow the thresholds.
    gold = ok<Tier>(
      await tier({
        name: 'Gold',
        threshold_value: '3000',
        retention_threshold_value: '2500',
        earn_multiplier: '2',
        benefits: {
          signup_bonus_on_reach: { points: 100 },
          free_shipping: { enabled: true },
          custom_perks: [{ title: 'Priority support' }],
        },
      }),
      201,
    );
    silver = ok<Tier>(await tier({ name: 'Silver', threshold_value: '1000' }), 201);
    expect(errorCode(await tier({ name: 'Copper', threshold_value: '1000' }))).toBe(
      'LOYALTY_TIER_INVALID',
    );
    expect(errorCode(await tier({ name: 'gold', threshold_value: '5000' }))).toBe(
      'LOYALTY_TIER_INVALID',
    );
    const list = ok<{ items: Tier[] }>(await call('GET', '/loyalty/tiers'));
    expect(list.items.map((item) => [item.name, item.rank])).toEqual([
      ['Base', 0],
      ['Silver', 1],
      ['Gold', 2],
    ]);
    expect(
      errorCode(await call('PATCH', `/loyalty/tiers/${base.id}`, { threshold_value: '10' })),
    ).toBe('LOYALTY_TIER_INVALID');
    // The member who joined before the ladder is placed in the base tier.
    const before = await member();
    expect(before.tier_id).toBe(base.id);
    expect(list.items[0]?.member_count).toBe(1);
  });

  it('upgrades at once when the qualifying points reach a tier (AC-F20-14)', async () => {
    await paid(order('3042.00'));
    const after = await member();
    expect(after.tier_id).toBe(gold.id);
    expect(after.tier_qualifying_value).toBe('3042');
    // The reach bonus of Gold is credited (it does not count toward tiers).
    expect(after.balance_available).toBe(3042 + 100);
    const history = ok<{ items: { direction: string; reason: string; to_tier: { id: string } }[] }>(
      await call('GET', `/loyalty/members/${after.id}/tier-history`),
    );
    expect(history.items[0]).toMatchObject({
      direction: 'upgrade',
      reason: 'qualification',
      to_tier: { id: gold.id },
    });
    const changed = await app.eventsOf('loyalty.tier_changed');
    const last = changed[changed.length - 1] as unknown as { data: Record<string, unknown> };
    expect(last.data).toMatchObject({
      new_tier: { id: gold.id, name: 'Gold', rank: 2 },
      direction: 'upgrade',
      benefits: { earn_multiplier: '2.000', free_shipping: true },
    });
  });

  it('multiplies purchase points by the tier multiplier', async () => {
    const before = await member();
    await paid(order('100.00'));
    const after = await member();
    expect(after.balance_available - before.balance_available).toBe(200);
  });

  it('counts the members of each tier', async () => {
    const tiers = ok<{ items: Tier[] }>(await call('GET', '/loyalty/tiers'));
    expect(tiers.items.map((item) => [item.name, item.member_count])).toEqual([
      ['Base', 0],
      ['Silver', 0],
      ['Gold', 1],
    ]);
  });

  it('starts grace after validity and then downgrades (AC-F20-15)', async () => {
    const start = await member();
    const validUntil = new Date(`${start.tier_valid_until ?? ''}T12:00:00Z`).getTime();
    // A day after validity nothing counts any more (the points are older than 12 months).
    await loyaltyPointsTick(new Date(validUntil + DAY));
    const grace = await member();
    expect(grace.tier_id).toBe(gold.id);
    expect(grace.tier_grace_until).toBe(
      new Date(validUntil + DAY + 30 * DAY).toISOString().slice(0, 10),
    );
    expect(await app.eventsOf('loyalty.tier_grace_started')).toHaveLength(1);
    await loyaltyPointsTick(new Date(validUntil + 32 * DAY));
    const after = await member();
    expect(after.tier_id).toBe(base.id);
    expect(after.tier_grace_until).toBeNull();
    const history = ok<{ items: { direction: string; reason: string }[] }>(
      await call('GET', `/loyalty/members/${after.id}/tier-history`),
    );
    expect(history.items[0]).toMatchObject({ direction: 'downgrade', reason: 'grace_expired' });
  });

  it('keeps a manual tier locked against the daily job (AC-F20-16)', async () => {
    const current = await member();
    const lockedUntil = new Date(Date.now() + 200 * DAY).toISOString().slice(0, 10);
    expect(
      errorCode(
        await call('POST', `/loyalty/members/${current.id}/tier`, {
          tier_id: gold.id,
          locked_until: new Date(Date.now() + 4 * 365 * DAY).toISOString().slice(0, 10),
        }),
      ),
    ).toBe('LOYALTY_TIER_INVALID');
    const set = ok<Member>(
      await call('POST', `/loyalty/members/${current.id}/tier`, {
        tier_id: gold.id,
        locked_until: lockedUntil,
        note: 'VIP',
      }),
    );
    expect(set).toMatchObject({ tier_id: gold.id, tier_locked_until: lockedUntil });
    await loyaltyPointsTick(new Date(Date.now() + 100 * DAY));
    expect((await member()).tier_id).toBe(gold.id);
  });

  it('moves the members of an archived tier and keeps the base tier', async () => {
    expect(errorCode(await call('POST', `/loyalty/tiers/${base.id}/archive`, {}))).toBe(
      'DEPENDENCY',
    );
    const archived = ok<Tier & { status: string }>(
      await call('POST', `/loyalty/tiers/${gold.id}/archive`, {}),
    );
    expect(archived.status).toBe('archived');
    expect((await member()).tier_id).toBe(silver.id);
    const list = ok<{ items: Tier[] }>(await call('GET', '/loyalty/tiers'));
    expect(list.items.map((item) => item.name)).toEqual(['Base', 'Silver']);
  });
});
