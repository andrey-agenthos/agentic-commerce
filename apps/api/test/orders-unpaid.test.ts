import { decodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recomputePayment } from '../src/orders/payment-status.js';
import { resolveOrderDependencies } from '../src/orders/ports.js';
import { remindersDue, unpaidOrders } from '../src/orders/unpaid.js';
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
 * F18.14 unpaid order lifecycle (§8.14): due dates (BR-F18-72), reminders and expiry (AC-F18-33),
 * the overdue alert of partially paid orders, a late payment (BR-F18-74) and `order.reactivate`,
 * draft expiry and the cleanup of expired orders (BR-F18-08).
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const clock = new Date('2026-12-01T09:00:00.000Z');
const payments = new MemoryPayments();
const discounts = new ObservedReleases();
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => clock,
  payments,
  refunds: new ObservedRefunds(),
  discounts,
};
const unpaid = unpaidOrders(resolveOrderDependencies(deps));

let app: CatalogApp;
let admin: string;
let world: ReturnType<typeof orderWorld>;

type OrderBody = {
  status: string;
  version: number;
  payment: {
    charge_status: string;
    payment_due_at: string | null;
    payment_reminders_sent: number;
    payment_overdue_at: string | null;
  };
  available_actions: string[];
};

const get = (url: string) => app.call(admin, 'GET', url);
const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const run = (at: Date) =>
  app.inEnvironment(() =>
    unpaid.runEnvironment(
      { organizationId: app.orgId, storeId: app.env.storeId, environmentId: app.env.id },
      at,
    ),
  );
const eventsFor = async (type: string, orderUuid: string) =>
  (await app.eventsOf(type)).filter((event) => event.subject_id === orderUuid);

const expiring = { unpaid_order_expiry_minutes: 7 * 24 * 60 };

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'orders-unpaid', orders: deps });
  admin = await app.seedKey(ORDER_TEST_PERMISSIONS);
  world = orderWorld(app, () => admin, deps);
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('reminder schedule (pure)', () => {
  it('counts the offsets that passed; the largest offset comes first', () => {
    const due = new Date('2026-12-08T09:00:00.000Z');
    const offsets = [1440, 4320];
    expect(remindersDue(due, offsets, new Date(due.getTime() - 5 * DAY))).toBe(0);
    expect(remindersDue(due, offsets, new Date(due.getTime() - 3 * DAY))).toBe(1);
    expect(remindersDue(due, offsets, new Date(due.getTime() - DAY))).toBe(2);
  });
});

describe('BR-F18-72 due dates', () => {
  it('an order placed unpaid gets payment_due_at; paid, deferred or unconfigured ones do not', async () => {
    const channel = await world.channel([], expiring);
    const line = [{ quantity: 1, unitGross: '10.0000' }];
    const due = await world.order(channel, line, false, { awaitingPayment: true });
    const deferred = await world.order(channel, line, false, {
      awaitingPayment: true,
      deferredPayment: true,
    });
    const paid = await world.order(channel, line, false);
    const other = await world.channel([]);
    const never = await world.order(other, line, false, { awaitingPayment: true });
    const dueAt = (id: string) =>
      get(`/order/${id}`).then((result) => ok<OrderBody>(result).payment.payment_due_at);
    expect(await dueAt(due.id)).toBe(new Date(clock.getTime() + 7 * DAY).toISOString());
    expect(await dueAt(deferred.id)).toBeNull();
    expect(await dueAt(paid.id)).toBeNull();
    expect(await dueAt(never.id)).toBeNull();
  });
});

describe('§8.14 reminders and expiry', () => {
  it('AC-F18-33: reminders at day 4 and day 6, expiry at day 7 with stock released', async () => {
    const wh = await world.warehouse();
    const channel = await world.channel([wh], {
      ...expiring,
      unpaid_reminder_offsets_minutes: [1440, 4320],
    });
    const variant = await world.variant();
    await world.setStock(variant, wh.id, 5);
    const placedAt = clock;
    const order = await world.order(
      channel,
      [{ variantId: decodePublicId('var', variant) as string, quantity: 2, unitGross: '40.0000' }],
      true,
      { awaitingPayment: true },
    );
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ allocated: 2 });
    const at = (days: number) => new Date(placedAt.getTime() + days * DAY + MINUTE);

    await run(at(1));
    expect(await eventsFor('order.payment_reminder_due', order.uuid)).toHaveLength(0);

    await run(at(4));
    await run(at(4));
    const first = await eventsFor('order.payment_reminder_due', order.uuid);
    expect(first).toHaveLength(1);
    expect(first[0]?.data).toMatchObject({
      reminder_index: 1,
      amount_due: '80.00',
      payment_url: null,
      customer_email: 'ana@example.com',
    });

    await run(at(6));
    expect(await eventsFor('order.payment_reminder_due', order.uuid)).toHaveLength(2);
    expect(ok<OrderBody>(await get(`/order/${order.id}`)).payment.payment_reminders_sent).toBe(2);

    await run(at(7));
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.status).toBe('expired');
    expect(body.available_actions).toContain('reactivate');
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ allocated: 0, on_hand: 5 });
    expect(discounts.released).toContain(order.uuid);
    expect(payments.calls).toContainEqual({ kind: 'cancel_offline', orderId: order.uuid });
    expect(await eventsFor('order.expired', order.uuid)).toHaveLength(1);
    // A closed order with nothing to pay is not "paid" (§8.3).
    expect(await eventsFor('order.paid', order.uuid)).toHaveLength(0);
    const timeline = ok<{ items: { type: string }[] }>(await get(`/order/${order.id}/timeline`));
    expect(timeline.items.map((item) => item.type)).toEqual(
      expect.arrayContaining(['payment_reminder_sent', 'expired', 'status_changed']),
    );
  });

  it('a partially paid order does not expire; staff are alerted once (order.payment_overdue)', async () => {
    const channel = await world.channel([], expiring);
    const placedAt = clock;
    const order = await world.order(channel, [{ quantity: 1, unitGross: '50.0000' }], false, {
      awaitingPayment: true,
    });
    payments.charge(order.uuid, '20.00');
    await app.inEnvironment(() =>
      recomputePayment(
        deps,
        { requestId: 'r', principal: { actor: { type: 'system', id: null } } },
        order.uuid,
      ),
    );
    const late = new Date(placedAt.getTime() + 8 * DAY);
    await run(late);
    await run(late);
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.status).not.toBe('expired');
    expect(body.payment.charge_status).toBe('partial');
    expect(body.payment.payment_overdue_at).toBe(late.toISOString());
    expect(await eventsFor('order.payment_overdue', order.uuid)).toHaveLength(1);
  });
});

describe('BR-F18-74 late payment and order.reactivate', () => {
  const system = { requestId: 'r', principal: { actor: { type: 'system', id: null } } };

  it('a payment after expiry alerts staff; reactivation allocates stock again', async () => {
    const wh = await world.warehouse();
    const channel = await world.channel([wh], expiring);
    const variant = await world.variant();
    await world.setStock(variant, wh.id, 3);
    const placedAt = clock;
    const order = await world.order(
      channel,
      [{ variantId: decodePublicId('var', variant) as string, quantity: 1, unitGross: '30.0000' }],
      true,
      { awaitingPayment: true },
    );
    await run(new Date(placedAt.getTime() + 8 * DAY));
    expect(ok<OrderBody>(await get(`/order/${order.id}`)).status).toBe('expired');

    // Reactivating an unpaid order is refused.
    expect(errorOf(await post(`/order/${order.id}/reactivate`))?.code).toBe('ORDER_NOT_PAID');

    payments.charge(order.uuid, '30.00');
    await app.inEnvironment(() => recomputePayment(deps, system, order.uuid));
    expect(await eventsFor('order.paid_after_expiry', order.uuid)).toHaveLength(1);
    const expired = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(expired).toMatchObject({ status: 'expired', payment: { charge_status: 'overcharged' } });

    const body = ok<OrderBody>(await post(`/order/${order.id}/reactivate`));
    expect(body.status).toBe('unfulfilled');
    expect(body.payment).toMatchObject({ charge_status: 'full', payment_due_at: null });
    expect(await world.stockOf(variant, wh.id)).toMatchObject({ allocated: 1 });
    expect(await eventsFor('order.reactivated', order.uuid)).toHaveLength(1);
    expect(errorOf(await post(`/order/${order.id}/reactivate`))?.code).toBe('STATE_TRANSITION');
  });

  it('INSUFFICIENT_STOCK when the stock is gone (nothing changes)', async () => {
    const wh = await world.warehouse();
    const channel = await world.channel([wh], expiring);
    const variant = await world.variant();
    await world.setStock(variant, wh.id, 1);
    const placedAt = clock;
    const order = await world.order(
      channel,
      [{ variantId: decodePublicId('var', variant) as string, quantity: 1, unitGross: '15.0000' }],
      true,
      { awaitingPayment: true },
    );
    await run(new Date(placedAt.getTime() + 8 * DAY));
    await world.setStock(variant, wh.id, 0);
    payments.charge(order.uuid, '15.00');
    await app.inEnvironment(() => recomputePayment(deps, system, order.uuid));
    expect(errorOf(await post(`/order/${order.id}/reactivate`))?.code).toBe('INSUFFICIENT_STOCK');
    expect(ok<OrderBody>(await get(`/order/${order.id}`)).status).toBe('expired');
  });
});

describe('BR-F18-08 cleanup and BR-F18-26 draft expiry', () => {
  it('deletes expired orders without payments after delete_expired_orders_after_days', async () => {
    const channel = await world.channel([], { ...expiring, delete_expired_orders_after_days: 2 });
    const placedAt = clock;
    const order = await world.order(channel, [{ quantity: 1, unitGross: '10.0000' }], false, {
      awaitingPayment: true,
    });
    const expiredAt = new Date(placedAt.getTime() + 7 * DAY + MINUTE);
    await run(expiredAt);
    await run(new Date(expiredAt.getTime() + DAY));
    expect(ok<OrderBody>(await get(`/order/${order.id}`)).status).toBe('expired');
    await run(new Date(expiredAt.getTime() + 2 * DAY + MINUTE));
    expect((await get(`/order/${order.id}`)).status).toBe(404);
    const deleted = await eventsFor('order.deleted', order.uuid);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.data).toEqual({ id: order.id, number: order.number });
  });

  it('deletes drafts past draft_expires_at', async () => {
    const channel = await world.channel([]);
    const draft = await world.order(channel, [{ quantity: 1, unitGross: '10.0000' }], false);
    const expiresAt = new Date(clock.getTime() + DAY);
    await app.inEnvironment(() =>
      db.execute(sql`update sales_order set status = 'draft', draft_number = 'D-9',
        draft_expires_at = ${expiresAt.toISOString()}::timestamptz where id = ${draft.uuid}`),
    );
    await run(new Date(expiresAt.getTime() - MINUTE));
    expect(await eventsFor('draft_order.deleted', draft.uuid)).toHaveLength(0);
    await run(new Date(expiresAt.getTime() + MINUTE));
    const events = await eventsFor('draft_order.deleted', draft.uuid);
    expect(events[0]?.data).toEqual({ id: draft.id, draft_number: 'D-9', reason: 'expired' });
    const left = await app.inEnvironment(() =>
      db.execute(sql`select 1 from sales_order where id = ${draft.uuid}`),
    );
    expect(left.rows).toHaveLength(0);
  });
});
