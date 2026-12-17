import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName } from './support/catalog-app.js';
import {
  ADDRESS,
  ok,
  raw,
  startCheckoutApp,
  variantOf,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F15.7 F10 reservations: no reservation for an anonymous cart (AC-F15-01), reservations once an
 * email is known (AC-F15-02), stock problems mapped 1:1 (AC-F15-07), re-sync on line changes,
 * touch extends, a merged cart gives its units back.
 */

let t: CheckoutTestApp;
let tee: Made;
let mug: Made;
let warehouseId: string;

const reservations = (checkoutId: string) =>
  t.app.inEnvironment(() =>
    db
      .select({
        variant_id: schema.stockReservation.variant_id,
        quantity: schema.stockReservation.quantity,
      })
      .from(schema.stockReservation)
      .where(sql`${schema.stockReservation.checkout_id} = ${raw('chk', checkoutId)}`),
  );

async function stock(made: Made, quantity: number) {
  ok(
    await t.call('POST', '/inventory/adjust', {
      items: [
        {
          variant_id: variantOf(made),
          warehouse_id: warehouseId,
          set_quantity: quantity,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
}

beforeAll(async () => {
  t = await startCheckoutApp('checkout-stock', {}, [
    'shipping:read',
    'shipping:write',
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
  ]);
  warehouseId = ok<{ id: string }>(
    await t.call('POST', '/warehouse', {
      name: uniqueName('Sarajevo'),
      address: {
        street_address_1: 'Ferhadija 1',
        city: 'Sarajevo',
        postal_code: '71000',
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
  ok(
    await t.call('POST', '/shipping-zone', {
      name: uniqueName('Bosnia and Herzegovina'),
      countries: [{ country: 'BA' }],
      channel_ids: [t.ba.id],
      warehouse_ids: [warehouseId],
    }),
    201,
  );
  ok(
    await t.call('PATCH', `/channel-inventory-settings/${t.ba.id}`, {
      reservation_enabled: true,
      reservation_authenticated_enabled: true,
      reservation_ttl_minutes: 20,
    }),
  );
  tee = await t.product('Tee', '49.00');
  mug = await t.product('Mug', '12.00');
  await stock(tee, 10);
  await stock(mug, 1);
}, 240_000);
afterAll(() => t.app.stop());

describe('reservations (§8.5)', () => {
  it('reserves once the checkout has an email and re-syncs on line changes', async () => {
    const checkout = await t.create({ lines: [{ variant_id: variantOf(tee), quantity: 2 }] });
    expect(await reservations(checkout.id)).toEqual([]);

    ok(await t.sf(`/checkout/${checkout.id}/email`, { email: 'stock@example.com' }));
    expect(await reservations(checkout.id)).toEqual([
      { variant_id: raw('var', variantOf(tee)), quantity: 2 },
    ]);

    ok(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: checkout.lines[0]?.id, quantity: 3 }],
      }),
    );
    expect(await reservations(checkout.id)).toEqual([
      { variant_id: raw('var', variantOf(tee)), quantity: 3 },
    ]);

    // A touch after the throttle window extends the reservations and reports their expiry.
    await t.app.inEnvironment(() =>
      db
        .update(schema.checkout)
        .set({ last_activity_at: new Date(Date.now() - 5 * 60_000) })
        .where(sql`${schema.checkout.id} = ${raw('chk', checkout.id)}`),
    );
    const touched = ok<{ reservation_expires_at: string | null }>(
      await t.sf(`/checkout/${checkout.id}/touch`, {}),
    );
    expect(touched.reservation_expires_at).not.toBeNull();

    ok(
      await t.sf(`/checkout/${checkout.id}/lines/delete`, {
        line_ids: [checkout.lines[0]?.id],
      }),
    );
    expect(await reservations(checkout.id)).toEqual([]);
  });

  it('reports INSUFFICIENT_STOCK with the available quantity (AC-F15-07)', async () => {
    const checkout = await t.create({
      email: 'short@example.com',
      shipping_address: ADDRESS,
      lines: [{ variant_id: variantOf(mug), quantity: 3 }],
    });
    const problem = checkout.problems.find((p) => p.code === 'INSUFFICIENT_STOCK');
    expect(problem).toMatchObject({
      severity: 'blocking',
      details: { required_quantity: 3, available_quantity: 1 },
    });
    expect(checkout.can_complete).toBe(false);

    const fixed = ok(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: checkout.lines[0]?.id, quantity: 1 }],
      }),
    );
    expect(fixed.problems.map((p) => p.code)).not.toContain('INSUFFICIENT_STOCK');
    expect(await reservations(checkout.id)).toEqual([
      { variant_id: raw('var', variantOf(mug)), quantity: 1 },
    ]);

    // Another shopper now finds the last mug held.
    const other = await t.create({
      email: 'late@example.com',
      lines: [{ variant_id: variantOf(mug), quantity: 1 }],
    });
    expect(other.problems.find((p) => p.code === 'INSUFFICIENT_STOCK')?.details).toMatchObject({
      available_quantity: 0,
    });
  });

  it('gives back the units of a cart merged on sign-in (§8.10)', async () => {
    const me = await t.shopper();
    const previous = await t.create(
      { lines: [{ variant_id: variantOf(tee), quantity: 1 }] },
      me.token,
    );
    expect(await reservations(previous.id)).toHaveLength(1);
    const guest = await t.create({ lines: [{ variant_id: variantOf(tee), quantity: 1 }] });
    ok(await t.sf(`/checkout/${guest.id}/customer`, {}, { token: me.token }));
    expect(await reservations(previous.id)).toEqual([]);
    expect(await reservations(guest.id)).toEqual([
      { variant_id: raw('var', variantOf(tee)), quantity: 2 },
    ]);
  });
});
