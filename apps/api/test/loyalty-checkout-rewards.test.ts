import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, newId, schema, sql } from '@commerce/db';
import { decodePublicId, type CheckoutLoyaltyQuote, type LoyaltyReward } from '@commerce/contracts';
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

/**
 * F20 BR-F20-32 rewards at checkout (`redeem_in` checkout or both): what the quote offers, an
 * amount off, a percentage, free delivery and a free product on the checkout, one of a type, the
 * release when it no longer applies, commit with the order and the points back on cancellation; the
 * free product chosen in the account; and BR-F20-47 early access by tier.
 */

let t: CheckoutTestApp;
let jacket: Made;
let cap: Made;
let scarf: Made;
let me: Shopper;
let courier: string;
const rewards: Record<string, LoyaltyReward> = {};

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
  t = await startCheckoutApp('loyalty-checkout-rewards', {}, [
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
    'discounts:read',
    'discounts:write',
    'collections:read',
    'collections:write',
    'settings:read',
    'settings:write',
    'translations:read',
    'translations:write',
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
  cap = await t.product('Cap', '20.00');
  scarf = await t.product('Scarf', '15.00');
  ok(
    await t.call('POST', '/inventory/adjust', {
      items: [jacket, cap, scarf].map((product) => ({
        variant_id: variantOf(product),
        warehouse_id: warehouseId,
        set_quantity: 50,
        reason_code: 'count_correction',
      })),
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
  const reward = async (key: string, body: Json) => {
    rewards[key] = ok<LoyaltyReward>(
      await t.call('POST', '/loyalty/rewards', { name: key, redeem_in: 'both', ...body }),
      201,
    );
  };
  await reward('Ten off', {
    reward_type: 'fixed_amount_off',
    points_cost: 200,
    value_by_currency: { BAM: '10.00' },
    stock_total: 5,
  });
  await reward('Twenty off', {
    reward_type: 'fixed_amount_off',
    points_cost: 400,
    value_by_currency: { BAM: '20.00' },
  });
  await reward('Ten percent', {
    reward_type: 'percent_off',
    points_cost: 300,
    percent_value: '10',
    min_order_by_currency: { BAM: '150.00' },
  });
  await reward('Free delivery', { reward_type: 'free_shipping', points_cost: 100 });
  await reward('Accessory', {
    reward_type: 'free_product',
    points_cost: 500,
    free_product_variant_ids: [variantOf(cap), variantOf(scarf)],
  });
  await reward('Account only', {
    reward_type: 'store_credit',
    points_cost: 100,
    value_by_currency: { BAM: '5.00' },
    redeem_in: 'account',
  });
  await reward('Too dear', {
    reward_type: 'percent_off',
    points_cost: 9000,
    percent_value: '50',
  });
}, 240_000);
afterAll(() => t.app.stop());

const idOf = (key: string) => rewards[key]?.id ?? '';
const quoteOf = async (checkoutId: string) =>
  ok<CheckoutLoyaltyQuote>(
    await t.sf(`/checkout/${checkoutId}/loyalty`, undefined, { token: me.token }),
  );
const offer = (quote: CheckoutLoyaltyQuote, key: string) =>
  quote.rewards.find((entry) => entry.id === idOf(key));
const use = (checkoutId: string, key: string, variant?: string) =>
  t.sf(
    `/checkout/${checkoutId}/loyalty/rewards`,
    { reward_id: idOf(key), ...(variant ? { selected_variant_id: variant } : {}) },
    { token: me.token },
  );
const drop = (checkoutId: string, key: string) =>
  t.sf(
    `/checkout/${checkoutId}/loyalty/rewards/remove`,
    { reward_id: idOf(key) },
    { token: me.token },
  );
const redeemed = async (key: string) =>
  ok<LoyaltyReward>(await t.call('GET', `/loyalty/rewards/${idOf(key)}`)).redeemed_count;

describe('BR-F20-32 rewards at checkout', () => {
  it('offers the checkout rewards with why one cannot be used', async () => {
    const checkout = await ready();
    const quote = await quoteOf(checkout.id);
    expect(quote.rewards.map((entry) => entry.name)).not.toContain('Account only');
    expect(offer(quote, 'Ten off')).toMatchObject({
      applied: false,
      eligible: true,
      ineligible_reason: null,
      points_missing: 0,
    });
    expect(offer(quote, 'Too dear')).toMatchObject({
      eligible: false,
      ineligible_reason: 'not_enough_points',
      points_missing: 6500,
    });
    expect(offer(quote, 'Accessory')?.free_products.map((entry) => entry.variant_id)).toEqual([
      variantOf(cap),
      variantOf(scarf),
    ]);
    // A guest sees and uses none.
    expect(
      (await t.sf(`/checkout/${checkout.id}/loyalty/rewards`, { reward_id: idOf('Ten off') }))
        .status,
    ).toBe(401);
    expect(errorCode(await use(checkout.id, 'Account only'))).toBe('LOYALTY_REWARD_UNAVAILABLE');
    expect(errorCode(await use(checkout.id, 'Too dear'))).toBe('LOYALTY_INSUFFICIENT_POINTS');
    expect((await member())?.balance_held).toBe(0);
  });

  it('takes rewards of different types with points after them, one of a type', async () => {
    const checkout = await ready();
    ok(await use(checkout.id, 'Ten off'));
    expect(errorCode(await use(checkout.id, 'Twenty off'))).toBe('LOYALTY_REDEMPTION_LIMIT');
    // 10% of what the first reward left: 19.00.
    const both = ok(await use(checkout.id, 'Ten percent'));
    expect((both.discounts as { amount: string }[]).map((discount) => discount.amount)).toEqual([
      '10.00',
      '19.00',
    ]);
    const delivered = ok(await use(checkout.id, 'Free delivery'));
    expect(delivered.totals.shipping.gross).toBe('0.00');
    expect(delivered.totals.total.gross).toBe('171.00');
    expect((await member())?.balance_held).toBe(600);
    expect(await redeemed('Ten off')).toBe(1);

    // The points' cap (30%) counts what is left after the rewards.
    const quote = await quoteOf(checkout.id);
    expect(quote.max_points).toBe(1000);
    const points = ok(
      await t.sf(`/checkout/${checkout.id}/loyalty/points`, { points: 1000 }, { token: me.token }),
    );
    expect(points.totals.total.gross).toBe('121.00');
    expect((await member())?.balance_held).toBe(1600);

    ok(await drop(checkout.id, 'Ten off'));
    ok(await drop(checkout.id, 'Ten off'));
    expect(await redeemed('Ten off')).toBe(0);
    expect((await member())?.balance_held).toBe(1400);
    expect(offer(await quoteOf(checkout.id), 'Ten percent')?.applied).toBe(true);
  });

  it('releases a reward the cart no longer reaches, with a notice', async () => {
    const checkout = await ready();
    const applied = ok(await use(checkout.id, 'Ten percent'));
    const lines = applied.lines as { id: string }[];
    const fewer = ok(
      await t.sf(
        `/checkout/${checkout.id}/lines/update`,
        { lines: [{ line_id: lines[0]?.id, quantity: 1 }] },
        { token: me.token },
      ),
    );
    expect(fewer.discounts).toEqual([]);
    expect((fewer.problems as { code: string }[]).map((entry) => entry.code)).toContain(
      'LOYALTY_REWARD_REMOVED',
    );
    expect((await member())?.balance_held).toBe(0);
    expect(errorCode(await use(checkout.id, 'Ten percent'))).toBe('LOYALTY_REWARD_UNAVAILABLE');
    expect((await member())?.balance_held).toBe(0);
  });

  it('puts the chosen free product in the cart and changes it', async () => {
    const checkout = await ready();
    expect(errorCode(await use(checkout.id, 'Accessory'))).toBe('LOYALTY_REWARD_UNAVAILABLE');
    expect(errorCode(await use(checkout.id, 'Accessory', variantOf(jacket)))).toBe(
      'LOYALTY_REWARD_UNAVAILABLE',
    );
    type Line = { id: string; is_gift: boolean; quantity: number; variant: { id: string } };
    const gifts = (body: Json) => (body['lines'] as Line[]).filter((line) => line.is_gift);
    const first = ok(await use(checkout.id, 'Accessory', variantOf(cap)));
    expect(gifts(first)).toEqual([
      expect.objectContaining({
        quantity: 1,
        variant: expect.objectContaining({ id: variantOf(cap) }) as unknown,
      }),
    ]);
    expect(first.totals.total.gross).toBe('207.00');
    const other = ok(await use(checkout.id, 'Accessory', variantOf(scarf)));
    expect(gifts(other).map((line) => line.variant.id)).toEqual([variantOf(scarf)]);
    expect((await member())?.balance_held).toBe(500);
    // The gift goes with its reward only.
    expect(
      (
        await t.sf(
          `/checkout/${checkout.id}/lines/remove`,
          { line_ids: [gifts(other)[0]?.id] },
          { token: me.token },
        )
      ).status,
    ).toBeGreaterThanOrEqual(400);
    expect(gifts(ok(await drop(checkout.id, 'Accessory')))).toEqual([]);
  });

  it('spends the points with the order and gives them back on cancellation', async () => {
    const checkout = await ready();
    ok(await use(checkout.id, 'Twenty off'));
    ok(await use(checkout.id, 'Accessory', variantOf(cap)));
    const done = ok<{ order: { id: string } }>(
      await t.sf(`/checkout/${checkout.id}/complete`, {}, { token: me.token }),
    );
    expect(await member()).toMatchObject({ balance_available: 1600, balance_held: 0 });
    expect((await redemptions(checkout.id)).map((row) => row.status)).toEqual([
      'committed',
      'committed',
    ]);
    expect(await redeemed('Twenty off')).toBe(1);
    expect((await t.app.eventsOf('loyalty.points_redeemed')).at(-1)?.data).toMatchObject({
      redemption_type: 'checkout_reward',
    });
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
    expect((await redemptions(checkout.id)).map((row) => row.status)).toEqual([
      'reversed',
      'reversed',
    ]);
    expect(await redeemed('Twenty off')).toBe(0);
  });
});

describe('BR-F20-30 the free product chosen in the account', () => {
  it('needs a choice among several and issues a code for that product', async () => {
    await member2500();
    const redeem = (key: string, variant?: string) =>
      t.sf(
        '/loyalty/me/redemptions',
        {
          reward_id: idOf('Accessory'),
          channel: t.ba.id,
          idempotency_key: `account-choice-${key}`,
          ...(variant ? { selected_variant_id: variant } : {}),
        },
        { token: me.token },
      );
    expect(errorCode(await redeem('none'))).toBe('LOYALTY_REWARD_UNAVAILABLE');
    const giftOf = async (code: string) => {
      const rows = await t.app.inEnvironment(() =>
        db.execute<{ gifts: string[]; id: string }>(sql`
          select v.id::text as id, v.gift_variant_ids::text[] as gifts
            from voucher_code c join voucher v on v.id = c.voucher_id
           where c.code = ${code}`),
      );
      return rows.rows[0];
    };
    const one = ok<{ redemption: { code: string } }>(await redeem('cap', variantOf(cap)), 201);
    const two = ok<{ redemption: { code: string } }>(await redeem('scarf', variantOf(scarf)), 201);
    const three = ok<{ redemption: { code: string } }>(await redeem('cap-2', variantOf(cap)), 201);
    const first = await giftOf(one.redemption.code);
    expect(first?.gifts).toEqual([raw('var', variantOf(cap))]);
    expect((await giftOf(two.redemption.code))?.gifts).toEqual([raw('var', variantOf(scarf))]);
    expect((await giftOf(three.redemption.code))?.id).toBe(first?.id);
  });
});

describe('BR-F20-47 early access by tier (AC-F20-30)', () => {
  it('sells an upcoming product of the collection to the tier and higher ones only', async () => {
    const hours = (value: number) => new Date(Date.now() + value * 3_600_000).toISOString();
    const upcoming = (name: string) =>
      t.product(name, '50.00', {
        channel_listings: [
          {
            channel: t.ba.id,
            is_published: true,
            published_at: hours(-1),
            available_for_purchase_at: hours(24),
          },
        ],
      });
    const drop1 = await upcoming('New drop');
    const other = await upcoming('Not in the collection');
    const collection = ok<{ id: string }>(
      await t.call('POST', '/collection', { name: uniqueName('New drops'), kind: 'manual' }),
      201,
    ).id;
    ok(await t.call('POST', `/collection/${collection}/add-products`, { product_ids: [drop1.id] }));
    const tier = async (name: string, threshold: string, benefits: Json) =>
      ok<{ id: string }>(
        await t.call('POST', '/loyalty/tiers', { name, threshold_value: threshold, benefits }),
        201,
      ).id;
    await tier('Base', '0', {});
    const silver = await tier('Silver', '100', {});
    const gold = await tier('Gold', '1000', {
      early_access: { enabled: true, collection_ids: [collection], hours_before: 48 },
    });
    const top = await tier('Platinum', '5000', {});

    const inTier = async (id: string | null) => {
      const shopper = await t.shopper();
      ok(await t.call('POST', '/loyalty/members/enroll', { customer_id: shopper.id }));
      await t.app.inEnvironment(() =>
        db
          .update(schema.loyaltyMember)
          .set({ tier_id: id === null ? null : raw('ltr', id) })
          .where(sql`${schema.loyaltyMember.customer_id} = ${raw('cus', shopper.id)}`),
      );
      return shopper;
    };
    const add = async (shopper: Shopper, product: Made) => {
      const checkout = await t.create({}, shopper.token);
      return t.sf(
        `/checkout/${checkout.id}/lines`,
        { lines: [{ variant_id: variantOf(product), quantity: 1 }] },
        { token: shopper.token },
      );
    };
    const goldShopper = await inTier(gold);
    const silverShopper = await inTier(silver);
    const bought = ok(await add(goldShopper, drop1));
    expect(bought.problems as unknown[]).not.toContainEqual(
      expect.objectContaining({ code: 'EARLY_ACCESS_REQUIRED' }),
    );
    ok(await add(await inTier(top), drop1));
    // The first product of a new cart: the tier counts before the cart belongs to the shopper.
    const first = { lines: [{ variant_id: variantOf(drop1), quantity: 1 }] };
    expect((await t.create(first, goldShopper.token)).lines).toHaveLength(1);
    const refused = await add(silverShopper, drop1);
    expect(errorCode(refused)).toBe('EARLY_ACCESS_REQUIRED');
    expect(JSON.stringify(refused.body)).toContain('Gold');
    expect(errorCode(await add(goldShopper, other))).toBe('VARIANT_NOT_AVAILABLE');

    const check = async (shopper: Shopper) =>
      ok<{ items: unknown[] }>(
        await t.sf(
          '/loyalty/me/early-access',
          { channel: t.ba.id, product_ids: [drop1.id, other.id, jacket.id] },
          { token: shopper.token },
        ),
      ).items;
    expect(await check(goldShopper)).toEqual([
      expect.objectContaining({ product_id: drop1.id, allowed: true }),
    ]);
    expect(await check(silverShopper)).toEqual([
      expect.objectContaining({
        product_id: drop1.id,
        allowed: false,
        tier: expect.objectContaining({ name: 'Gold' }) as unknown,
      }),
    ]);

    // A member who loses the tier keeps the line, but cannot order it.
    const leaving = await inTier(gold);
    const cart = ok(await add(leaving, drop1));
    await t.app.inEnvironment(() =>
      db
        .update(schema.loyaltyMember)
        .set({ tier_id: raw('ltr', silver) })
        .where(sql`${schema.loyaltyMember.customer_id} = ${raw('cus', leaving.id)}`),
    );
    const again = ok(
      await t.sf(
        `/checkout/${cart.id}/lines`,
        { lines: [{ variant_id: variantOf(jacket), quantity: 1 }] },
        { token: leaving.token },
      ),
    );
    expect(JSON.stringify(again)).toContain('EARLY_ACCESS_REQUIRED');
  });
});

describe('translated loyalty texts', () => {
  it('answers names in the X-Locale of the request, else the own texts', async () => {
    await t.app.inEnvironment(() =>
      db.insert(schema.loyaltyRewardTranslation).values({
        environment_id: t.app.env.id,
        reward_id: raw('lrw', idOf('Ten off')),
        locale: 'hr-HR',
        name: 'Deset popusta',
        source_hash: 'test',
      } as typeof schema.loyaltyRewardTranslation.$inferInsert),
    );
    const names = async (locale?: string) =>
      ok<{ rewards: { name: string }[] }>(
        await t.sf(
          `/loyalty/program?channel=${t.ba.id}`,
          undefined,
          locale ? { headers: { 'x-locale': locale } } : {},
        ),
      ).rewards.map((entry) => entry.name);
    expect(await names('hr-HR')).toEqual(expect.arrayContaining(['Deset popusta', 'Twenty off']));
    expect(await names()).toContain('Ten off');
  });
});
