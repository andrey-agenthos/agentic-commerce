import { db, newId, schema, sql } from '@commerce/db';
import { CheckoutModule } from '../src/checkout/checkout.module.js';
import { DiscountsModule } from '../src/discounts/discounts.module.js';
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
    'checkouts:configure',
    'checkouts:recover',
    'checkouts:delete',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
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

describe('extras (F15.12)', () => {
  const codes = (body: { problems: { code: string }[] }) => body.problems.map((p) => p.code);
  /** Settings apply at the next recalculation: a mutation recalculates (a read only when stale). */
  const nudge = (id: string) =>
    t.sf(`/checkout/${id}/details`, { customer_note: `n${Date.now()}` });
  type WithProblems = CheckoutBody & { problems: { code: string; details: Json }[] };

  it('reports the minimum and maximum order amounts', async () => {
    try {
      await t.settings({ minimum_order_amount: '60.0000' });
      const small = ok<WithProblems>(await t.sf(`/checkout/${(await ready(1)).id}`));
      const minimum = small.problems.find((p) => p.code === 'MINIMUM_ORDER_AMOUNT_NOT_REACHED');
      expect(minimum?.details).toEqual({ minimum: '60.00', missing: '11.00' });
      await t.settings({ minimum_order_amount: null, maximum_order_amount: '40.0000' });
      const big = ok<WithProblems>(await t.sf(`/checkout/${(await ready(1)).id}`));
      expect(codes(big)).toContain('MAXIMUM_ORDER_AMOUNT_EXCEEDED');
    } finally {
      await t.settings({ minimum_order_amount: null, maximum_order_amount: null });
    }
  });

  it('AC-F15-20: terms must be accepted again after a new version', async () => {
    await t.settings({
      terms_mode: 'checkbox_required',
      terms_version: 'v1',
      completion_payment_requirement: 'none',
    });
    try {
      const checkout = await ready(1);
      const fresh = ok<WithProblems>(await t.sf(`/checkout/${checkout.id}`));
      expect(codes(fresh)).toContain('TERMS_NOT_ACCEPTED');
      const accepted = ok<WithProblems>(
        await t.sf(`/checkout/${checkout.id}/details`, { accept_terms: true }),
      );
      expect(codes(accepted)).not.toContain('TERMS_NOT_ACCEPTED');

      await t.settings({ terms_version: 'v2' });
      const bumped = ok<WithProblems>(await nudge(checkout.id));
      expect(codes(bumped)).toContain('TERMS_NOT_ACCEPTED');
      const refused = await t.sf(`/checkout/${checkout.id}/complete`, {});
      expect(errorCode(refused)).toBe('CHECKOUT_HAS_PROBLEMS');
      const done = ok<Completed>(
        await t.sf(`/checkout/${checkout.id}/complete`, { accept_terms: true }),
      );
      expect(done.checkout.status).toBe('completed');
    } finally {
      await t.settings({
        terms_mode: 'none',
        terms_version: null,
        completion_payment_requirement: 'full_authorization',
      });
    }
  });

  it('gives the order the note, the gift message, the PO number and the phone (F18 §8.2)', async () => {
    try {
      await t.settings({
        po_number_mode: 'optional',
        gift_message_enabled: true,
        completion_payment_requirement: 'none',
      });
      // The unit this test sells, so the counts of the others stay as they are.
      ok(
        await t.call('POST', '/inventory/adjust', {
          items: [
            {
              variant_id: variantOf(tee),
              warehouse_id: warehouseId,
              delta: 1,
              reason_code: 'count_correction',
            },
          ],
        }),
      );
      const checkout = await ready(1);
      ok(
        await t.sf(`/checkout/${checkout.id}/details`, {
          purchase_order_number: 'PO-77',
          gift_message: 'Sretan rođendan!',
          customer_note: 'Ring twice',
        }),
      );
      const done = ok<{ order: { id: string } }>(
        await t.sf(`/checkout/${checkout.id}/complete`, {}),
      );
      const [order] = await t.app.inEnvironment(() =>
        db
          .select()
          .from(schema.salesOrder)
          .where(sql`${schema.salesOrder.id} = ${raw('ord', done.order.id)}`),
      );
      expect(order).toMatchObject({
        purchase_order_number: 'PO-77',
        gift_message: 'Sretan rođendan!',
        customer_note: 'Ring twice',
      });
      expect(order?.customer_phone).toBe(order?.shipping_address?.phone ?? null);
    } finally {
      await t.settings({
        po_number_mode: 'hidden',
        gift_message_enabled: false,
        completion_payment_requirement: 'full_authorization',
      });
    }
  });

  it('asks for a purchase order number and guards the detail fields', async () => {
    const checkout = await ready(1);
    const hidden = await t.sf(`/checkout/${checkout.id}/details`, {
      purchase_order_number: 'PO-1',
    });
    expect(errorCode(hidden)).toBe('PO_NUMBER_INVALID');
    const noGifts = await t.sf(`/checkout/${checkout.id}/details`, { gift_message: 'Hi' });
    expect(errorCode(noGifts)).toBe('GIFT_MESSAGE_DISABLED');
    try {
      await t.settings({
        po_number_mode: 'required',
        gift_message_enabled: true,
        gift_message_max_length: 50,
      });
      const asked = ok<WithProblems>(await nudge(checkout.id));
      expect(codes(asked)).toContain('PO_NUMBER_REQUIRED');
      const long = await t.sf(`/checkout/${checkout.id}/details`, { gift_message: 'x'.repeat(51) });
      expect(errorCode(long)).toBe('TOO_LONG');
      const set = ok<WithProblems & { purchase_order_number: string; gift_message: string }>(
        await t.sf(`/checkout/${checkout.id}/details`, {
          purchase_order_number: ' PO-77 ',
          gift_message: 'Happy birthday!',
          customer_note: 'Ring twice',
        }),
      );
      expect(set).toMatchObject({
        purchase_order_number: 'PO-77',
        gift_message: 'Happy birthday!',
      });
      expect(codes(set)).not.toContain('PO_NUMBER_REQUIRED');
    } finally {
      await t.settings({ po_number_mode: 'hidden', gift_message_enabled: false });
    }
  });
});

describe('checkout.stats (§9.4)', () => {
  type Stats = {
    active_count: number;
    active_value: string;
    created_count?: number;
    conversion_rate: number | null;
    recovery_rate: number | null;
    currency: string;
  };
  const stats = async () => ok<Stats>(await t.call('GET', `/checkout/stats?channel_id=${t.ba.id}`));

  it('counts active checkouts and their value in the channel currency', async () => {
    const before = await stats();
    const checkout = await ready(2);
    const during = await stats();
    expect(during.active_count).toBe(before.active_count + 1);
    expect(Number(during.active_value)).toBeGreaterThan(Number(before.active_value));
    expect(during.currency).toBe('BAM');
    expect(during.conversion_rate === null || during.conversion_rate <= 1).toBe(true);
    ok(await t.call('POST', '/checkout/expire', { ids: [checkout.id], reason: 'test' }));
    expect((await stats()).active_count).toBe(before.active_count);

    const inverted = await t.call(
      'GET',
      `/checkout/stats?channel_id=${t.ba.id}&from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z`,
    );
    expect(inverted.status).toBe(422);
  });
});

describe('staff recalculate and metadata (§9.4)', () => {
  it('recalculates on demand and patches public and private metadata', async () => {
    const checkout = await ready(1);
    const forced = ok<Json & { pricing_version: number; prices_calculated_at: string }>(
      await t.call('POST', `/checkout/${checkout.id}/recalculate`, { force: true }),
    );
    expect(forced.prices_calculated_at).not.toBeNull();
    const lazy = ok<{ prices_calculated_at: string }>(
      await t.call('POST', `/checkout/${checkout.id}/recalculate`, {}),
    );
    expect(lazy.prices_calculated_at).toBe(forced.prices_calculated_at);

    const patched = ok<{
      metadata: Json;
      private_metadata: Json;
      version: number;
      lines: { id: string }[];
    }>(
      await t.call('POST', `/checkout/${checkout.id}/metadata`, {
        metadata: { source: 'phone' },
        private_metadata: { 'app.crm': 'lead-7' },
      }),
    );
    expect(patched.metadata).toMatchObject({ source: 'phone' });
    expect(patched.private_metadata).toEqual({ 'app.crm': 'lead-7' });
    const lineId = patched.lines[0]?.id ?? '';
    const stale = await t.call('POST', `/checkout/${checkout.id}/metadata`, {
      metadata: { x: '1' },
      expected_version: patched.version - 1,
    });
    expect(stale.status).toBe(409);
    const onLine = await t.call('POST', `/checkout/${checkout.id}/metadata`, {
      line_id: lineId,
      private_metadata: { a: '1' },
    });
    expect(onLine.status).toBe(422);
    const line = ok<{ lines: { id: string; metadata: Json }[] }>(
      await t.call('POST', `/checkout/${checkout.id}/metadata`, {
        line_id: lineId,
        metadata: { engraving: 'A.K.' },
      }),
    );
    expect(line.lines.find((l) => l.id === lineId)?.metadata).toMatchObject({ engraving: 'A.K.' });
    const events = (await t.app.eventsOf('checkout.metadata_updated')).filter(
      (row) => (row.data as Json)['checkout_id'] === checkout.id,
    );
    expect(events).toHaveLength(2);

    ok(await t.call('POST', '/checkout/expire', { ids: [checkout.id], reason: 'test' }));
    const closed = await t.call('POST', `/checkout/${checkout.id}/recalculate`, {});
    expect(errorCode(closed)).toBe('CHECKOUT_NOT_ACTIVE');
    ok(
      await t.call('POST', `/checkout/${checkout.id}/metadata`, {
        private_metadata: { closed: 'yes' },
      }),
    );
  });
});

describe('checkout.list (§9.4)', () => {
  type Page = {
    items: { id: string; status: string; email: string | null; line_count: number }[];
    page_info: { has_next_page: boolean; end_cursor: string | null };
    total_count?: number;
  };
  const list = async (params: Record<string, string>) =>
    ok<Page>(await t.call('GET', `/checkout?${new URLSearchParams(params).toString()}`));

  it('filters, searches, sorts and pages checkouts', async () => {
    const one = await ready(1);
    const three = await ready(3);
    const expired = await ready(2);
    ok(await t.call('POST', '/checkout/expire', { ids: [expired.id], reason: 'test' }));
    const mine = [one.id, three.id, expired.id];

    const all = await list({ first: '100', include_total: 'true' });
    expect(all.items.map((item) => item.id)).toEqual(expect.arrayContaining(mine));
    expect(all.total_count).toBeGreaterThanOrEqual(3);

    const active = await list({ status: 'active', first: '100' });
    expect(active.items.map((item) => item.id)).not.toContain(expired.id);
    const viaFilter = await list({
      filter: JSON.stringify({ status: { eq: 'expired' } }),
      first: '100',
    });
    expect(viaFilter.items.every((item) => item.status === 'expired')).toBe(true);
    expect(viaFilter.items.map((item) => item.id)).toContain(expired.id);

    const byId = await list({ search: three.id });
    expect(byId.items.map((item) => item.id)).toEqual([three.id]);

    const big = await list({
      filter: JSON.stringify({
        and: [{ line_count: { gte: 1 } }, { status: { eq: 'active' } }],
      }),
      sort: JSON.stringify([{ field: 'line_count', direction: 'desc' }]),
      first: '100',
    });
    const counts = big.items.map((item) => item.line_count);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));

    const newest = JSON.stringify([{ field: 'created_at', direction: 'desc' }]);
    const first = await list({ first: '1', sort: newest });
    expect(first.items).toHaveLength(1);
    expect(first.page_info.has_next_page).toBe(true);
    const second = await list({
      first: '1',
      sort: newest,
      after: first.page_info.end_cursor ?? '',
    });
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);

    const clerk = await t.app.seedKey(['orders:read']);
    const denied = await t.app.call(clerk, 'GET', '/checkout');
    expect(denied.status).toBe(403);
  });
});

describe('channel_checkout_settings (§5.6, §9.4)', () => {
  it('reads and updates the settings with cross-field checks and an event', async () => {
    const path = `/channel-checkout-settings/${t.ba.id}`;
    const before = ok<Json & { version: number }>(await t.call('GET', path));
    expect(before).toMatchObject({ channel_id: t.ba.id, terms_mode: 'none', max_lines: 500 });

    const noVersion = await t.call('PATCH', path, {
      terms_mode: 'checkbox_required',
      terms_version: null,
    });
    expect(noVersion.status).toBe(422);
    const inverted = await t.call('PATCH', path, {
      minimum_order_amount: '50.00',
      maximum_order_amount: '40.00',
    });
    expect(inverted.status).toBe(422);
    const range = await t.call('PATCH', path, { max_lines: 501 });
    expect(range.status).toBe(422);

    const clerk = await t.app.seedKey(['checkouts:read', 'checkouts:write']);
    const denied = await t.app.call(clerk, 'PATCH', path, { abandonment_threshold_minutes: 30 });
    expect(denied.status).toBe(403);

    const updated = ok<Json & { version: number }>(
      await t.call('PATCH', path, {
        abandonment_threshold_minutes: 30,
        minimum_order_amount: '10.5',
        expected_version: before.version,
      }),
    );
    expect(updated).toMatchObject({
      abandonment_threshold_minutes: 30,
      minimum_order_amount: '10.50',
      version: before.version + 1,
    });
    const stale = await t.call('PATCH', path, {
      abandonment_threshold_minutes: 45,
      expected_version: before.version,
    });
    expect(stale.status).toBe(409);
    const events = (await t.app.eventsOf('channel_checkout_settings.updated')).filter(
      (row) => (row.data as Json)['version'] === before.version + 1,
    );
    expect(events).toHaveLength(1);
    ok(
      await t.call('PATCH', path, {
        abandonment_threshold_minutes: 60,
        minimum_order_amount: null,
      }),
    );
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

  it('staff recovery links work until revoked; staff expire checkouts by hand', async () => {
    const checkout = await ready(1);
    const link = ok<{ url: string | null; token: string; expires_at: string }>(
      await t.call('POST', `/checkout/${checkout.id}/recovery-link`, {}),
    );
    expect(new Date(link.expires_at).getTime()).toBeGreaterThan(Date.now());
    const back = ok<Recovered>(await t.sf('/checkout/recover', { token: link.token }));
    expect(back.checkout?.id).toBe(checkout.id);
    const recovered = (await t.app.eventsOf('checkout.recovered')).filter(
      (row) => (row.data as Json)['checkout_id'] === checkout.id,
    );
    expect(recovered[0]?.data).toMatchObject({ source: 'staff_link' });

    ok(await t.call('POST', `/checkout/${checkout.id}/recovery-links/revoke`, {}));
    const revoked = await t.sf('/checkout/recover', { token: link.token });
    expect(errorCode(revoked)).toBe('INVALID_TOKEN');
    const fresh = ok<{ token: string }>(
      await t.call('POST', `/checkout/${checkout.id}/recovery-link`, {}),
    );
    expect(
      ok<Recovered>(await t.sf('/checkout/recover', { token: fresh.token })).checkout?.id,
    ).toBe(checkout.id);

    const result = ok<{ expired: number; skipped: { id: string; reason: string }[] }>(
      await t.call('POST', '/checkout/expire', {
        ids: [checkout.id, checkout.id, 'chk_unknown'],
        reason: 'Duplicate cart',
      }),
    );
    expect(result).toEqual({ expired: 1, skipped: [{ id: 'chk_unknown', reason: 'not_found' }] });
    const again = ok<{ skipped: { reason: string }[] }>(
      await t.call('POST', '/checkout/expire', { ids: [checkout.id], reason: 'Again' }),
    );
    expect(again.skipped).toEqual([{ id: checkout.id, reason: 'not_active' }]);
    const expiredEvents = (await t.app.eventsOf('checkout.expired')).filter(
      (row) => (row.data as Json)['checkout_id'] === checkout.id,
    );
    expect(expiredEvents.map((row) => (row.data as Json)['reason'])).toEqual(['admin']);
    const gone = await t.call('POST', `/checkout/${checkout.id}/recovery-link`, {});
    expect(errorCode(gone)).toBe('CHECKOUT_NOT_ACTIVE');
  });

  it('checkout.completed carries the recovery of a restored checkout', async () => {
    await t.settings({ completion_payment_requirement: 'none' });
    try {
      const checkout = await ready(1);
      const link = ok<{ token: string }>(
        await t.call('POST', `/checkout/${checkout.id}/recovery-link`, {}),
      );
      ok(await t.sf('/checkout/recover', { token: link.token }));
      ok(await t.sf(`/checkout/${checkout.id}/complete`, {}));
      const completed = (await t.app.eventsOf('checkout.completed')).find(
        (row) => (row.data as Json)['checkout_id'] === checkout.id,
      );
      expect(completed?.data).toMatchObject({
        recovered: true,
        recovery_source: 'staff_link',
        recovered_from_checkout_id: null,
      });
      const plain = await ready(1);
      ok(await t.sf(`/checkout/${plain.id}/complete`, {}));
      const normal = (await t.app.eventsOf('checkout.completed')).find(
        (row) => (row.data as Json)['checkout_id'] === plain.id,
      );
      expect(normal?.data).toMatchObject({ recovered: false, recovery_source: null });
    } finally {
      await t.settings({ completion_payment_requirement: 'full_authorization' });
    }
  });

  it('AC-F15-15: a customer checkout opened signed out is copied without email or address', async () => {
    const me = await t.shopper();
    const checkout = await ready(1, me.token);
    const code = `BACK${String(Date.now()).slice(-6)}`;
    const voucher = ok<{ id: string }>(
      await t.call('POST', '/voucher', {
        name: uniqueName('Come back'),
        type: 'entire_order',
        reward_value_type: 'percentage',
        reward_value: '10',
        channel_listings: [{ channel_id: t.ba.id }],
        code,
      }),
      201,
    );
    ok(await t.call('POST', `/voucher/${voucher.id}/activate`));
    ok(await t.sf(`/checkout/${checkout.id}/promo-codes`, { code }, { token: me.token }));
    const token = await tokenOf(checkout.id);
    const copy = ok<Recovered>(await t.sf('/checkout/recover', { token }));
    expect(copy.requires_sign_in_for_full_restore).toBe(true);
    expect(copy.checkout?.id).not.toBe(checkout.id);
    expect(copy.checkout?.email).toBeNull();
    expect(copy.checkout?.lines.map((line) => line.quantity)).toEqual([1]);
    // §8.11: the promo code comes along, re-validated.
    const copied = ok<{ promo_codes: { code: string; status: string }[] }>(
      await t.sf(`/checkout/${copy.checkout?.id ?? ''}`),
    );
    expect(copied.promo_codes).toEqual([expect.objectContaining({ code, status: 'applied' })]);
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

  it('hands the product kind and line metadata to the order (F13.13 gift cards)', async () => {
    const giftType = ok<{ id: string }>(
      await t.call('POST', '/product-type', {
        name: uniqueName('Gift card'),
        has_variants: false,
        kind: 'gift_card',
      }),
      201,
    ).id;
    const card = await t.product('Poklon kartica', '50.00', { product_type: giftType });
    await t.settings({ completion_payment_requirement: 'none' });
    try {
      const refused = await t.sf('/checkout', {
        channel: t.ba.id,
        lines: [
          {
            variant_id: variantOf(card),
            quantity: 1,
            metadata: { gift_card: { recipient_email: 'x' } },
          },
        ],
      });
      expect(errorCode(refused)).toBe('INVALID');
      const recipient = { recipient_email: 'ana@example.com', message: 'Sretan rođendan' };
      const checkout = await t.create({
        email: 'gift@example.com',
        shipping_address: ADDRESS,
        lines: [
          { variant_id: variantOf(tee), quantity: 1 },
          { variant_id: variantOf(card), quantity: 1, metadata: { gift_card: recipient } },
        ],
      });
      ok(await t.sf(`/checkout/${checkout.id}/delivery`, { option_id: courier }));
      const done = ok<Completed>(await t.sf(`/checkout/${checkout.id}/complete`, {}));
      const lines = await t.app.inEnvironment(() =>
        db
          .select({
            kind: schema.orderLine.product_type_kind,
            isGiftCard: schema.orderLine.is_gift_card,
            metadata: schema.orderLine.metadata,
          })
          .from(schema.orderLine)
          .where(sql`${schema.orderLine.order_id} = ${raw('ord', done.order.id)}`)
          .orderBy(schema.orderLine.sort),
      );
      expect(lines).toEqual([
        { kind: 'standard', isGiftCard: false, metadata: {} },
        { kind: 'gift_card', isGiftCard: true, metadata: { gift_card: recipient } },
      ]);

      // order.paid (queued by the worker) issues the card with the recipient from the line.
      await t.app.inEnvironment(async () => {
        await db.execute(
          sql`update sales_order set paid_at = now(), charge_status = 'full', amount_due = 0
            where id = ${raw('ord', done.order.id)}`,
        );
        await db.execute(sql`insert into gift_card_order_work (id, order_id, kind)
          values (${newId()}, ${raw('ord', done.order.id)}, 'paid')`);
      });
      expect(
        await t.app.app.get(DiscountsModule, { strict: false }).giftCardPurchases().tick(),
      ).toBe(1);
      const cards = await t.app.inEnvironment(() =>
        db
          .select({
            source: schema.giftCard.source,
            initial: schema.giftCard.initial_balance_amount,
            recipient: schema.giftCard.recipient_email,
          })
          .from(schema.giftCard)
          .where(sql`${schema.giftCard.source_order_id} = ${raw('ord', done.order.id)}`),
      );
      expect(cards).toEqual([
        { source: 'purchase', initial: '50.0000', recipient: 'ana@example.com' },
      ]);
    } finally {
      await t.settings({ completion_payment_requirement: 'full_authorization' });
    }
  });
});
