import { decodePublicId, encodePublicId, type Order } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { applyOrderWork, drainGuestClaims, type GuestOrders } from '../src/loyalty/order-earn.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.3 guest claim (BR-F20-16, AC-F20-32): a claimed guest profile's paid orders within the
 * lookback are queued once and earn; points whose return window passed are available.
 */

let app: CatalogApp;
let admin: string;
let channelId: string;
const DAY = 86_400_000;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const environment = () => ({
  id: app.env.id,
  organization_id: app.orgId,
  store_id: app.env.storeId,
  type: 'production',
});
const program = () =>
  app.inEnvironment(async () => {
    const [row] = await db.select().from(schema.loyaltyProgram).limit(1);
    if (!row) throw new Error('no program');
    return row;
  });

function order(id: string, customer: string, net: string, paidAt: Date, fulfilledAt: Date): Order {
  return {
    id,
    origin: 'checkout',
    status: 'fulfilled',
    currency: 'BAM',
    customer: { id: customer, email: null, first_name: null, last_name: null, is_guest: false },
    channel: { id: channelId, slug: 'lgc', code: 'LGC', currency: 'BAM', color: null },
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
    placed_at: paidAt.toISOString(),
    paid_at: paidAt.toISOString(),
    fulfilled_at: fulfilledAt.toISOString(),
  } as unknown as Order;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-guest-claim' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write']);
  const channel = await app.seedChannel('LGC', 'BAM');
  channelId = channel.id;
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Claim Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      earn_basis_tax_mode: 'net',
      pending_mode: 'return_window',
      expiry_policy: 'none',
      allow_guest_earning_claim: true,
      guest_claim_lookback_days: 90,
      channels: [{ channel_id: channel.id, point_value_amount: '0.01', earn_points_per_unit: '1' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
}, 180_000);

afterAll(() => app.stop());

describe('F20.3 guest claim', () => {
  it('credits a guest order of 40 days ago, less its refund, once the account is claimed (AC-F20-32)', async () => {
    const raw = newId();
    await app.inEnvironment(() =>
      db.execute(sql`insert into customer (id, email) values (${raw}, ${'guest@example.com'})`),
    );
    const customer = encodePublicId('cus', raw);
    ok(await call('POST', '/loyalty/members/enroll', { customer_id: customer }));
    const now = new Date();
    const old = order(
      encodePublicId('ord', newId()),
      customer,
      '80.00',
      new Date(now.getTime() - 40 * DAY),
      new Date(now.getTime() - 35 * DAY),
    );
    // A quarter of it was given back before the claim.
    old.refunds = [
      {
        status: 'succeeded',
        is_settlement: false,
        reason_code: 'goodwill',
        adjustment_amount: '0.00',
        shipping_amount: '0.00',
        lines: [{ order_line_id: 'orl_0', quantity: 0, amount: '20.00', is_cancellation: false }],
      },
    ] as unknown as Order['refunds'];
    const cancelled = {
      id: encodePublicId('ord', newId()),
      status: 'cancelled' as const,
      paid_at: old.paid_at,
      fulfilled_at: null,
      delivered_at: null,
    };
    const unpaid = {
      id: encodePublicId('ord', newId()),
      status: 'unfulfilled' as const,
      paid_at: null,
      fulfilled_at: null,
      delivered_at: null,
    };
    const asked: Date[] = [];
    const reader: GuestOrders = (customerId, since) => {
      expect(customerId).toBe(raw);
      asked.push(since);
      return Promise.resolve([
        {
          id: old.id,
          status: 'fulfilled',
          paid_at: old.paid_at,
          fulfilled_at: old.fulfilled_at,
          delivered_at: null,
        },
        cancelled,
        unpaid,
      ]);
    };
    await app.inEnvironment(() =>
      db.execute(sql`insert into loyalty_event_work (id, kind, subject_id, payload, occurred_at)
                     values (gen_random_uuid(), 'guest_claim', ${raw}::uuid, '{}'::jsonb, now())`),
    );
    const row = await program();
    expect(await app.inEnvironment(() => drainGuestClaims(reader, row, now))).toBe(2);
    // Processed once: a second run queues nothing.
    expect(await app.inEnvironment(() => drainGuestClaims(reader, row, now))).toBe(0);
    expect(asked).toHaveLength(1);
    expect(now.getTime() - (asked[0]?.getTime() ?? 0)).toBeGreaterThan(89 * DAY);

    const work = await app.inEnvironment(
      async () =>
        (
          await db.execute<{ kind: string; ref: string; occurred_at: Date }>(sql`
          select kind, ref, occurred_at from loyalty_order_work
           where order_id = ${decodePublicId('ord', old.id)}::uuid order by kind desc`)
        ).rows,
    );
    expect(work.map((item) => `${item.kind}:${item.ref}`)).toEqual([
      'paid:guest_claim',
      'fulfilled:guest_claim',
    ]);
    // The points job applies them like any order work (here with the order as order.get answers).
    for (const item of work) {
      await app.inEnvironment(() =>
        applyOrderWork(
          environment(),
          row,
          { kind: item.kind as never, ref: item.ref, occurred_at: new Date(item.occurred_at) },
          old,
          14,
          now,
        ),
      );
    }
    await loyaltyPointsTick(now);
    const member = ok<{ balance_available: number; balance_pending: number }>(
      await call('GET', `/loyalty/member?customer_id=${customer}`),
    );
    // Fulfilled 35 days ago + 14 fallback days + 14 return days is past: available.
    expect(member).toMatchObject({ balance_available: 60, balance_pending: 0 });
  });
});
