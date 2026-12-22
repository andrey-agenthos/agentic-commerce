import { decodePublicId, encodePublicId } from '@commerce/contracts';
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
 * F18.11 returns: reasons and their seeds, eligibility and the window (AC-F18-19), approval with
 * auto-approve (AC-F18-20), receiving with F10 restock and `partially_returned` (AC-F18-18,
 * AC-F18-21) and completion through a refund to the original payment.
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

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);

type ReturnBody = {
  id: string;
  number: string;
  status: string;
  return_warehouse_id: string | null;
  refund_ids: string[];
  items_value_amount: string;
  lines: {
    id: string;
    quantity_approved: number;
    quantity_received: number;
    quantity_restocked: number;
  }[];
};

/** A paid order of 3 units (30.00 each), fulfilled and delivered from a fresh warehouse. */
async function deliveredOrder(settings: Json = {}) {
  const wh = await world.warehouse();
  const channel = await world.channel([wh], settings);
  const variant = await world.variant();
  await world.setStock(variant, wh.id, 10);
  const order = await world.order(channel, [
    { variantId: decodePublicId('var', variant) as string, quantity: 3, unitGross: '30.0000' },
  ]);
  const made = ok<{ id: string }>(
    await post('/payment-transaction/create-manual', {
      order_id: encodePublicId('ord', order.uuid),
      method_type: 'cash_on_delivery',
      amount: '90.00',
      reason: 'Test payment',
    }),
  );
  payments.pay(order.uuid, '90.00', 'Visa •4242', decodePublicId('txn', made.id));
  const fulfilled = ok<{ fulfillments: { id: string }[] }>(
    await post(`/order/${order.id}/fulfill`, {
      lines: [{ order_line_id: order.lines[0], quantity: 3 }],
    }),
  );
  const fulfillment = fulfilled.fulfillments[0] as { id: string };
  ok(await post(`/fulfillment/${fulfillment.id}/mark-delivered`, {}));
  return { wh, variant, order };
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'orders-returns', orders: deps });
  admin = await app.seedKey([
    ...ORDER_TEST_PERMISSIONS,
    'returns:read',
    'returns:write',
    'returns:approve',
    'returns:receive',
    'returns:settings',
    'payments:write',
    'payments:mark_as_paid',
    'payments:refund',
  ]);
  world = orderWorld(app, () => admin, deps);
  ok(
    await post('/payment-gateway', {
      name: 'Cash on delivery',
      kind: 'manual',
      manual_settings: {
        method_type: 'cash_on_delivery',
        instructions_markdown: 'Pay the courier on delivery.',
      },
    }),
    201,
  );
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('return reasons (F18.11)', () => {
  it('seeds the defaults, creates and deletes a reason', async () => {
    const seeded = ok<{ items: { code: string }[] }>(
      await app.call(admin, 'GET', '/return-reason'),
    );
    expect(seeded.items.map((item) => item.code)).toContain('size_too_small');
    expect(seeded.items).toHaveLength(10);
    const made = ok<{ id: string; fault: string }>(
      await post('/return-reason', { code: 'too_heavy', name: 'Too heavy', fault: 'neutral' }),
      201,
    );
    expect(made.fault).toBe('neutral');
    expect(
      errorOf(await post('/return-reason', { code: 'too_heavy', name: 'Again' })),
    ).toMatchObject({
      code: 'UNIQUE',
    });
    ok(await app.call(admin, 'DELETE', `/return-reason/${made.id}`, {}));
  });
});

describe('returns (F18.11)', () => {
  it('AC-F18-18, AC-F18-21: request, approve, receive with restock, complete with a refund', async () => {
    const { wh, variant, order } = await deliveredOrder();
    const eligible = ok<{ lines: { returnable_quantity: number }[] }>(
      await app.call(admin, 'POST', '/return/eligibility', { order_id: order.id }),
    );
    expect(eligible.lines[0]?.returnable_quantity).toBe(3);

    const requested = ok<ReturnBody>(
      await post('/return', {
        order_id: order.id,
        lines: [{ order_line_id: order.lines[0], quantity: 1, reason_code: 'size_too_small' }],
      }),
      201,
    );
    expect(requested).toMatchObject({ status: 'requested', return_warehouse_id: wh.id });
    expect(requested.number).toMatch(/^R-/);
    expect(requested.items_value_amount).toBe('30.00');

    // The requested unit is no longer returnable a second time beyond what is left.
    expect(
      errorOf(
        await post('/return', {
          order_id: order.id,
          lines: [{ order_line_id: order.lines[0], quantity: 3 }],
        }),
      ),
    ).toMatchObject({ code: 'RETURN_NOT_ALLOWED', details: { reason: 'quantity_exceeded' } });

    const approved = ok<ReturnBody>(await post(`/return/${requested.id}/approve`, {}));
    expect(approved.status).toBe('approved');
    expect(approved.lines[0]?.quantity_approved).toBe(1);

    const before = await world.stockOf(variant, wh.id);
    const received = ok<ReturnBody>(
      await post(`/return/${requested.id}/receive`, {
        items: [
          {
            return_line_id: approved.lines[0]?.id,
            quantity_received: 1,
            condition: 'like_new',
          },
        ],
      }),
    );
    expect(received.status).toBe('received');
    expect(received.lines[0]).toMatchObject({ quantity_received: 1, quantity_restocked: 1 });
    expect((await world.stockOf(variant, wh.id)).on_hand).toBe(before.on_hand + 1);
    const view = ok<{ status: string }>(await app.call(admin, 'GET', `/order/${order.id}`));
    expect(view.status).toBe('partially_returned');
    expect(
      (await app.eventsOf('order.return.received')).some(
        (event) => event.subject_id === decodePublicId('ret', requested.id),
      ),
    ).toBe(true);

    const completed = ok<ReturnBody>(await post(`/return/${requested.id}/complete`, {}));
    expect(completed.status).toBe('completed');
    expect(completed.refund_ids).toHaveLength(1);
    const refunds = await app.inEnvironment(
      async () =>
        (
          await db.execute<{ amount: string; reason_code: string; return_id: string }>(sql`
            select amount::text, reason_code, return_id from order_refund where order_id = ${order.uuid}::uuid`)
        ).rows,
    );
    expect(refunds).toEqual([
      { amount: '30.0000', reason_code: 'return', return_id: decodePublicId('ret', completed.id) },
    ]);
  });

  it('AC-F18-19, AC-F18-20, BR-F18-52: window, auto-approve and reason details', async () => {
    const expired = await deliveredOrder({ return_window_days: 0 });
    expect(
      errorOf(
        await post('/return', {
          order_id: expired.order.id,
          lines: [{ order_line_id: expired.order.lines[0], quantity: 1 }],
        }),
      ),
    ).toMatchObject({ code: 'RETURN_NOT_ALLOWED', details: { reason: 'window_expired' } });

    const auto = await deliveredOrder({ return_requires_approval: false });
    expect(
      errorOf(
        await post('/return', {
          order_id: auto.order.id,
          lines: [{ order_line_id: auto.order.lines[0], quantity: 1, reason_code: 'other' }],
        }),
      ),
    ).toMatchObject({ code: 'RETURN_REASON_DETAILS_REQUIRED' });
    const approved = ok<ReturnBody>(
      await post('/return', {
        order_id: auto.order.id,
        lines: [
          {
            order_line_id: auto.order.lines[0],
            quantity: 2,
            reason_code: 'other',
            comment: 'Not needed',
          },
        ],
      }),
      201,
    );
    expect(approved.status).toBe('approved');
    const cancelled = ok<ReturnBody>(
      await post(`/return/${approved.id}/cancel`, { reason: 'Customer kept it' }),
    );
    expect(cancelled.status).toBe('cancelled');
    expect(errorOf(await post(`/return/${approved.id}/approve`, {}))).toMatchObject({
      code: 'STATE_TRANSITION',
    });

    // §12.5: the dashboard list filters through the generic `filter`.
    const query = (filter: Json) =>
      app.call(admin, 'GET', `/return?filter=${encodeURIComponent(JSON.stringify(filter))}`);
    const byStatus = ok<{ items: ReturnBody[] }>(
      await query({
        and: [{ status: { in: ['cancelled'] } }, { number: { eq: approved.number } }],
      }),
    );
    expect(byStatus.items.map((item) => item.id)).toEqual([approved.id]);
    const none = ok<{ items: ReturnBody[] }>(
      await query({ and: [{ status: { eq: 'requested' } }, { number: { eq: approved.number } }] }),
    );
    expect(none.items).toEqual([]);
    expect(errorOf(await query({ carrier: { eq: 'x' } }))).toMatchObject({ code: 'INVALID' });
  });
});
