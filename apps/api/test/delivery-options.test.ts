import { randomUUID } from 'node:crypto';
import type { DeliveryOption } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F17.3 delivery options for checkout: AC-F17-23 (nearest free-shipping threshold), AC-F17-32
 * (digital-only cart), the §8.4 resolver (collection points, zone methods, explanations, order),
 * §9.10 quote and validate_selection, and the Storefront estimator.
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let zoneId: string;
let warehouseId: string;
let physicalType: string;
let digitalType: string;
let inpost: string;
let dhl: string;
let premium: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Options = {
  requires_shipping: boolean;
  needs_address: boolean;
  options: DeliveryOption[];
  explanations: { method_id: string | null; code: string }[];
  free_shipping: {
    threshold: { amount: string };
    remaining: { amount: string };
    method_id: string;
    method_name: string;
    is_qualified: boolean;
  } | null;
};

const WEEKDAYS = { open: '09:00', close: '17:00' };
const HOURS = {
  regular: { mon: [WEEKDAYS], tue: [WEEKDAYS], wed: [WEEKDAYS], thu: [WEEKDAYS], fri: [WEEKDAYS] },
};

async function variant(typeId: string, stock?: number): Promise<string> {
  const made = ok<{ variants: { id: string }[] }>(
    await post('/product', {
      product_type: typeId,
      name: uniqueName('Item'),
      variants: [{ sku: `DO-${randomUUID().slice(0, 8)}` }],
    }),
    201,
  );
  const id = (made.variants[0] as { id: string }).id;
  if (stock !== undefined) {
    ok(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: id,
            warehouse_id: warehouseId,
            set_quantity: stock,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
  }
  return id;
}

const method = async (extra: Json) =>
  ok<{ id: string }>(
    await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: uniqueName('Method'),
      rate_type: 'flat',
      ...extra,
    }),
    201,
  ).id;

const options = (body: Json) =>
  post('/delivery/options', {
    channel_id: pl.id,
    destination: { country: 'PL', postal_code: '00-950' },
    at: '2026-12-03T09:00:00.000Z',
    ...body,
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'delivery-options' });
  pl = await app.seedChannel('PLD', 'PLN');
  await app.inEnvironment(async () => {
    await db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid));
    await db.insert(schema.channelCountry).values([{ channel_id: pl.uuid, country_code: 'PL' }]);
  });
  admin = await app.seedKey([
    'shipping:read',
    'shipping:write',
    'checkouts:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  pk = generated.token;

  warehouseId = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Warsaw store'),
      address: {
        street_address_1: 'ul. Prosta 1',
        city: 'Warszawa',
        postal_code: '00-950',
        country: 'PL',
      },
      opening_hours: HOURS,
      timezone: 'Europe/Warsaw',
      fulfillment_cutoff_time: '14:00',
      processing_days: 1,
      business_days: [1, 2, 3, 4, 5],
      click_and_collect_option: 'local_stock',
      pickup_ready_minutes: 120,
    }),
    201,
  ).id;
  ok(await post('/channel-warehouse/assign', { channel_id: pl.id, warehouse_ids: [warehouseId] }));
  zoneId = ok<{ id: string }>(
    await post('/shipping-zone', {
      name: uniqueName('Poland'),
      countries: [{ country: 'PL' }],
      channel_ids: [pl.id],
      warehouse_ids: [warehouseId],
    }),
    201,
  ).id;
  physicalType = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Physical'), has_variants: true }),
    201,
  ).id;
  digitalType = ok<{ id: string }>(
    await post('/product-type', {
      name: uniqueName('Digital'),
      has_variants: true,
      is_shipping_required: false,
    }),
    201,
  ).id;
  inpost = await method({
    name: 'InPost Paczkomat',
    fulfillment_type: 'pickup_point',
    pickup_point_provider: 'inpost',
    pickup_point_types: ['locker'],
    requires_phone: true,
    channel_listings: [{ channel_id: pl.id, price: '13.99', free_above: '199.00' }],
  });
  dhl = await method({
    name: 'DHL Courier',
    channel_listings: [{ channel_id: pl.id, price: '19.99', free_above: '299.00' }],
  });
  premium = await method({
    name: 'Premium Courier',
    channel_listings: [{ channel_id: pl.id, price: '29.99', min_order_value: '500.00' }],
  });
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('delivery.list_options (§8.4)', () => {
  it('a cart with only digital products needs no shipping and gets no options (AC-F17-32)', async () => {
    const ebook = await variant(digitalType);
    const listed = ok<Options>(
      await options({ lines: [{ variant_id: ebook, quantity: 1 }], subtotal: '20.00' }),
    );
    expect(listed).toMatchObject({ requires_shipping: false, options: [], free_shipping: null });

    const estimated = ok<{ requires_shipping: boolean; options: unknown[] }>(
      await store(`/shipping/estimate?lines=${ebook}:1&country=PL&channel=${pl.id}`),
    );
    expect(estimated).toMatchObject({ requires_shipping: false, options: [] });
  });

  it('lists zone methods with prices, unavailable ones with reasons, collection points last', async () => {
    const shirt = await variant(physicalType, 5);
    const listed = ok<Options>(
      await options({ lines: [{ variant_id: shirt, quantity: 1 }], subtotal: '150.00' }),
    );
    expect(listed.requires_shipping).toBe(true);
    expect(
      listed.options.map((o) => [o.id, o.type, o.is_available, o.price?.amount ?? null]),
    ).toEqual([
      [dhl, 'shipping', true, '19.99'],
      [inpost, 'pickup_point', true, '13.99'],
      [warehouseId, 'collection_point', true, '0.00'],
      [premium, 'shipping', false, null],
    ]);
    const premiumOption = listed.options.find((o) => o.id === premium);
    expect(premiumOption?.unavailable_reason).toBe('ORDER_VALUE_TOO_LOW');
    expect(listed.explanations).toEqual([
      { method_id: premium, code: 'ORDER_VALUE_TOO_LOW', details: { minimum: '5000000' } },
    ]);
    expect(listed.options[1]).toMatchObject({
      requires_pickup_point: true,
      pickup_point_provider: 'inpost',
      pickup_point_types: ['locker'],
      requires_phone: true,
    });
    expect(listed.options[2]).toMatchObject({
      warehouse: { id: warehouseId },
      ready_at: '2026-12-03T11:00:00.000Z',
    });

    // Above a threshold the method is free and shows its original price.
    const rich = ok<Options>(
      await options({ lines: [{ variant_id: shirt, quantity: 1 }], subtotal: '250.00' }),
    );
    expect(rich.options.find((o) => o.id === inpost)).toMatchObject({
      price: { amount: '0.00' },
      original_price: { amount: '13.99' },
      is_free_by_threshold: true,
    });
  });

  it('without an address lists only collection points', async () => {
    const shirt = await variant(physicalType, 1);
    const listed = ok<Options>(
      await options({ destination: null, lines: [{ variant_id: shirt, quantity: 2 }] }),
    );
    expect(listed.needs_address).toBe(true);
    expect(listed.options).toEqual([
      expect.objectContaining({
        id: warehouseId,
        type: 'collection_point',
        is_available: false,
        ready_at: null,
      }),
    ]);
  });

  it('explains a destination no zone covers', async () => {
    const shirt = await variant(physicalType, 1);
    const listed = ok<Options>(
      await options({
        destination: { country: 'DE' },
        lines: [{ variant_id: shirt, quantity: 1 }],
      }),
    );
    expect(listed.explanations).toEqual([{ method_id: null, code: 'NO_ZONE', details: null }]);
    expect(listed.options.map((o) => o.type)).toEqual(['collection_point']);
  });
});

describe('free shipping progress (§8.12)', () => {
  it('returns the nearest threshold and what remains (AC-F17-23)', async () => {
    const result = ok<{ free_shipping: Options['free_shipping'] }>(
      await store(`/shipping/free-shipping-threshold?channel=${pl.id}&country=PL&subtotal=150`),
    );
    expect(result.free_shipping).toMatchObject({
      threshold: { amount: '199.00', currency: 'PLN' },
      remaining: { amount: '49.00', currency: 'PLN' },
      method_id: inpost,
      method_name: 'InPost Paczkomat',
      is_qualified: false,
    });
    // Past the first threshold the next one is the target, and the cart already qualifies.
    const past = ok<{ free_shipping: Options['free_shipping'] }>(
      await store(`/shipping/free-shipping-threshold?channel=${pl.id}&subtotal=250`),
    );
    expect(past.free_shipping).toMatchObject({
      threshold: { amount: '299.00' },
      remaining: { amount: '49.00' },
      method_id: dhl,
      is_qualified: true,
    });

    const shirt = await variant(physicalType, 1);
    const listed = ok<Options>(
      await options({ lines: [{ variant_id: shirt, quantity: 1 }], subtotal: '150.00' }),
    );
    expect(listed.free_shipping).toMatchObject({
      threshold: { amount: '199.00' },
      remaining: { amount: '49.00' },
    });
  });
});

describe('quote and validate_selection (§9.10)', () => {
  it('re-quotes an option and refuses one that is no longer offered', async () => {
    const shirt = await variant(physicalType, 2);
    const lines = [{ variant_id: shirt, quantity: 1 }];
    const quoted = ok<{ option: DeliveryOption }>(
      await post('/delivery/quote', {
        channel_id: pl.id,
        destination: { country: 'PL' },
        lines,
        subtotal: '100',
        option_id: dhl,
      }),
    );
    expect(quoted.option).toMatchObject({ id: dhl, price: { amount: '19.99' } });

    const gone = await post('/delivery/quote', {
      channel_id: pl.id,
      destination: { country: 'PL' },
      lines,
      subtotal: '100',
      option_id: premium,
    });
    expect(gone.status).toBe(409);
    expect(errorOf(gone)).toMatchObject({ code: 'OPTION_NO_LONGER_AVAILABLE' });

    // The collection point needs its own stock: 3 units are not on the shelf.
    const pickup = await post('/delivery/quote', {
      channel_id: pl.id,
      lines: [{ variant_id: shirt, quantity: 3 }],
      option_id: warehouseId,
    });
    expect(errorOf(pickup)).toMatchObject({ code: 'OPTION_NO_LONGER_AVAILABLE' });
  });

  it('checks pickup point and phone, then returns the snapshot', async () => {
    const shirt = await variant(physicalType, 2);
    const select = (extra: Json) =>
      post('/delivery/validate-selection', {
        channel_id: pl.id,
        destination: { country: 'PL', postal_code: '00-950' },
        lines: [{ variant_id: shirt, quantity: 1 }],
        subtotal: '100',
        at: '2026-12-03T09:00:00.000Z',
        ...extra,
      });

    // F17.9: the point comes from the pickup_point cache.
    await app.inEnvironment(() =>
      db.insert(schema.pickupPoint).values({
        environment_id: app.env.id,
        provider: 'inpost',
        external_id: 'WAW23M',
        name: 'Paczkomat WAW23M',
        type: 'locker',
        address: {
          street_address_1: 'Marszałkowska 1',
          city: 'Warszawa',
          postal_code: '00-950',
          country: 'PL',
        },
        latitude: '52.229700',
        longitude: '21.012200',
        is_24_7: true,
      }),
    );
    expect(errorOf(await select({ option_id: inpost }))).toMatchObject({
      code: 'PICKUP_POINT_REQUIRED',
      field: 'pickup_point_id',
    });
    expect(
      errorOf(await select({ option_id: inpost, pickup_point_id: 'dpd:WAW1', phone: '+48' })),
    ).toMatchObject({ code: 'PICKUP_POINT_INCOMPATIBLE' });
    expect(
      errorOf(await select({ option_id: inpost, pickup_point_id: 'inpost:WAW23M' })),
    ).toMatchObject({ code: 'PHONE_REQUIRED', field: 'phone' });

    const chosen = ok<{ snapshot: Json }>(
      await select({
        option_id: inpost,
        pickup_point_id: 'inpost:WAW23M',
        phone: '+48 600 100 200',
      }),
    );
    expect(chosen.snapshot).toMatchObject({
      delivery_type: 'pickup_point',
      shipping_method_id: inpost,
      pickup_warehouse_id: null,
      pickup_point_provider: 'inpost',
      pickup_point_external_id: 'WAW23M',
      price_amount: '13.99',
      currency: 'PLN',
    });

    const collect = ok<{ snapshot: Json }>(await select({ option_id: warehouseId }));
    expect(collect.snapshot).toMatchObject({
      delivery_type: 'collection_point',
      pickup_warehouse_id: warehouseId,
      shipping_method_id: null,
      price_amount: '0.00',
      ready_at: '2026-12-03T11:00:00.000Z',
    });
  });
});

describe('shipping.estimate (Storefront)', () => {
  it('lists only available shipping options, without collection points or explanations', async () => {
    const shirt = await variant(physicalType, 3);
    const estimated = ok<{ options: DeliveryOption[]; free_shipping: Json | null }>(
      await store(
        `/shipping/estimate?lines=${encodeURIComponent(`${shirt}:2`)}&country=pl&postal_code=00-950&subtotal=150&channel=${pl.id}`,
      ),
    );
    expect(estimated.options.map((o) => o.id)).toEqual([dhl, inpost]);
    expect(estimated.options.every((o) => o.is_available)).toBe(true);
    expect(estimated.free_shipping).toMatchObject({ remaining: { amount: '49.00' } });
    expect(JSON.stringify(estimated)).not.toContain('explanations');

    const bad = await store(`/shipping/estimate?lines=nope:1&country=PL&channel=${pl.id}`);
    expect(bad.status).toBe(404);
  });

  it('refuses a method when no warehouse of the zone can ship (check 8)', async () => {
    const zone = ok<{ id: string }>(
      await post('/shipping-zone', {
        name: uniqueName('Croatia'),
        countries: [{ country: 'HR' }],
        channel_ids: [pl.id],
      }),
      201,
    ).id;
    await app.inEnvironment(() =>
      db.execute(sql`insert into channel_country (channel_id, country_code)
        values (${pl.uuid}::uuid, 'HR') on conflict do nothing`),
    );
    const courier = ok<{ id: string }>(
      await post('/shipping-method', {
        shipping_zone_id: zone,
        name: uniqueName('HR courier'),
        rate_type: 'flat',
        channel_listings: [{ channel_id: pl.id, price: '9.99' }],
      }),
      201,
    ).id;
    const shirt = await variant(physicalType, 3);
    const listed = ok<Options>(
      await options({
        destination: { country: 'HR' },
        lines: [{ variant_id: shirt, quantity: 1 }],
      }),
    );
    expect(listed.options.find((o) => o.id === courier)).toMatchObject({
      is_available: false,
      unavailable_reason: 'NO_WAREHOUSE_CAN_SHIP',
    });
  });
});

describe('promised delivery dates (F17.4, §8.9)', () => {
  it('estimates from the source warehouse calendar in options and simulate (AC-F17-18)', async () => {
    const timed = await method({
      name: uniqueName('Timed courier'),
      transit_days_min: 1,
      transit_days_max: 2,
      delivery_weekdays: [1, 2, 3, 4, 5, 6],
      channel_listings: [{ channel_id: pl.id, price: '15.00' }],
    });
    const shirt = await variant(physicalType, 4);
    // Thursday 2026-12-03 15:10 in Warsaw, after the 14:00 cutoff.
    const at = '2026-12-03T14:10:00.000Z';
    const expected = {
      ship_by_date: '2026-12-07',
      min_date: '2026-12-08',
      max_date: '2026-12-09',
      processing_days: 1,
      transit_days_min: 1,
      transit_days_max: 2,
      source_warehouse_id: warehouseId,
      cutoff_applied: true,
      timezone: 'Europe/Warsaw',
    };
    const listed = ok<Options>(
      await options({ at, lines: [{ variant_id: shirt, quantity: 1 }], subtotal: '100' }),
    );
    expect(listed.options.find((o) => o.id === timed)?.estimate).toEqual(expected);
    // Methods without transit data promise no date (BR-F17-33).
    expect(listed.options.find((o) => o.id === dhl)?.estimate).toBeNull();

    const simulated = ok<{ methods: { method_id: string; estimate: unknown }[] }>(
      await post('/delivery/simulate', {
        channel_id: pl.id,
        destination: { country: 'PL' },
        lines: [{ variant_id: shirt, quantity: 1 }],
        subtotal: '100',
        at,
      }),
    );
    expect(simulated.methods.find((m) => m.method_id === timed)?.estimate).toEqual(expected);
  });
});
