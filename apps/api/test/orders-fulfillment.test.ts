import { decodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
 * F18.6 fulfillment core: approval flow with F10 deduction (AC-F18-12), payment and hold
 * conditions (AC-F18-13, AC-F18-14), click & collect pickup code (AC-F18-16), the order status and
 * `order.fulfilled` (AC-F18-18), capture on fulfillment (BR-F18-48), fulfillment cancel with restock
 * and re-allocation (BR-F18-47, BR-F10-41) and ORDER_HAS_FULFILLMENTS on order cancel (AC-F18-10).
 */

const payments = new MemoryPayments();
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments,
  refunds: new ObservedRefunds(),
  discounts: new ObservedReleases(),
};

let app: CatalogApp;
let admin: string;
let world: ReturnType<typeof orderWorld>;

type FulfillmentBody = {
  id: string;
  number: string;
  status: string;
  warehouse: { id: string } | null;
  pickup_code?: string;
  pickup_code_hint: string | null;
};
type FulfillBody = {
  fulfillments: FulfillmentBody[];
  order: {
    status: string;
    shipment_status: string;
    lines: { quantity_fulfilled: number; quantity_in_pending_fulfillments: number }[];
    fulfillments: FulfillmentBody[];
  };
};

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const sqlIn = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) =>
  app.inEnvironment(async () => (await db.execute<T>(query)).rows);
const movements = (orderUuid: string, reason: string) =>
  sqlIn<{ on_hand_delta: number }>(
    sql`select on_hand_delta from stock_movement where order_id = ${orderUuid}::uuid and reason = ${reason}`,
  );

/** A paid order of 2 units (40.00 each) allocated in a fresh warehouse with 10 on hand. */
async function paidOrder(settings: Json = {}, paid = true) {
  const wh = await world.warehouse();
  const channel = await world.channel([wh], settings);
  const variant = await world.variant();
  await world.setStock(variant, wh.id, 10);
  const order = await world.order(channel, [
    { variantId: decodePublicId('var', variant) as string, quantity: 2, unitGross: '40.0000' },
  ]);
  if (paid) payments.charge(order.uuid, '80.00');
  return { wh, channel, variant, order };
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'orders-fulfillment', orders: deps });
  admin = await app.seedKey(ORDER_TEST_PERMISSIONS);
  world = orderWorld(app, () => admin, deps);
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('order.fulfill (F18.6)', () => {
  it('AC-F18-18: fulfilling every unit deducts stock, fulfils the order and emits order.fulfilled', async () => {
    const { wh, variant, order } = await paidOrder();
    const body = ok<FulfillBody>(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 2 }],
      }),
    );
    expect(body.fulfillments).toHaveLength(1);
    expect(body.fulfillments[0]).toMatchObject({
      number: `${order.number}-1`,
      status: 'fulfilled',
      warehouse: { id: wh.id },
    });
    expect(body.order.status).toBe('fulfilled');
    expect(body.order.lines[0]).toMatchObject({
      quantity_fulfilled: 2,
      quantity_in_pending_fulfillments: 0,
    });
    expect(body.order.fulfillments).toHaveLength(1);
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ on_hand: 8, allocated: 0 });
    const fulfilled = await app.eventsOf('order.fulfilled');
    expect(fulfilled.filter((event) => event.subject_id === order.uuid)).toHaveLength(1);
    const created = await app.eventsOf('order.fulfillment.created');
    expect(created.filter((event) => event.subject_id === order.uuid)).toHaveLength(1);
  });

  it('splits a partial fulfillment and rejects more than is unfulfilled', async () => {
    const { order } = await paidOrder();
    const first = ok<FulfillBody>(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
      }),
    );
    expect(first.order.status).toBe('partially_fulfilled');
    const error = errorOf(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 2 }],
      }),
    );
    expect(error).toMatchObject({
      code: 'QUANTITY_EXCEEDS_UNFULFILLED',
      details: { available: 1 },
    });
    const second = ok<FulfillBody>(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
      }),
    );
    expect(second.fulfillments[0]?.number).toBe(`${order.number}-2`);
    expect(second.order.status).toBe('fulfilled');
  });

  it('AC-F18-12: with approval required nothing is deducted until the fulfillment is approved', async () => {
    const { wh, variant, order } = await paidOrder({ fulfillment_requires_approval: true });
    const body = ok<FulfillBody>(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 2 }],
      }),
    );
    const fulfillment = body.fulfillments[0] as FulfillmentBody;
    expect(fulfillment.status).toBe('waiting_for_approval');
    expect(body.order.lines[0]?.quantity_in_pending_fulfillments).toBe(2);
    expect(body.order.status).toBe('unfulfilled');
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ on_hand: 10, allocated: 2 });
    expect(await movements(order.uuid, 'fulfillment')).toHaveLength(0);

    const approved = ok<FulfillmentBody>(await post(`/fulfillment/${fulfillment.id}/approve`));
    expect(approved.status).toBe('fulfilled');
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ on_hand: 8, allocated: 0 });
    expect(await movements(order.uuid, 'fulfillment')).toHaveLength(1);
    expect(errorOf(await post(`/fulfillment/${fulfillment.id}/approve`))?.code).toBe(
      'STATE_TRANSITION',
    );
  });

  it('AC-F18-13: an unpaid order is not fulfilled unless the channel allows it', async () => {
    const { order } = await paidOrder({}, false);
    const body = { lines: [{ order_line_id: order.lines[0], quantity: 1 }] };
    expect(errorOf(await post(`/order/${order.id}/fulfill`, body))?.code).toBe('ORDER_NOT_PAID');
    const allowed = await paidOrder({ allow_unpaid_fulfillment: true }, false);
    ok(
      await post(`/order/${allowed.order.id}/fulfill`, {
        lines: [{ order_line_id: allowed.order.lines[0], quantity: 1 }],
      }),
    );
  });

  it('AC-F18-14: an order on hold is not fulfilled', async () => {
    const { order } = await paidOrder();
    await sqlIn(
      sql`update sales_order set is_on_hold = true, hold_reason = 'risk_review' where id = ${order.uuid}::uuid`,
    );
    const body = { lines: [{ order_line_id: order.lines[0], quantity: 1 }] };
    expect(errorOf(await post(`/order/${order.id}/fulfill`, body))?.code).toBe('ORDER_ON_HOLD');
    await sqlIn(
      sql`update sales_order set is_on_hold = false, hold_reason = null where id = ${order.uuid}::uuid`,
    );
    ok(await post(`/order/${order.id}/fulfill`, body));
  });

  it('BR-F18-48: capture on fulfillment captures the fulfilled value with shipping once', async () => {
    const { order } = await paidOrder({ capture_on_fulfillment: true }, false);
    payments.authorize(order.uuid, '80.00');
    ok(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
      }),
    );
    expect(payments.facts.get(order.uuid)).toMatchObject({ charged: 400000n, authorized: 400000n });
  });
});

describe('fulfillment lifecycle (F18.6)', () => {
  it('AC-F18-16: click & collect gets a 6-digit pickup code checked on delivery', async () => {
    const { order } = await paidOrder();
    await sqlIn(
      sql`update sales_order set delivery_type = 'collection_point' where id = ${order.uuid}::uuid`,
    );
    const fulfillment = ok<FulfillBody>(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 2 }],
      }),
    ).fulfillments[0] as FulfillmentBody;
    const ready = ok<FulfillmentBody>(
      await post(`/fulfillment/${fulfillment.id}/mark-ready-for-pickup`),
    );
    expect(ready.status).toBe('ready_for_pickup');
    expect(ready.pickup_code).toMatch(/^\d{6}$/);
    const events = await app.eventsOf('order.fulfillment.ready_for_pickup');
    expect(events.filter((event) => event.subject_id === order.uuid)).toHaveLength(1);
    const wrong = ready.pickup_code === '000000' ? '111111' : '000000';
    expect(
      errorOf(await post(`/fulfillment/${fulfillment.id}/mark-delivered`, { pickup_code: wrong }))
        ?.code,
    ).toBe('INVALID_PICKUP_CODE');
    const delivered = ok<FulfillmentBody>(
      await post(`/fulfillment/${fulfillment.id}/mark-delivered`, {
        pickup_code: ready.pickup_code,
        picked_up_by_name: 'Ana Kovač',
      }),
    );
    expect(delivered.status).toBe('delivered');
    const orderBody = ok<{ shipment_status: string }>(
      await app.call(admin, 'GET', `/order/${order.id}`),
    );
    expect(orderBody.shipment_status).toBe('delivered');
  });

  it('ships with tracking; a shipped fulfillment is only cancelled with force', async () => {
    const { order } = await paidOrder();
    const fulfillment = ok<FulfillBody>(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 2 }],
      }),
    ).fulfillments[0] as FulfillmentBody;
    ok(
      await post(`/fulfillment/${fulfillment.id}/set-tracking`, {
        tracking_number: 'RR123456789BA',
        carrier: 'posta',
      }),
    );
    const shipped = ok<FulfillmentBody>(await post(`/fulfillment/${fulfillment.id}/mark-shipped`));
    expect(shipped.status).toBe('shipped');
    expect(errorOf(await post(`/fulfillment/${fulfillment.id}/cancel`))?.code).toBe(
      'STATE_TRANSITION',
    );
    ok(await post(`/fulfillment/${fulfillment.id}/cancel`, { force: true }));
  });

  it('BR-F18-47: cancelling restocks, allocates again and reopens the order', async () => {
    const { wh, variant, order } = await paidOrder();
    const fulfillment = ok<FulfillBody>(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 2 }],
      }),
    ).fulfillments[0] as FulfillmentBody;
    // Order cancel needs the fulfilled fulfillment cancelled first (BR-F18-35).
    expect(
      errorOf(await post(`/order/${order.id}/cancel`, { reason: 'customer_request' }))?.code,
    ).toBe('ORDER_HAS_FULFILLMENTS');

    const cancelled = ok<FulfillmentBody>(
      await post(`/fulfillment/${fulfillment.id}/cancel`, { reason: 'Wrong size packed' }),
    );
    expect(cancelled.status).toBe('cancelled');
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ on_hand: 10, allocated: 2 });
    const orderBody = ok<{ status: string; lines: { quantity_fulfilled: number }[] }>(
      await app.call(admin, 'GET', `/order/${order.id}`),
    );
    expect(orderBody.status).toBe('unfulfilled');
    expect(orderBody.lines[0]?.quantity_fulfilled).toBe(0);
    ok(await post(`/order/${order.id}/cancel`, { reason: 'customer_request', refund: 'none' }));
  });

  it('order cancel cancels fulfillments still waiting for approval', async () => {
    const { order } = await paidOrder({ fulfillment_requires_approval: true });
    const fulfillment = ok<FulfillBody>(
      await post(`/order/${order.id}/fulfill`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
      }),
    ).fulfillments[0] as FulfillmentBody;
    const body = ok<{ status: string; fulfillments: FulfillmentBody[] }>(
      await post(`/order/${order.id}/cancel`, { reason: 'customer_request', refund: 'none' }),
    );
    expect(body.status).toBe('cancelled');
    expect(body.fulfillments.find((row) => row.id === fulfillment.id)?.status).toBe('cancelled');
  });
});
