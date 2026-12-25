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
import { decodePublicId, type Order } from '@commerce/contracts';
import { restoreCheckoutPoints } from '../src/loyalty/checkout-points.js';
import { readerContext, redemptionShare } from '../src/loyalty/order-earn.js';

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
    // What the order would bring: a point per 1.00 of the net price.
    const net = (value: Json) =>
      (value as unknown as { lines: { total: { net: string } }[] }).lines.reduce(
        (sum, line) => sum + Number(line.total.net),
        0,
      );
    expect(quote).toMatchObject({ earn_points: Math.floor(net(checkout)) });
    expect(net(checkout)).toBeGreaterThan(0);

    // A guest sees what a member would get; the points paid with bring none.
    const guest = await t.create({ lines: [{ variant_id: variantOf(jacket), quantity: 1 }] });
    expect(ok(await t.sf(`/checkout/${guest.id}/loyalty`))).toMatchObject({
      eligible: false,
      reason: 'not_signed_in',
      earn_points: Math.floor(net(guest)),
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

  it('gives spent points back in proportion to the refunded money (§8.10)', async () => {
    const checkout = await ready();
    ok(
      await t.sf(`/checkout/${checkout.id}/loyalty/points`, { points: 1000 }, { token: me.token }),
    );
    const done = ok<{ order: { id: string } }>(
      await t.sf(`/checkout/${checkout.id}/complete`, {}, { token: me.token }),
    );
    const order = ok<Order>(await t.call('GET', `/order/${done.order.id}`));
    const [redemption] = await redemptions(checkout.id);
    const id = redemption?.id ?? '';
    // One of the two jackets refunded: half of the points' discount.
    const half = {
      ...order,
      lines: order.lines.map((line) => ({ ...line, quantity_refunded: 1 })),
    };
    expect(redemptionShare(order)(id)).toBe(0);
    expect(redemptionShare(half)(id)).toBe(0.5);
    const restore = (refundId: string, value: Order) =>
      t.app.inEnvironment(async () => {
        const [program] = await db.select().from(schema.loyaltyProgram).limit(1);
        if (!program) throw new Error('no program');
        const context = readerContext(
          {
            id: t.app.env.id,
            organization_id: t.app.orgId,
            store_id: t.app.env.storeId,
            type: 'production',
          },
          [],
        );
        await restoreCheckoutPoints(context, program, raw('ord', order.id), {
          kind: 'refunded',
          refundId,
          share: redemptionShare(value),
        });
      });
    await restore('rfd_1', half);
    await restore('rfd_1', half);
    expect((await member())?.balance_available).toBe(2000);
    expect((await redemptions(checkout.id))[0]).toMatchObject({
      status: 'partially_reversed',
      points_restored: 500,
    });
    const all = {
      ...order,
      lines: order.lines.map((line) => ({ ...line, quantity_refunded: 2 })),
    };
    await restore('rfd_2', all);
    expect((await member())?.balance_available).toBe(2500);
    expect((await redemptions(checkout.id))[0]?.status).toBe('reversed');
  });

  it('earns the second order of a customer, and orders of before the program (BR-F20-03)', async () => {
    const place = async () => {
      const checkout = await t.create(
        { shipping_address: ADDRESS, lines: [{ variant_id: variantOf(jacket), quantity: 1 }] },
        me.token,
      );
      ok(
        await t.sf(
          `/checkout/${checkout.id}/delivery`,
          { option_id: courier },
          { token: me.token },
        ),
      );
      return ok<{ order: { id: string } }>(
        await t.sf(`/checkout/${checkout.id}/complete`, {}, { token: me.token }),
      ).order.id;
    };
    await member2500();
    const first = await place();
    const second = await place();
    await t.app.inEnvironment(() =>
      db.insert(schema.loyaltyOrderWork).values({
        id: newId(),
        order_id: raw('ord', second),
        kind: 'paid',
        ref: 'paid',
        occurred_at: new Date(),
      } as typeof schema.loyaltyOrderWork.$inferInsert),
    );
    const handlers = t.app.app.get(OperationHandlers);
    await loyaltyPointsTick(new Date(), handlers);
    const work = () =>
      t.app.inEnvironment(() =>
        db
          .select()
          .from(schema.loyaltyOrderWork)
          .where(
            sql`${schema.loyaltyOrderWork.order_id} in (${raw('ord', first)}, ${raw('ord', second)})`,
          ),
      );
    expect(await work()).toEqual([expect.objectContaining({ last_error: null, attempts: 1 })]);
    const pending = (await member())?.balance_pending ?? 0;
    expect(pending).toBeGreaterThan(0);

    // The activation's order history: paid orders only, available at once, nothing twice.
    await t.app.inEnvironment(async () => {
      await db.execute(sql`update sales_order set paid_at = now() where id = ${raw('ord', first)}`);
      const [program] = await db.select().from(schema.loyaltyProgram).limit(1);
      await db.insert(schema.loyaltyEventWork).values({
        id: newId(),
        kind: 'order_history',
        subject_id: program?.id ?? '',
        payload: {
          from: new Date(Date.now() - 86_400_000).toISOString(),
          to: new Date(Date.now() + 60_000).toISOString(),
        },
        occurred_at: new Date(),
      } as typeof schema.loyaltyEventWork.$inferInsert);
    });
    await loyaltyPointsTick(new Date(), handlers);
    expect((await work()).filter((row) => row.ref === 'order_history')).toEqual([
      expect.objectContaining({ last_error: null, attempts: 1 }),
      expect.objectContaining({ last_error: null, attempts: 1 }),
    ]);
    expect(await member()).toMatchObject({
      balance_available: 2500 + pending,
      balance_pending: pending,
    });
  });

  it('previews a rule against an order without writing (loyalty_earn_rule.preview)', async () => {
    const checkout = await ready();
    const done = ok<{ order: { id: string } }>(
      await t.sf(`/checkout/${checkout.id}/complete`, {}, { token: me.token }),
    );
    const preview = (body: Json) =>
      t.call('POST', '/loyalty/earn-rules/preview', { order_id: done.order.id, ...body });
    type Preview = {
      applies: boolean;
      points: number;
      points_without_rule: number;
      entries: { rule_id: string | null; points: number; is_previewed: boolean }[];
    };
    const double = ok<Preview>(
      await preview({
        rule_type: 'purchase',
        name: 'Double',
        award_mode: 'multiplier',
        multiplier: '2',
      }),
    );
    expect(double.applies).toBe(true);
    expect(double.points_without_rule).toBeGreaterThan(0);
    // The unrounded points double, so the total may gain the fraction lost before.
    expect(double.points - 2 * double.points_without_rule).toBeLessThanOrEqual(1);
    expect(double.points).toBeGreaterThanOrEqual(2 * double.points_without_rule);
    const first = ok<Preview>(
      await preview({
        rule_type: 'first_order',
        name: 'Welcome',
        award_mode: 'fixed',
        points_fixed: 40,
      }),
    );
    expect(first.points - first.points_without_rule).toBe(40);
    expect(first.entries.at(-1)).toMatchObject({ rule_id: null, points: 40, is_previewed: true });
    const missed = ok<Preview>(
      await preview({
        rule_type: 'purchase',
        name: 'Large orders',
        award_mode: 'fixed',
        points_fixed: 500,
        conditions: { min_order_amount: { BAM: '9000.00' } },
      }),
    );
    expect(missed).toMatchObject({ applies: false, points: missed.points_without_rule });
    expect(
      errorCode(
        await preview({
          rule_type: 'signup',
          name: 'Hello',
          award_mode: 'fixed',
          points_fixed: 5,
        }),
      ),
    ).toBe('LOYALTY_RULE_INVALID');
    const rules = ok<{ items: { is_system: boolean }[] }>(
      await t.call('GET', '/loyalty/earn-rules'),
    );
    expect(rules.items.filter((rule) => !rule.is_system)).toEqual([]);
    expect((await member())?.balance_pending).toBe(0);
  });
});
