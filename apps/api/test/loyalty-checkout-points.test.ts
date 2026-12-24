import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, newId, schema, sql } from '@commerce/db';
import { OperationHandlers } from '../src/gateway/handlers.js';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  errorCode,
  ok,
  startCheckoutApp,
  variantOf,
  type CheckoutTestApp,
  type Made,
  type Shopper,
} from './support/checkout-app.js';
import { decodePublicId } from '@commerce/contracts';

/**
 * F20.9 points at checkout (F20 §8.9, BR-F20-31–34, BR-F15-24): the quote and its cap
 * (AC-F20-07), the hold as an order discount after the other discounts, removal, commit with the
 * order (AC-F20-08) and the points back when the order is cancelled (AC-F20-09).
 */

let t: CheckoutTestApp;
let jacket: Made;
let me: Shopper;
let courier: string;

const ADDRESS = {
  first_name: 'Ana',
  last_name: 'Kovač',
  street_address_1: 'Kralja Petra I 1',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
};

const raw = (prefix: string, id: string) => decodePublicId(prefix, id) as string;

async function member() {
  const [row] = await t.app.inEnvironment(() =>
    db
      .select()
      .from(schema.loyaltyMember)
      .where(sql`${schema.loyaltyMember.customer_id} = ${raw('cus', me.id)}`),
  );
  return row;
}

async function redemptions(checkoutId: string) {
  return t.app.inEnvironment(() =>
    db
      .select()
      .from(schema.loyaltyRedemption)
      .where(sql`${schema.loyaltyRedemption.checkout_id} = ${raw('chk', checkoutId)}`),
  );
}

/** A new signed-in member with 2 500 points (each shopper has one active checkout). */
async function member2500(): Promise<void> {
  me = await t.shopper();
  ok(await t.call('POST', '/loyalty/members/enroll', { customer_id: me.id }));
  ok(
    await t.call('POST', '/loyalty/points/adjust', {
      customer_id: me.id,
      points: 2500,
      reason_code: 'goodwill',
    }),
  );
}

/** Two jackets (200.00) with an address and the courier (7.00), for the signed-in shopper. */
async function ready(): Promise<Json & { id: string }> {
  await member2500();
  const checkout = await t.create(
    { shipping_address: ADDRESS, lines: [{ variant_id: variantOf(jacket), quantity: 2 }] },
    me.token,
  );
  return ok<Json & { id: string }>(
    await t.sf(`/checkout/${checkout.id}/delivery`, { option_id: courier }, { token: me.token }),
  );
}

beforeAll(async () => {
  t = await startCheckoutApp('loyalty-checkout-points', {}, [
    'loyalty:read',
    'loyalty:write',
    'loyalty:adjust_points',
    'shipping:read',
    'shipping:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'channels:read',
    'channels:write',
    'orders:read',
    'checkouts:configure',
  ]);
  const warehouseId = ok<{ id: string }>(
    await t.call('POST', '/warehouse', {
      name: uniqueName('Banja Luka'),
      address: {
        street_address_1: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
    }),
    201,
  ).id;
  ok(
    await t.call('POST', '/channel-warehouse/assign', {
      channel_id: t.ba.id,
      warehouse_ids: [warehouseId],
    }),
  );
  const zone = ok<{ id: string }>(
    await t.call('POST', '/shipping-zone', {
      name: uniqueName('Bosnia and Herzegovina'),
      countries: [{ country: 'BA' }],
      channel_ids: [t.ba.id],
      warehouse_ids: [warehouseId],
    }),
    201,
  ).id;
  courier = ok<{ id: string }>(
    await t.call('POST', '/shipping-method', {
      shipping_zone_id: zone,
      name: 'Courier',
      rate_type: 'flat',
      channel_listings: [{ channel_id: t.ba.id, price: '7.00' }],
    }),
    201,
  ).id;
  await t.settings({ require_billing_address: 'never', completion_payment_requirement: 'none' });
  jacket = await t.product('Jacket', '100.00');
  ok(
    await t.call('POST', '/inventory/adjust', {
      items: [
        {
          variant_id: variantOf(jacket),
          warehouse_id: warehouseId,
          set_quantity: 20,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
  ok(
    await t.call('POST', '/loyalty/program', {
      name: 'Olymp Club',
      enrollment_mode: 'automatic',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.05',
      channels: [
        {
          channel_id: t.ba.id,
          point_value_amount: '0.05',
          earn_points_per_unit: '1',
          max_redeem_percent_of_order: '30',
          redeem_step_points: 100,
          min_redeem_points: 100,
        },
      ],
    }),
    201,
  );
  ok(await t.call('POST', '/loyalty/program/activate', {}));
}, 240_000);
afterAll(() => t.app.stop());

describe('F20.9 points at checkout', () => {
  it('quotes the cap and refuses more (AC-F20-07)', async () => {
    const checkout = await ready();
    // A customer's checkout is not visible without the customer's token.
    expect(errorCode(await t.sf(`/checkout/${checkout.id}/loyalty`))).toBe('NOT_FOUND');

    const quote = ok(
      await t.sf(`/checkout/${checkout.id}/loyalty`, undefined, { token: me.token }),
    );
    expect(quote).toMatchObject({
      eligible: true,
      reason: null,
      min_points: 100,
      max_points: 1200,
      step: 100,
      currency: 'BAM',
      spendable_points: 2500,
      applied_points: 0,
    });

    expect(
      errorCode(
        await t.sf(
          `/checkout/${checkout.id}/loyalty/points`,
          { points: 2000 },
          { token: me.token },
        ),
      ),
    ).toBe('LOYALTY_REDEMPTION_LIMIT');
    expect(
      errorCode(
        await t.sf(`/checkout/${checkout.id}/loyalty/points`, { points: 150 }, { token: me.token }),
      ),
    ).toBe('LOYALTY_REDEMPTION_LIMIT');
    expect((await t.sf(`/checkout/${checkout.id}/loyalty/points`, { points: 100 })).status).toBe(
      401,
    );
    expect(await redemptions(checkout.id)).toEqual([]);
    expect((await member())?.balance_held).toBe(0);
  });

  it('applies held points as the last order discount and removes them', async () => {
    const checkout = await ready();
    const applied = ok(
      await t.sf(`/checkout/${checkout.id}/loyalty/points`, { points: 1200 }, { token: me.token }),
    );
    expect(applied.discounts).toEqual([
      expect.objectContaining({ scope: 'order', source: 'loyalty', amount: '60.00' }),
    ]);
    expect(applied.totals.order_discount).toBe('60.00');
    expect(applied.totals.total.gross).toBe('147.00');
    expect((await member())?.balance_held).toBe(1200);
    const quote = ok(
      await t.sf(`/checkout/${checkout.id}/loyalty`, undefined, { token: me.token }),
    );
    expect(quote).toMatchObject({
      applied_points: 1200,
      discount_amount: '60.00',
      max_points: 1200,
    });

    // Fewer goods lower the cap and the hold with it (never raised again).
    const lines = applied.lines as { id: string }[];
    const fewer = ok(
      await t.sf(
        `/checkout/${checkout.id}/lines/update`,
        { lines: [{ line_id: lines[0]?.id, quantity: 1 }] },
        { token: me.token },
      ),
    );
    expect(fewer.discounts).toEqual([
      expect.objectContaining({ source: 'loyalty', amount: '30.00' }),
    ]);
    expect((await member())?.balance_held).toBe(600);

    const removed = ok(
      await t.sf(`/checkout/${checkout.id}/loyalty/points/remove`, {}, { token: me.token }),
    );
    expect(removed.discounts).toEqual([]);
    expect((await member())?.balance_held).toBe(0);
    expect((await redemptions(checkout.id)).map((r) => r.status)).toEqual(['released']);
  });

  it('spends the points with the order and gives them back on cancellation (AC-F20-08, AC-F20-09)', async () => {
    const checkout = await ready();
    ok(
      await t.sf(`/checkout/${checkout.id}/loyalty/points`, { points: 1200 }, { token: me.token }),
    );
    const done = ok<{ order: { id: string } }>(
      await t.sf(`/checkout/${checkout.id}/complete`, {}, { token: me.token }),
    );
    const [redemption] = await redemptions(checkout.id);
    expect(redemption).toMatchObject({
      status: 'committed',
      points: 1200,
      order_id: raw('ord', done.order.id),
    });
    const after = await member();
    expect(after).toMatchObject({ balance_available: 1300, balance_held: 0 });
    const ledger = await t.app.inEnvironment(() =>
      db
        .select()
        .from(schema.loyaltyPointsLedger)
        .where(sql`${schema.loyaltyPointsLedger.source_id} = ${redemption?.id ?? null}`),
    );
    expect(ledger).toEqual([
      expect.objectContaining({
        entry_type: 'redeem',
        points: -1200,
        order_id: raw('ord', done.order.id),
      }),
    ]);
    const order = await t.app.inEnvironment(() =>
      db
        .select()
        .from(schema.orderDiscount)
        .where(sql`${schema.orderDiscount.order_id} = ${raw('ord', done.order.id)}`),
    );
    expect(order).toEqual([expect.objectContaining({ source: 'loyalty', amount: '60.0000' })]);
    expect((await t.app.eventsOf('loyalty.points_redeemed')).at(-1)?.data).toMatchObject({
      redemption_type: 'checkout_points',
      points: 1200,
    });

    // The cancellation reaches loyalty as order work (the worker queues it from order.cancelled).
    await t.app.inEnvironment(() =>
      db.insert(schema.loyaltyOrderWork).values({
        id: newId(),
        order_id: raw('ord', done.order.id),
        kind: 'cancelled',
        ref: 'cancel',
        occurred_at: new Date(),
      } as typeof schema.loyaltyOrderWork.$inferInsert),
    );
    await loyaltyPointsTick(new Date(), t.app.app.get(OperationHandlers));
    expect((await member())?.balance_available).toBe(2500);
    expect((await redemptions(checkout.id))[0]?.status).toBe('reversed');
    expect((await t.app.eventsOf('loyalty.points_reversed')).at(-1)?.data).toMatchObject({
      direction: 'redemption_restored',
      reason: 'order_cancelled',
      points: 1200,
    });
  });
});
