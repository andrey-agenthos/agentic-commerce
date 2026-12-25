import { decodePublicId, encodePublicId, type Order } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { applyOrderWork } from '../src/loyalty/order-earn.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.4 earn rules (part 1): CRUD with the §5.6 checks and the system purchase rule; §8.2 with a
 * line multiplier on one product (AC-F20-02's ×2 winter campaign), an order campaign that stacks,
 * a fixed bonus over a minimum order, a points budget that deactivates its rule, and refunds of
 * a bonus pro rata.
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
const call = (method: 'GET' | 'POST' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const member = () =>
  call('GET', `/loyalty/member?customer_id=${customerId}`).then((result) =>
    ok<{ balance_available: number; balance_pending: number; points_debt: number }>(result),
  );

function order(
  lines: { net: string; quantity?: number; refunded?: number; product?: string }[],
  extra: Partial<Record<string, unknown>> = {},
): Order {
  const id = encodePublicId('ord', newId());
  return {
    id,
    origin: 'checkout',
    currency: 'BAM',
    customer: { id: customerId, email: null, first_name: null, last_name: null, is_guest: false },
    channel: { id: channelId, slug: 'lery', code: 'LERY', currency: 'BAM', color: null },
    lines: lines.map((line, index) => ({
      id: `orl_${String(index)}`,
      product_id: line.product ?? null,
      variant_id: null,
      is_gift: false,
      is_gift_card: false,
      product_type_kind: 'physical',
      total_price: { net: line.net, gross: line.net },
      quantity: line.quantity ?? 1,
      quantity_refunded: line.refunded ?? 0,
      quantity_cancelled: 0,
    })),
    totals: {
      shipping: { net: '15.00', gross: '15.00' },
      total: { net: '1000.00', gross: '1000.00' },
    },
    payment: { gift_card_tender: '0.00', store_credit_tender: '0.00' },
    refunds: [],
    paid_at: new Date().toISOString(),
    fulfilled_at: null,
    ...extra,
  } as unknown as Order;
}

const apply = (kind: string, ref: string, value: Order, occurredAt = new Date()) =>
  app.inEnvironment(async () => {
    const [row] = await db.select().from(schema.loyaltyProgram).limit(1);
    if (!row) throw new Error('no program');
    await applyOrderWork(
      {
        id: app.env.id,
        organization_id: app.orgId,
        store_id: app.env.storeId,
        type: 'production',
      },
      row,
      { kind: kind as never, ref, occurred_at: occurredAt },
      value,
      14,
      new Date(),
    );
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-earn-rules' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write']);
  const channel = await app.seedChannel('LERY', 'BAM');
  channelId = channel.id;
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Rules Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      earn_basis_tax_mode: 'net',
      rounding_mode: 'floor',
      pending_mode: 'immediate',
      expiry_policy: 'none',
      channels: [{ channel_id: channel.id, point_value_amount: '0.01', earn_points_per_unit: '1' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(sql`insert into customer (id, email) values (${raw}, ${'rules@example.com'})`),
  );
  customerId = encodePublicId('cus', raw);
  ok(await call('POST', '/loyalty/members/enroll', { customer_id: customerId }));
});

afterAll(async () => {
  await app.stop();
});

type Rule = { id: string; is_active: boolean; is_system: boolean; awarded_points_total: number };
const errorCode = (result: Result) => errorOf(result)?.code;
const rule = (body: Json) => call('POST', '/loyalty/earn-rules', body);

describe('F20.4 earn rules', () => {
  it('keeps the system purchase rule and checks rule settings', async () => {
    const list = ok<{ items: Rule[] }>(await call('GET', '/loyalty/earn-rules'));
    expect(list.items).toHaveLength(1);
    const system = list.items[0];
    expect(system).toMatchObject({ is_system: true });
    expect(errorCode(await call('DELETE', `/loyalty/earn-rules/${system?.id ?? ''}`))).toBe(
      'DEPENDENCY',
    );
    expect(
      errorCode(
        await rule({
          rule_type: 'signup',
          name: 'Welcome',
          award_mode: 'multiplier',
          multiplier: '2',
        }),
      ),
    ).toBe('LOYALTY_RULE_INVALID');
    expect(
      errorCode(await rule({ rule_type: 'purchase', name: 'No value', award_mode: 'fixed' })),
    ).toBe('LOYALTY_RULE_INVALID');
    const draft = ok<Rule>(
      await rule({ rule_type: 'signup', name: 'Welcome', award_mode: 'fixed', points_fixed: 50 }),
      201,
    );
    expect(
      ok<{ deleted: boolean }>(await call('DELETE', `/loyalty/earn-rules/${draft.id}`)),
    ).toMatchObject({
      deleted: true,
    });
  });

  it('applies a line ×2, a stacking order campaign and a fixed bonus, then refunds pro rata', async () => {
    const winter = 'prd_winter_jacket';
    const lineRule = ok<Rule>(
      await rule({
        rule_type: 'purchase',
        name: 'Winter ×2',
        award_mode: 'multiplier',
        multiplier: '2',
        scope: 'line',
        conditions: { products: { include: { product_ids: [winter] } } },
      }),
      201,
    );
    ok(
      await rule({
        rule_type: 'purchase',
        name: 'Weekend ×1.5',
        award_mode: 'multiplier',
        multiplier: '1.5',
        stacking: 'multiply',
        starts_at: new Date(Date.now() - DAY).toISOString(),
        ends_at: new Date(Date.now() + DAY).toISOString(),
      }),
      201,
    );
    ok(
      await rule({
        rule_type: 'purchase',
        name: 'Big basket',
        award_mode: 'fixed',
        points_fixed: 100,
        conditions: { min_order_amount: { BAM: '400.00' } },
      }),
      201,
    );
    // An expired campaign never applies.
    ok(
      await rule({
        rule_type: 'purchase',
        name: 'Last month ×5',
        award_mode: 'multiplier',
        multiplier: '5',
        starts_at: new Date(Date.now() - 40 * DAY).toISOString(),
        ends_at: new Date(Date.now() - 10 * DAY).toISOString(),
      }),
      201,
    );

    // (300 × 2 + 112.50) × 1.5 = 1 068.75 → 1 068, + 100 bonus.
    const paid = order([{ net: '300.00', product: winter }, { net: '112.50' }]);
    await apply('paid', 'paid', paid);
    await apply('paid', 'paid', paid);
    expect((await member()).balance_available).toBe(1168);
    const earned = (await app.eventsOf('loyalty.points_earned')).map((row) => row.data as Json);
    expect(earned.map((data) => data['points']).sort()).toEqual([100, 1068]);
    const base = earned.find((data) => data['points'] === 1068);
    expect(
      (base?.['breakdown_summary'] as { multipliers: { rule_id: string }[] }).multipliers.map(
        (entry) => entry.rule_id,
      ),
    ).toContain(lineRule.id);

    // Half of the basis refunded: 534 + 50 back.
    const half = {
      ...paid,
      lines: paid.lines.map((line) => ({ ...line, quantity_refunded: line.quantity })),
    };
    half.lines[1] = { ...paid.lines[1], quantity_refunded: 0 } as Order['lines'][number];
    await apply('refunded', 'rfd_1', half);
    // 300 of 412.50 refunded: round_half_up(1068 × 300/412.5) = 777, round_half_up(100 × …) = 73.
    expect((await member()).balance_available).toBe(1168 - 777 - 73);
  });

  it('stops a bonus at its budget and deactivates it', async () => {
    const capped = ok<Rule>(
      await rule({
        rule_type: 'purchase',
        name: 'First 150 points',
        award_mode: 'fixed',
        points_fixed: 100,
        budget_points_total: 150,
      }),
      201,
    );
    const before = (await member()).balance_available;
    await apply('paid', 'paid', order([{ net: '10.00' }]));
    await apply('paid', 'paid', order([{ net: '10.00' }]));
    await apply('paid', 'paid', order([{ net: '10.00' }]));
    const after = ok<Rule>(await call('GET', `/loyalty/earn-rules/${capped.id}`));
    expect(after).toMatchObject({ is_active: false, awarded_points_total: 150 });
    expect(await app.eventsOf('loyalty.earn_rule.budget_exhausted')).toHaveLength(1);
    // Per order: 10 × 1.5 (weekend) = 15 base, bonus 100, then 50, then none.
    expect((await member()).balance_available - before).toBe(45 + 150);
  });

  it('pays the signup bonus once to members who joined while the rule was live', async () => {
    const before = (await member()).balance_available;
    ok(
      await rule({ rule_type: 'signup', name: 'Welcome', award_mode: 'fixed', points_fixed: 50 }),
      201,
    );
    await loyaltyPointsTick();
    // The member joined before the rule: no bonus.
    expect((await member()).balance_available).toBe(before);

    const raw = newId();
    await app.inEnvironment(() =>
      db.execute(sql`insert into customer (id, email) values (${raw}, ${'welcome@example.com'})`),
    );
    const newcomer = encodePublicId('cus', raw);
    ok(await call('POST', '/loyalty/members/enroll', { customer_id: newcomer }));
    await loyaltyPointsTick();
    await loyaltyPointsTick();
    const joined = ok<{ balance_available: number }>(
      await call('GET', `/loyalty/member?customer_id=${newcomer}`),
    );
    expect(joined.balance_available).toBe(50);
    const signup = (await app.eventsOf('loyalty.points_earned')).filter(
      (row) => (row.data as Json)['rule_type'] === 'signup',
    );
    expect(signup).toHaveLength(1);
  });

  it('awards a review once, a photo review on top, and reverses both when the review goes', async () => {
    ok(
      await rule({
        rule_type: 'review',
        name: 'Review',
        award_mode: 'fixed',
        points_fixed: 20,
        pending_override: 'immediate',
        conditions: { review: { min_body_length: 10 } },
      }),
      201,
    );
    ok(
      await rule({
        rule_type: 'photo_review',
        name: 'Photo',
        award_mode: 'fixed',
        points_fixed: 30,
        pending_override: 'immediate',
      }),
      201,
    );
    const before = (await member()).balance_available;
    const reviewId = newId();
    const queue = (kind: string, payload: Json) =>
      app.inEnvironment(() =>
        db.execute(sql`insert into loyalty_event_work (id, kind, subject_id, payload, occurred_at)
          values (${newId()}, ${kind}, ${reviewId}, ${JSON.stringify(payload)}::jsonb, now())
          on conflict do nothing`),
      );
    await queue('review_published', {
      customer_id: customerId,
      rating: 5,
      body_length: 40,
      verified_purchase: true,
      has_media: true,
    });
    await loyaltyPointsTick();
    await loyaltyPointsTick();
    expect((await member()).balance_available).toBe(before + 50);

    await queue('review_removed', {});
    await loyaltyPointsTick();
    expect((await member()).balance_available).toBe(before);
  });

  it('pays the newsletter opt-in once per customer', async () => {
    ok(
      await rule({
        rule_type: 'newsletter_opt_in',
        name: 'Newsletter',
        award_mode: 'fixed',
        points_fixed: 15,
        pending_override: 'immediate',
      }),
      201,
    );
    const before = (await member()).balance_available;
    const subject = decodePublicId('cus', customerId) ?? '';
    const queue = () =>
      app.inEnvironment(() =>
        db.execute(sql`insert into loyalty_event_work (id, kind, subject_id, occurred_at)
          values (${newId()}, 'newsletter_opt_in', ${subject}, now()) on conflict do nothing`),
      );
    await queue();
    await loyaltyPointsTick();
    // Running the row again (a retry) earns nothing: the ledger key is per member.
    await app.inEnvironment(() =>
      db.execute(
        sql`update loyalty_event_work set processed_at = null where kind = 'newsletter_opt_in'`,
      ),
    );
    await loyaltyPointsTick();
    expect((await member()).balance_available).toBe(before + 15);
  });
});
