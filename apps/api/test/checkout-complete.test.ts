import { db, schema, sql } from '@commerce/db';
import { CheckoutModule } from '../src/checkout/checkout.module.js';
import { DEVELOPMENT_RECOVERY_KEY, signRecoveryToken } from '../src/checkout/recovery.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  ADDRESS,
  errorCode,
  ok,
  raw,
  startCheckoutApp,
  variantOf,
  type CheckoutBody,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F15.8 completion: blocking problems, the expected total, payment sufficiency per channel
 * requirement, F18 order creation from the snapshot (allocation of the reservations,
 * `order.created`), F13 redemption with store credit, idempotent repeat (AC-F15-09 shape),
 * `checkout.completed`.
 */

type Completed = {
  order: { id: string; number: string; token: string; status: string };
  checkout: CheckoutBody;
  already_completed: boolean;
};

let t: CheckoutTestApp;
let tee: Made;
let warehouseId: string;
let courier: string;

const errorDetails = (result: { body: Json }) =>
  (result.body['errors'] as { details?: Json }[] | undefined)?.[0]?.details;

/** A checkout ready to complete: email, address, courier (7.00), `qty` tees at 49.00. */
async function ready(quantity = 1, token?: string): Promise<CheckoutBody> {
  const checkout = await t.create(
    {
      ...(token ? {} : { email: 'complete@example.com' }),
      shipping_address: ADDRESS,
      lines: [{ variant_id: variantOf(tee), quantity }],
    },
    token,
  );
  return ok(
    await t.sf(`/checkout/${checkout.id}/delivery`, { option_id: courier }, token ? { token } : {}),
  );
}

beforeAll(async () => {
  t = await startCheckoutApp('checkout-complete', {}, [
    'shipping:read',
    'shipping:write',
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
    'orders:read',
    'store_credit:read',
    'store_credit:write',
    'store_credit:approve',
  ]);
  warehouseId = ok<{ id: string }>(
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
  ok(
    await t.call('PATCH', `/channel-inventory-settings/${t.ba.id}`, {
      reservation_enabled: true,
      reservation_authenticated_enabled: true,
    }),
  );
  await t.settings({ require_billing_address: 'never' });
  tee = await t.product('Tee', '49.00');
  ok(
    await t.call('POST', '/inventory/adjust', {
      items: [
        {
          variant_id: variantOf(tee),
          warehouse_id: warehouseId,
          set_quantity: 20,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
}, 240_000);
afterAll(() => t.app.stop());

describe('checkout.complete (§8.8)', () => {
  it('refuses a checkout with blocking problems', async () => {
    const checkout = await t.create({ lines: [{ variant_id: variantOf(tee), quantity: 1 }] });
    const refused = await t.sf(`/checkout/${checkout.id}/complete`, {});
    expect(errorCode(refused)).toBe('CHECKOUT_HAS_PROBLEMS');
    expect(errorDetails(refused)?.['problems']).toEqual(
      expect.arrayContaining(['EMAIL_REQUIRED', 'DELIVERY_METHOD_REQUIRED']),
    );
  });

  it('needs the payment the channel requires', async () => {
    const checkout = await ready();
    const unpaid = await t.sf(`/checkout/${checkout.id}/complete`, {});
    expect(errorCode(unpaid)).toBe('CHECKOUT_NOT_FULLY_PAID');
    expect(errorDetails(unpaid)).toMatchObject({
      amount_due: '56.00',
      authorized: '0.00',
      charged: '0.00',
    });
    const read = ok(await t.sf(`/checkout/${checkout.id}`));
    expect(read.status).toBe('active');
  });

  it('places the order once and returns it again on repeat (AC-F15-09)', async () => {
    await t.settings({ completion_payment_requirement: 'none' });
    try {
      const checkout = await ready(2);
      const changed = await t.sf(`/checkout/${checkout.id}/complete`, {
        expected_total_gross: '100.00',
      });
      expect(errorCode(changed)).toBe('CHECKOUT_PRICE_CHANGED');
      expect(errorDetails(changed)).toMatchObject({ old: '100.00', new: '105.00' });

      const done = ok<Completed>(
        await t.sf(`/checkout/${checkout.id}/complete`, { expected_total_gross: '105.00' }),
      );
      expect(done.already_completed).toBe(false);
      expect(done.order.number).not.toBe('');
      expect(done.checkout.status).toBe('completed');

      const order = ok<{
        number: string;
        status: string;
        lines: { quantity: number; product_name: string }[];
        totals?: Json;
      }>(await t.call('GET', `/order/${done.order.id}`));
      expect(order.number).toBe(done.order.number);
      expect(order.lines.map((line) => line.quantity)).toEqual([2]);
      expect(JSON.stringify(order)).toContain('105.00');

      // The reservations became allocations (F10 §8.7).
      const held = await t.app.inEnvironment(() =>
        db
          .select()
          .from(schema.stockReservation)
          .where(sql`${schema.stockReservation.checkout_id} = ${raw('chk', checkout.id)}`),
      );
      expect(held).toEqual([]);
      const allocated = await t.app.inEnvironment(() =>
        db
          .select({ quantity: schema.stockAllocation.quantity })
          .from(schema.stockAllocation)
          .where(sql`${schema.stockAllocation.order_id} = ${raw('ord', done.order.id)}`),
      );
      expect(allocated).toEqual([{ quantity: 2 }]);

      const again = ok<Completed>(await t.sf(`/checkout/${checkout.id}/complete`, {}));
      expect(again.already_completed).toBe(true);
      expect(again.order.id).toBe(done.order.id);

      const completedEvents = (await t.app.eventsOf('checkout.completed')).filter(
        (row) => (row.data as Json)['checkout_id'] === checkout.id,
      );
      expect(completedEvents).toHaveLength(1);
      expect(completedEvents[0]?.data).toMatchObject({
        order_id: done.order.id,
        total_gross: '105.00',
        completed_by: 'shopper',
      });
      const created = (await t.app.eventsOf('order.created')).filter(
        (row) => (row.data as Json)['id'] === done.order.id,
      );
      expect(created).toHaveLength(1);

      const closed = await t.sf(`/checkout/${checkout.id}/lines`, {
        lines: [{ variant_id: variantOf(tee), quantity: 1 }],
      });
      expect(errorCode(closed)).toBe('CHECKOUT_NOT_ACTIVE');
    } finally {
      await t.settings({ completion_payment_requirement: 'full_authorization' });
    }
  });

  it('completes without a transaction when store credit pays everything (AC-F15-11 shape)', async () => {
    const me = await t.shopper();
    ok(
      await t.call('POST', '/store-credit/credit', {
        customer_id: me.id,
        currency: 'BAM',
        amount: '100.00',
        reason_code: 'service_recovery',
      }),
    );
    const checkout = await ready(1, me.token);
    const credited = ok(
      await t.sf(`/checkout/${checkout.id}/store-credit`, { use: true }, { token: me.token }),
    );
    expect(credited.totals.amount_due).toBe('0.00');
    const done = ok<Completed>(
      await t.sf(`/checkout/${checkout.id}/complete`, {}, { token: me.token }),
    );
    expect(done.checkout.status).toBe('completed');
    // F18.2: the order records the tender; nothing is left to charge.
    const order = ok<{
      payment: { store_credit_tender: string; charge_basis: string; amount_due: string };
    }>(await t.call('GET', `/order/${done.order.id}`));
    expect(order.payment).toMatchObject({
      store_credit_tender: '56.00',
      charge_basis: '0.00',
      amount_due: '0.00',
    });
    // §8.8 step 7: the shipping address went into the customer's book as the default.
    const book = ok<{ items: { street_address_1: string; is_default_shipping: boolean }[] }>(
      await t.call('GET', `/customer/${me.id}/addresses`),
    );
    expect(book.items).toEqual([
      expect.objectContaining({ street_address_1: 'Kralja Petra I 12', is_default_shipping: true }),
    ]);
    // F13 debited the account: a second checkout finds 44.00 left.
    const next = await ready(1, me.token);
    const rest = ok(
      await t.sf(`/checkout/${next.id}/store-credit`, { use: true }, { token: me.token }),
    );
    expect(rest.totals.store_credit_applied).toBe('44.00');
  });
});

describe('abandonment (§8.12)', () => {
  it('AC-F15-13: abandoned once per episode, reactivated by activity, cooldown respected', async () => {
    const module = t.app.app.get(CheckoutModule);
    const checkout = await ready(1);
    const minute = 60 * 1000;
    const episodes = async (type: string) =>
      (await t.app.eventsOf(type)).filter(
        (row) => (row.data as Json)['checkout_id'] === checkout.id,
      );

    await module.abandonTick(new Date(Date.now() + 59 * minute));
    expect(await episodes('checkout.abandoned')).toHaveLength(0);
    await module.abandonTick(new Date(Date.now() + 61 * minute));
    await module.abandonTick(new Date(Date.now() + 62 * minute));
    const abandoned = await episodes('checkout.abandoned');
    expect(abandoned).toHaveLength(1);
    expect(abandoned[0]?.data).toMatchObject({
      email: 'complete@example.com',
      episode: 1,
      total_gross: '56.00',
      lines: [expect.objectContaining({ quantity: 1, unit_price: '49.00', total: '49.00' })],
    });
    expect((abandoned[0]?.data as Json)['inactive_minutes']).toBeGreaterThanOrEqual(60);
    expect(abandoned[0]?.data).toHaveProperty('recovery_url');

    // Activity ends the episode.
    ok(await t.sf(`/checkout/${checkout.id}/email`, { email: 'complete@example.com' }));
    expect(await episodes('checkout.reactivated')).toHaveLength(1);

    // Inactive again, but within the 24 h cooldown: no new episode; after it, episode 2.
    await module.abandonTick(new Date(Date.now() + 120 * minute));
    expect(await episodes('checkout.abandoned')).toHaveLength(1);
    await module.abandonTick(new Date(Date.now() + 26 * 60 * minute));
    const again = await episodes('checkout.abandoned');
    expect(again).toHaveLength(2);
    expect(again.map((row) => (row.data as Json)['episode']).sort()).toEqual([1, 2]);
  });
});

describe('recovery (§8.11)', () => {
  /** A recovery token as the abandonment email carries it (the nonce is created on abandonment). */
  async function tokenOf(checkoutId: string): Promise<string> {
    await t.app.app.get(CheckoutModule).abandonTick(new Date(Date.now() + 2 * 60 * 60 * 1000));
    const [row] = await t.app.inEnvironment(() =>
      db
        .select({ nonce: schema.checkout.recovery_token })
        .from(schema.checkout)
        .where(sql`${schema.checkout.id} = ${raw('chk', checkoutId)}`),
    );
    const iat = Math.floor(Date.now() / 1000);
    return signRecoveryToken(DEVELOPMENT_RECOVERY_KEY, t.app.env.id, {
      c: raw('chk', checkoutId),
      n: row?.nonce as string,
      src: 'email',
      iat,
      exp: iat + 3600,
    });
  }
  type Recovered = {
    checkout: (CheckoutBody & { email: string | null }) | null;
    requires_sign_in: boolean;
    requires_sign_in_for_full_restore: boolean;
  };

  it('AC-F15-14: a guest checkout is restored as it is on another device', async () => {
    const checkout = await ready(2);
    const token = await tokenOf(checkout.id);
    const back = ok<Recovered>(await t.sf('/checkout/recover', { token }));
    expect(back.checkout?.id).toBe(checkout.id);
    expect(back.checkout?.email).toBe('complete@example.com');
    expect(back.checkout?.lines.map((line) => line.quantity)).toEqual([2]);
    expect(back.requires_sign_in_for_full_restore).toBe(false);
    const recovered = (await t.app.eventsOf('checkout.recovered')).filter(
      (row) => (row.data as Json)['checkout_id'] === checkout.id,
    );
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.data).toMatchObject({ source: 'email', copy_checkout_id: null });

    const forged = await t.sf('/checkout/recover', { token: `${token.slice(0, -2)}xx` });
    expect(errorCode(forged)).toBe('INVALID_TOKEN');
  });

  it('AC-F15-15: a customer checkout opened signed out is copied without email or address', async () => {
    const me = await t.shopper();
    const checkout = await ready(1, me.token);
    const token = await tokenOf(checkout.id);
    const copy = ok<Recovered>(await t.sf('/checkout/recover', { token }));
    expect(copy.requires_sign_in_for_full_restore).toBe(true);
    expect(copy.checkout?.id).not.toBe(checkout.id);
    expect(copy.checkout?.email).toBeNull();
    expect(copy.checkout?.lines.map((line) => line.quantity)).toEqual([1]);
    // The owner, signed in, gets the checkout itself.
    const own = ok<Recovered>(await t.sf('/checkout/recover', { token }, { token: me.token }));
    expect(own.checkout?.id).toBe(checkout.id);
  });
});

describe('expiry and purge (§8.12)', () => {
  it('AC-F15-19: an inactive checkout expires, gives its stock back and is purged later', async () => {
    const module = t.app.app.get(CheckoutModule);
    const checkout = await ready(2);
    const reservations = () =>
      t.app.inEnvironment(() =>
        db
          .select()
          .from(schema.stockReservation)
          .where(sql`${schema.stockReservation.checkout_id} = ${raw('chk', checkout.id)}`),
      );
    expect(await reservations()).not.toEqual([]);

    const day = 24 * 60 * 60 * 1000;
    // Not yet: 59 days of inactivity (expire_with_email_after_days = 60).
    await module.expireTick(new Date(Date.now() + 59 * day));
    const alive = ok<{ status: string }>(await t.call('GET', `/checkout/${checkout.id}`));
    expect(alive.status).toBe('active');

    await module.expireTick(new Date(Date.now() + 61 * day));
    const expired = ok<{ status: string }>(await t.call('GET', `/checkout/${checkout.id}`));
    expect(expired.status).toBe('expired');
    expect(await reservations()).toEqual([]);
    const events = (await t.app.eventsOf('checkout.expired')).filter(
      (row) => (row.data as Json)['checkout_id'] === checkout.id,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({ reason: 'inactivity', merged_into: null });
    const closed = await t.sf(`/checkout/${checkout.id}/lines`, {
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    expect(errorCode(closed)).toBe('CHECKOUT_NOT_ACTIVE');

    // purge_expired_after_days = 30, counted from the expiry.
    await module.purgeTick(new Date(Date.now() + 29 * day));
    expect((await t.call('GET', `/checkout/${checkout.id}`)).status).toBe(200);
    await module.purgeTick(new Date(Date.now() + 31 * day));
    expect((await t.call('GET', `/checkout/${checkout.id}`)).status).toBe(404);
  });
});
