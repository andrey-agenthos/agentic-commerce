import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName } from './support/catalog-app.js';
import {
  ADDRESS,
  errorCode,
  ok,
  problemCodes,
  startCheckoutApp,
  variantOf,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F15.6 delivery selection: `checkout.delivery_options` through the F17 resolver, selecting a
 * zone method and a click & collect point (`checkout.set_delivery`), re-quoting on every
 * recalculation (step 5), DELIVERY_METHOD_REQUIRED / _INVALID and BR-F15-33 (click & collect needs
 * no shipping address).
 */

type Options = {
  requires_shipping: boolean;
  needs_address: boolean;
  options: { id: string; type: string; price: { amount: string } | null; is_selected: boolean }[];
};
type Delivery = {
  kind: string;
  option_id: string;
  name: string;
  price: string;
  is_valid: boolean;
  invalid_reason: string | null;
};

let t: CheckoutTestApp;
let tee: Made;
let warehouseId: string;
let courier: string;

const delivery = (checkout: { delivery?: unknown }) => checkout.delivery as Delivery | null;

beforeAll(async () => {
  t = await startCheckoutApp('checkout-delivery', {}, [
    'shipping:read',
    'shipping:write',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
  ]);
  warehouseId = ok<{ id: string }>(
    await t.call('POST', '/warehouse', {
      name: uniqueName('Banja Luka store'),
      address: {
        street_address_1: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
      opening_hours: {
        regular: Object.fromEntries(
          ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [
            day,
            [{ open: '00:00', close: '23:59' }],
          ]),
        ),
      },
      timezone: 'Europe/Sarajevo',
      click_and_collect_option: 'local_stock',
      pickup_ready_minutes: 60,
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
      channel_listings: [{ channel_id: t.ba.id, price: '7.00', free_above: '200.00' }],
    }),
    201,
  ).id;
  await t.settings({ require_billing_address: 'never' });
  tee = await t.product('Tee', '49.00');
  ok(
    await t.call('POST', '/inventory/adjust', {
      items: [
        {
          variant_id: variantOf(tee),
          warehouse_id: warehouseId,
          set_quantity: 50,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
}, 240_000);
afterAll(() => t.app.stop());

describe('shipping methods (§8.4, §7.4)', () => {
  it('lists, selects, re-quotes, invalidates and clears a zone method', async () => {
    const checkout = await t.create({
      email: 'delivery@example.com',
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    expect(problemCodes(checkout)).toEqual([
      'DELIVERY_METHOD_REQUIRED',
      'SHIPPING_ADDRESS_REQUIRED',
      'TAX_ESTIMATED',
    ]);
    const bare = ok<Options>(await t.sf(`/checkout/${checkout.id}/delivery-options`));
    expect(bare.needs_address).toBe(true);
    expect(bare.options.map((o) => o.id)).toEqual([warehouseId]);

    ok(await t.sf(`/checkout/${checkout.id}/shipping-address`, { address: ADDRESS }));
    const listed = ok<Options>(await t.sf(`/checkout/${checkout.id}/delivery-options`));
    expect(listed.options.map((o) => [o.id, o.price?.amount, o.is_selected])).toEqual([
      [courier, '7.00', false],
      [warehouseId, '0.00', false],
    ]);

    const chosen = ok(await t.sf(`/checkout/${checkout.id}/delivery`, { option_id: courier }));
    expect(delivery(chosen)).toMatchObject({
      kind: 'shipping',
      option_id: courier,
      name: 'Courier',
      price: '7.00',
      is_valid: true,
    });
    expect(chosen.totals.shipping.gross).toBe('7.00');
    expect(chosen.totals.total.gross).toBe('56.00');
    expect(problemCodes(chosen)).toEqual([]);
    expect(chosen.can_complete).toBe(true);
    const marked = ok<Options>(await t.sf(`/checkout/${checkout.id}/delivery-options`));
    expect(marked.options.find((o) => o.id === courier)?.is_selected).toBe(true);

    // Free above 200.00: the re-quote of step 5 follows the cart.
    const big = ok(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: checkout.lines[0]?.id, quantity: 5 }],
      }),
    );
    expect(big.totals.shipping.gross).toBe('0.00');

    // An address outside the zone makes the selection invalid (kept, blocking).
    const moved = ok(
      await t.sf(`/checkout/${checkout.id}/shipping-address`, {
        address: { ...ADDRESS, country: 'HR', city: 'Zagreb', postal_code: '10000' },
      }),
    );
    expect(delivery(moved)).toMatchObject({ option_id: courier, is_valid: false });
    expect(problemCodes(moved)).toContain('DELIVERY_METHOD_INVALID');
    expect(moved.can_complete).toBe(false);

    const cleared = ok(await t.sf(`/checkout/${checkout.id}/delivery/clear`, {}));
    expect(delivery(cleared)).toBeNull();
    expect(problemCodes(cleared)).toContain('DELIVERY_METHOD_REQUIRED');
    expect(cleared.totals.shipping.gross).toBe('0.00');
  });

  it('refuses options that are not offered', async () => {
    const checkout = await t.create({
      email: 'refused@example.com',
      shipping_address: ADDRESS,
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    const unknown = await t.sf(`/checkout/${checkout.id}/delivery`, {
      option_id: 'shm_0F1x7nA2b3C4d5E6f7G8h9',
    });
    expect(errorCode(unknown)).toBe('OPTION_NO_LONGER_AVAILABLE');
  });
});

describe('click & collect (BR-F15-33)', () => {
  it('needs no shipping address and costs nothing', async () => {
    const checkout = await t.create({
      email: 'collect@example.com',
      lines: [{ variant_id: variantOf(tee), quantity: 2 }],
    });
    const collect = ok(await t.sf(`/checkout/${checkout.id}/delivery`, { option_id: warehouseId }));
    expect(delivery(collect)).toMatchObject({ kind: 'click_and_collect', price: '0.00' });
    expect(collect.totals.shipping.gross).toBe('0.00');
    expect(collect.totals.total.gross).toBe('98.00');
    expect(problemCodes(collect)).toEqual([]);
  });
});
