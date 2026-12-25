import { encodePublicId, type Order } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { applyOrderWork } from '../src/loyalty/order-earn.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.3 purchase earning and reversal: AC-F20-01 (412 points from 300.00 + 112.50, once),
 * AC-F20-03 (return window anchored on delivery, then released), AC-F20-04 (two half refunds
 * reverse 534 + 534 of 1 068 without drift) and cancellation. Orders are given as `order.get`
 * would answer them; the job reads them through that operation.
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
const call = (method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const member = () =>
  call('GET', `/loyalty/member?customer_id=${customerId}`).then((result) =>
    ok<{ balance_available: number; balance_pending: number; points_debt: number }>(result),
  );

function order(
  lines: { net: string; quantity?: number; refunded?: number; bundle?: number; kind?: string }[],
  extra: Partial<Record<string, unknown>> = {},
): Order {
  const id = encodePublicId('ord', newId());
  return {
    id,
    origin: 'checkout',
    currency: 'BAM',
    customer: { id: customerId, email: null, first_name: null, last_name: null, is_guest: false },
    channel: { id: channelId, slug: 'loyo', code: 'LOYO', currency: 'BAM', color: null },
    lines: lines.map((line, index) => ({
      id: `orl_${String(index)}`,
      is_gift: false,
      is_gift_card: false,
      product_type_kind: line.kind ?? 'physical',
      bundle_parent_line_id: line.bundle === undefined ? null : `orl_${String(line.bundle)}`,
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
  app = await startCatalogApp({ slug: 'loyalty-orders' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write']);
  const channel = await app.seedChannel('LOYO', 'BAM');
  channelId = channel.id;
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Order Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      earn_basis_tax_mode: 'net',
      rounding_mode: 'floor',
      pending_mode: 'return_window',
      pending_days: 0,
      expiry_policy: 'none',
      channels: [{ channel_id: channel.id, point_value_amount: '0.01', earn_points_per_unit: '1' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(sql`insert into customer (id, email) values (${raw}, ${'orders@example.com'})`),
  );
  customerId = encodePublicId('cus', raw);
  ok(await call('POST', '/loyalty/members/enroll', { customer_id: customerId }));
});

afterAll(async () => {
  await app.stop();
});

describe('F20.3 purchase points', () => {
  it('earns once per order from the net basis (AC-F20-01) and releases after the return window (AC-F20-03)', async () => {
    const paid = order([{ net: '300.00' }, { net: '112.50' }]);
    await apply('paid', 'paid', paid);
    await apply('paid', 'paid', paid);
    expect(await member()).toMatchObject({ balance_available: 0, balance_pending: 412 });
    const earned = await app.eventsOf('loyalty.points_earned');
    expect(earned).toHaveLength(1);
    expect(earned[0]?.data).toMatchObject({
      points: 412,
      status: 'pending',
      rule_type: 'purchase',
    });

    const delivered = new Date(Date.now() + 2 * DAY);
    await apply('delivered', 'ful_1', paid, delivered);
    await loyaltyPointsTick(new Date(delivered.getTime() + 13 * DAY));
    expect((await member()).balance_pending).toBe(412);
    await loyaltyPointsTick(new Date(delivered.getTime() + 14 * DAY + 60_000));
    expect(await member()).toMatchObject({ balance_available: 412, balance_pending: 0 });
  });

  it('reverses half and half of 1 068 points without drift (AC-F20-04)', async () => {
    const paid = order([{ net: '1068.00', quantity: 2 }]);
    await apply('paid', 'paid', paid);
    expect((await member()).balance_pending).toBe(1068);
    const half = { ...paid, lines: [{ ...paid.lines[0], quantity_refunded: 1 }] } as Order;
    await apply('refunded', 'rfd_1', half);
    await apply('refunded', 'rfd_1', half);
    expect((await member()).balance_pending).toBe(534);
    const all = { ...paid, lines: [{ ...paid.lines[0], quantity_refunded: 2 }] } as Order;
    await apply('refunded', 'rfd_2', all);
    expect((await member()).balance_pending).toBe(0);
    const reversed = await app.eventsOf('loyalty.points_reversed');
    expect(reversed.map((event) => (event.data as { points: number }).points)).toEqual([534, 534]);
  });

  it('reverses everything on cancellation, from other points when the lot was spent', async () => {
    const paid = order([{ net: '100.00' }]);
    await apply('paid', 'paid', paid);
    await apply('cancelled', 'cancelled', paid);
    expect(await member()).toMatchObject({
      balance_available: 412,
      balance_pending: 0,
      points_debt: 0,
    });
    const reversed = await app.eventsOf('loyalty.points_reversed');
    expect(
      reversed
        .filter((event) => (event.data as { reason: string }).reason === 'order_cancelled')
        .map((event) => (event.data as { points: number }).points),
    ).toEqual([100]);
  });

  it('reverses a price refund without units, an edit and cancelled units, never twice (§8.4, E9)', async () => {
    const paid = order([{ net: '400.00', quantity: 4 }, { net: '100.00' }]);
    await apply('paid', 'paid', paid);
    const start = (await member()).balance_pending;
    expect(start).toBe(500);
    const [boots, socks] = paid.lines as [Order['lines'][number], Order['lines'][number]];
    const refund = (extra: Json) =>
      ({
        status: 'succeeded',
        is_settlement: false,
        reason_code: 'goodwill',
        adjustment_amount: '0.00',
        shipping_amount: '0.00',
        lines: [],
        ...extra,
      }) as unknown as Order['refunds'][number];
    // 25.00 of the socks' 100.00 given back, the goods stay.
    const price = refund({
      lines: [{ order_line_id: socks.id, quantity: 0, amount: '25.00', is_cancellation: false }],
    });
    await apply('refunded', 'rfd_price', { ...paid, refunds: [price] });
    expect((await member()).balance_pending).toBe(475);
    // One of four boots cancelled: the line total falls; the settlement refund is not counted again.
    const settlement = refund({ is_settlement: true, adjustment_amount: '100.00' });
    const fewer = {
      ...paid,
      refunds: [price, settlement],
      lines: [
        { ...boots, quantity_cancelled: 1, total_price: { net: '300.00', gross: '300.00' } },
        socks,
      ],
    };
    await apply('edited', 'evt_1', fewer);
    await apply('edited', 'evt_1', fewer);
    await apply('refunded', 'rfd_settlement', fewer);
    expect((await member()).balance_pending).toBe(375);
    // Two of the three left are returned.
    const returned = {
      ...fewer,
      lines: [{ ...fewer.lines[0], quantity_refunded: 2 }, socks],
    } as Order;
    await apply('refunded', 'rfd_units', returned);
    expect((await member()).balance_pending).toBe(175);
    // An edit to a larger order gives nothing more.
    await apply('edited', 'evt_2', {
      ...returned,
      lines: [
        { ...returned.lines[0], quantity: 9, total_price: { net: '800.00', gross: '800.00' } },
        socks,
      ],
    } as Order);
    expect((await member()).balance_pending).toBe(175);
    const reasons = (await app.eventsOf('loyalty.points_reversed')).map(
      (event) => (event.data as { reason: string }).reason,
    );
    expect(reasons).toContain('order_edited');
  });

  it('takes a refund of the order as a whole off by its share of the total', async () => {
    const before = (await member()).balance_pending;
    const paid = order([{ net: '1000.00' }]);
    await apply('paid', 'paid', paid);
    await apply('refunded', 'rfd_whole', {
      ...paid,
      refunds: [
        {
          status: 'succeeded',
          is_settlement: false,
          reason_code: 'goodwill',
          adjustment_amount: '100.00',
          shipping_amount: '0.00',
          lines: [],
        },
      ],
    } as unknown as Order);
    expect((await member()).balance_pending - before).toBe(900);
  });

  it('counts a bundle once: its components, not the parent line that repeats their sum', async () => {
    const before = await member();
    const bundle = order([
      { net: '100.00', kind: 'bundle' },
      { net: '60.00', bundle: 0 },
      { net: '40.00', bundle: 0 },
      { net: '10.00' },
    ]);
    await apply('paid', 'paid', bundle);
    expect((await member()).balance_pending - before.balance_pending).toBe(110);
    await apply('cancelled', 'cancelled', bundle);
    expect((await member()).balance_pending).toBe(before.balance_pending);
  });
});
