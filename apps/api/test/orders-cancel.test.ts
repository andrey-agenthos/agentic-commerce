import { decodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shareOf } from '../src/orders/cancel.js';
import { computeStatus } from '../src/orders/status.js';
import { parseAmount } from '../src/payments/money.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';
import {
  MemoryPayments,
  ObservedRefunds,
  ObservedReleases,
  ORDER_TEST_PERMISSIONS,
  numbering,
  ok,
  orderWorld,
} from './support/order-fixtures.js';

/**
 * F18.5 status engine and cancellation: §8.4 recompute_status, `order.confirm` (AC-F18-02),
 * partial cancellation with exact shares and a cancellation refund (AC-F18-09), full cancellation
 * releasing stock, redemptions, authorizations and offline payments (AC-F18-11), and
 * ORDER_HAS_FULFILLMENTS (AC-F18-10, with F18.6).
 */

const payments = new MemoryPayments();
const refunds = new ObservedRefunds();
const discounts = new ObservedReleases();
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments,
  refunds,
  discounts,
};

let app: CatalogApp;
let admin: string;
let world: ReturnType<typeof orderWorld>;

type OrderBody = {
  status: string;
  version: number;
  cancel_reason: string | null;
  items_quantity: number;
  lines: {
    id: string;
    quantity_cancelled: number;
    total_price: { gross: string; net: string };
    tax: { amount: string };
  }[];
  totals: { total: { gross: string; net: string }; tax: string };
  payment: Record<string, string | null>;
  available_actions: string[];
};

const get = (url: string, token = admin) => app.call(token, 'GET', url);
const post = (url: string, body: Json = {}, token = admin) => app.call(token, 'POST', url, body);
const timeline = async (orderId: string) =>
  ok<{ items: { type: string; data: Json }[] }>(await get(`/order/${orderId}/timeline`)).items;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'orders-cancel', orders: deps });
  admin = await app.seedKey(ORDER_TEST_PERMISSIONS);
  world = orderWorld(app, () => admin, deps);
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('§8.4 status engine (pure)', () => {
  const line = (fields: Partial<Record<string, unknown>>) =>
    ({
      id: String(Math.random()),
      bundle_parent_line_id: null,
      quantity: 3,
      quantity_cancelled: 0,
      quantity_fulfilled: 0,
      quantity_returned: 0,
      is_shipping_required: true,
      ...fields,
    }) as never;
  const confirmed = { status: 'unfulfilled', confirmed_at: new Date(), requires_shipping: true };
  const none = { shipped: 0, delivered: 0 };

  it('derives the status from the quantities', () => {
    expect(computeStatus(confirmed as never, [line({})], none).status).toBe('unfulfilled');
    expect(computeStatus(confirmed as never, [line({ quantity_fulfilled: 1 })], none).status).toBe(
      'partially_fulfilled',
    );
    expect(
      computeStatus(
        confirmed as never,
        [line({ quantity_fulfilled: 2, quantity_cancelled: 1 })],
        none,
      ).status,
    ).toBe('fulfilled');
    expect(
      computeStatus(
        confirmed as never,
        [line({ quantity_fulfilled: 3, quantity_returned: 1 })],
        none,
      ).status,
    ).toBe('partially_returned');
    expect(
      computeStatus(
        confirmed as never,
        [line({ quantity_fulfilled: 3, quantity_returned: 3 })],
        none,
      ).status,
    ).toBe('returned');
    expect(computeStatus(confirmed as never, [line({ quantity_cancelled: 3 })], none).status).toBe(
      'cancelled',
    );
    expect(
      computeStatus({ ...confirmed, confirmed_at: null } as never, [line({})], none).status,
    ).toBe('unconfirmed');
  });

  it('derives the shipment status from shipped and delivered units', () => {
    const lines = [line({ quantity_fulfilled: 3 })];
    expect(computeStatus(confirmed as never, lines, { shipped: 1, delivered: 0 })).toMatchObject({
      shipmentStatus: 'partially_shipped',
    });
    expect(computeStatus(confirmed as never, lines, { shipped: 3, delivered: 0 })).toMatchObject({
      shipmentStatus: 'shipped',
    });
    expect(computeStatus(confirmed as never, lines, { shipped: 3, delivered: 3 })).toMatchObject({
      shipmentStatus: 'delivered',
    });
    expect(
      computeStatus({ ...confirmed, requires_shipping: false } as never, lines, none),
    ).toMatchObject({ shipmentStatus: 'not_applicable' });
  });

  it('removes exact shares: three single units of 100.00 are 33.33, 33.34, 33.33', () => {
    const total = parseAmount('100');
    const first = shareOf(total, 1, 3, 2);
    const second = shareOf(total - first, 1, 2, 2);
    const third = shareOf(total - first - second, 1, 1, 2);
    expect([first, second, third]).toEqual([
      parseAmount('33.33'),
      parseAmount('33.34'),
      parseAmount('33.33'),
    ]);
  });
});

describe('order.confirm (AC-F18-02)', () => {
  it('confirms an unconfirmed order; refuses twice and on hold', async () => {
    const channel = await world.channel([], { auto_confirm_orders: false });
    const order = await world.order(channel, [{ quantity: 1, unitGross: '20.0000' }], false);
    expect(ok<OrderBody>(await get(`/order/${order.id}`)).status).toBe('unconfirmed');
    expect(
      (await app.eventsOf('order.confirmed')).filter((e) => e.subject_id === order.uuid),
    ).toHaveLength(0);
    const body = ok<OrderBody>(await post(`/order/${order.id}/confirm`));
    expect(body.status).toBe('unfulfilled');
    expect(
      (await app.eventsOf('order.confirmed')).filter((e) => e.subject_id === order.uuid),
    ).toHaveLength(1);
    expect((await timeline(order.id)).find((e) => e.type === 'confirmed')?.data).toMatchObject({
      mode: 'manual',
    });
    expect(errorOf(await post(`/order/${order.id}/confirm`))?.code).toBe('STATE_TRANSITION');

    const held = await world.order(channel, [{ quantity: 1, unitGross: '20.0000' }], false);
    await app.inEnvironment(() =>
      db.execute(
        sql`update sales_order set is_on_hold = true, hold_reason = 'manual' where id = ${held.uuid}`,
      ),
    );
    expect(errorOf(await post(`/order/${held.id}/confirm`))?.code).toBe('ORDER_ON_HOLD');
  });
});

describe('order.cancel_lines (§8.8 partial)', () => {
  it('AC-F18-09: cancels one of two units, removes 50.00 and refunds it', async () => {
    const channel = await world.channel([]);
    const order = await world.order(
      channel,
      [{ quantity: 2, unitGross: '50.0000', unitNet: '40.6504' }],
      false,
    );
    payments.charge(order.uuid, '100.00');

    const body = ok<OrderBody>(
      await post(`/order/${order.id}/cancel-lines`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
      }),
    );
    const line = body.lines[0] as OrderBody['lines'][number];
    expect(line.quantity_cancelled).toBe(1);
    expect(line.total_price.gross).toBe('50.00');
    expect(body.totals.total.gross).toBe('50.00');
    expect(body.items_quantity).toBe(1);
    expect(body.status).toBe('unfulfilled');
    const refund = refunds.granted.find((entry) => entry.orderId === order.uuid);
    expect(refund).toMatchObject({ amount: parseAmount('50'), execute: true, settlement: true });
    expect(refund?.lines).toEqual([
      {
        orderLineId: expect.any(String) as string,
        quantity: 1,
        amount: parseAmount('50'),
        tax: parseAmount('9.35'),
      },
    ]);
    const cancelled = (await app.eventsOf('order.lines_cancelled')).filter(
      (event) => event.subject_id === order.uuid,
    );
    expect(cancelled).toHaveLength(1);
    expect((cancelled[0]?.data as Json)['lines']).toEqual([
      { order_line_id: order.lines[0], quantity: 1, amount: '50.00' },
    ]);
    expect((await timeline(order.id)).map((event) => event.type)).toContain('cancelled');

    expect(
      errorOf(
        await post(`/order/${order.id}/cancel-lines`, {
          lines: [{ order_line_id: order.lines[0], quantity: 2 }],
        }),
      )?.code,
    ).toBe('QUANTITY_EXCEEDS_UNFULFILLED');
  });

  it('splits a line exactly and keeps the tax consistent', async () => {
    const channel = await world.channel([]);
    const order = await world.order(
      channel,
      [{ quantity: 3, unitGross: '33.3333', unitNet: '27.1003' }],
      false,
    );
    const body = ok<OrderBody>(
      await post(`/order/${order.id}/cancel-lines`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
        refund: 'none',
      }),
    );
    const line = body.lines[0] as OrderBody['lines'][number];
    // 99.9999 × 1/3 rounds to 33.33; 66.67 stays.
    expect(line.total_price.gross).toBe('66.66');
    expect(Number(line.total_price.gross) - Number(line.total_price.net)).toBeCloseTo(
      Number(line.tax.amount),
      2,
    );
  });

  it('cancelling every unit cancels the order (edit_removed_all)', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 1, unitGross: '10.0000' }], false);
    const body = ok<OrderBody>(
      await post(`/order/${order.id}/cancel-lines`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
        refund: 'none',
      }),
    );
    expect(body).toMatchObject({ status: 'cancelled', cancel_reason: 'edit_removed_all' });
  });

  it('a refund needs orders:refund', async () => {
    const limited = await app.seedKey(['orders:read', 'orders:cancel']);
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 2, unitGross: '10.0000' }], false);
    const result = await post(
      `/order/${order.id}/cancel-lines`,
      { lines: [{ order_line_id: order.lines[0], quantity: 1 }] },
      limited,
    );
    expect(errorOf(result)?.code).toBe('PERMISSION_DENIED');
    ok(
      await post(
        `/order/${order.id}/cancel-lines`,
        { lines: [{ order_line_id: order.lines[0], quantity: 1 }], refund: 'none' },
        limited,
      ),
    );
  });
});

describe('order.cancel (§8.8 full)', () => {
  it('AC-F18-11: releases stock, redemptions, authorizations and offline payments; refunds captured money', async () => {
    const wh = await world.warehouse();
    const channel = await world.channel([wh]);
    const variant = await world.variant();
    await world.setStock(variant, wh.id, 10);
    const order = await world.order(channel, [
      {
        variantId: decodePublicId('var', variant) as string,
        quantity: 2,
        unitGross: '40.0000',
      },
    ]);
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ allocated: 2 });
    payments.charge(order.uuid, '30.00');
    payments.authorize(order.uuid, '50.00');

    const body = ok<OrderBody>(
      await post(`/order/${order.id}/cancel`, {
        reason: 'customer_request',
        note: 'Asked by phone',
      }),
    );
    expect(body).toMatchObject({ status: 'cancelled', cancel_reason: 'customer_request' });
    expect(body.lines[0]?.quantity_cancelled).toBe(2);
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ allocated: 0, on_hand: 10 });
    expect(discounts.released).toContain(order.uuid);
    expect(payments.calls).toEqual(
      expect.arrayContaining([
        { kind: 'cancel_offline', orderId: order.uuid },
        { kind: 'void', orderId: order.uuid, amount: parseAmount('50') },
      ]),
    );
    expect(refunds.granted.find((entry) => entry.orderId === order.uuid)).toMatchObject({
      amount: parseAmount('30'),
      execute: true,
    });
    expect(
      (await app.eventsOf('order.cancelled')).filter((e) => e.subject_id === order.uuid),
    ).toHaveLength(1);
    expect(errorOf(await post(`/order/${order.id}/cancel`, { reason: 'duplicate' }))?.code).toBe(
      'STATE_TRANSITION',
    );
  });
});
