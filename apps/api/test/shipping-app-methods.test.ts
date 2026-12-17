import { randomUUID } from 'node:crypto';
import { encodePublicId, type DeliveryOption } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ShippingAppAnswer, ShippingAppExtensions } from '../src/shipping/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F17.6 external app methods and the filter webhook (§8.4 C/D) against a fake extension client:
 * app methods as `external` options (AC-F17-16), validation and the fail-open cache (BR-F17-26),
 * the filter that only removes (AC-F17-17, BR-F17-27) and `external_app` method validation.
 */

const APP = randomUUID();
const OTHER_APP = randomUUID();

type Methods = Record<string, unknown>[];
const fake = {
  methods: [] as Methods,
  fail: false,
  excluded: [] as { id: string; reason?: string }[],
  filterFails: false,
  listCalls: [] as Record<string, unknown>[],
  filterCalls: [] as { purpose: string; data: Record<string, unknown> }[],
};

const extensions: ShippingAppExtensions = {
  listMethods(data) {
    fake.listCalls.push(data);
    const answer: ShippingAppAnswer<never> = { ok: false, appId: APP, reason: 'timeout' };
    return Promise.resolve(
      fake.fail ? [answer] : [{ ok: true, appId: APP, value: fake.methods as never }],
    );
  },
  filterMethods(purpose, data) {
    fake.filterCalls.push({ purpose, data });
    return Promise.resolve(
      fake.filterFails
        ? [{ ok: false, appId: OTHER_APP, reason: 'invalid_response' }]
        : [{ ok: true, appId: OTHER_APP, value: { excluded: fake.excluded } }],
    );
  },
};

let app: CatalogApp;
let admin: string;
let pl: { uuid: string; id: string };
let zoneId: string;
let item: string;
let courier: string;
let gate: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Options = {
  options: DeliveryOption[];
  explanations: { method_id: string | null; code: string; details: Json | null }[];
};

const checkout = randomUUID();
const list = async (subtotal = '150.00', checkoutId?: string) =>
  ok<Options>(
    await post('/delivery/options', {
      channel_id: pl.id,
      destination: { country: 'PL', postal_code: '00-001' },
      lines: [{ variant_id: item, quantity: 1 }],
      subtotal,
      ...(checkoutId ? { checkout_id: encodePublicId('chk', checkoutId) } : {}),
      at: '2026-12-03T09:00:00.000Z',
    }),
  );

const appMethod = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Same-day ${id}`,
  amount: '19.90',
  currency: 'PLN',
  min_delivery_days: 0,
  max_delivery_days: 1,
  ...extra,
});
const optionId = (id: string) => `app:${encodePublicId('app', APP)}:${id}`;

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'shipping-app-methods',
    kind: 'staging',
    shipping: { appMethods: extensions },
  });
  pl = await app.seedChannel('PLA', 'PLN');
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
  ]);
  const warehouseId = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Warsaw DC'),
      address: {
        street_address_1: 'ul. Prosta 1',
        city: 'Warszawa',
        postal_code: '00-950',
        country: 'PL',
      },
      timezone: 'Europe/Warsaw',
      processing_days: 1,
      business_days: [1, 2, 3, 4, 5],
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
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Physical'), has_variants: true }),
    201,
  ).id;
  const made = ok<{ variants: { id: string }[] }>(
    await post('/product', {
      product_type: type,
      name: uniqueName('Item'),
      variants: [{ sku: `AM-${randomUUID().slice(0, 8)}` }],
    }),
    201,
  );
  item = (made.variants[0] as { id: string }).id;
  ok(
    await post('/inventory/adjust', {
      items: [
        {
          variant_id: item,
          warehouse_id: warehouseId,
          set_quantity: 50,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
  courier = ok<{ id: string }>(
    await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: 'Courier',
      fulfillment_type: 'ship_to_address',
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id, price: '15.00', is_enabled: true }],
    }),
    201,
  ).id;
  // The app's gate in the zone: its methods are offered only while it is eligible.
  gate = ok<{ id: string }>(
    await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: 'Same-day (app)',
      fulfillment_type: 'ship_to_address',
      rate_type: 'external_app',
      external_app_id: encodePublicId('app', APP),
      rate_config: { cache_ttl_seconds: 300 },
      channel_listings: [{ channel_id: pl.id, is_enabled: true, max_order_value: '1000.00' }],
    }),
    201,
  ).id;
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('external app methods (AC-F17-16)', () => {
  it('lists the app methods as external options next to the zone methods', async () => {
    fake.methods = [appMethod('sd'), appMethod('eve', { amount: '9.5' })];
    const listed = await list('150.00', checkout);
    const sd = listed.options.find((o) => o.id === optionId('sd'));
    expect(sd).toMatchObject({
      type: 'external',
      name: 'Same-day sd',
      price: { amount: '19.90', currency: 'PLN' },
      is_available: true,
    });
    expect(sd?.estimate).not.toBeNull();
    expect(listed.options.find((o) => o.id === optionId('eve'))?.price?.amount).toBe('9.50');
    expect(listed.options.some((o) => o.id === courier)).toBe(true);
    // The gate method itself is not an option.
    expect(listed.options.some((o) => o.id === gate)).toBe(false);
    const payload = fake.listCalls.at(-1) as { checkout: Json; zones: Json[]; purpose: string };
    expect(payload.purpose).toBe('checkout');
    expect(payload.checkout).toMatchObject({
      id: encodePublicId('chk', checkout),
      channel: pl.id,
      currency: 'PLN',
      subtotal: '150.00',
      lines: [{ variant_id: item, quantity: 1 }],
    });
    expect(payload.zones).toEqual([expect.objectContaining({ id: zoneId })]);
  });

  it('drops entries in another currency, with a negative amount or an unknown tax class', async () => {
    fake.methods = [
      appMethod('eur', { currency: 'EUR' }),
      appMethod('neg', { amount: '-1.00' }),
      appMethod('tax', { tax_class_id: encodePublicId('txc', randomUUID()) }),
      appMethod('fine'),
    ];
    const listed = await list('150.00', checkout);
    const ids = listed.options.filter((o) => o.type === 'external').map((o) => o.id);
    expect(ids).toEqual([optionId('fine')]);
  });

  it('answers the cached response when the app fails, and nothing without one', async () => {
    fake.methods = [appMethod('cached')];
    await list('150.00', checkout);
    fake.fail = true;
    const cached = await list('150.00', checkout);
    expect(cached.options.some((o) => o.id === optionId('cached'))).toBe(true);
    const fresh = await list('150.00', randomUUID());
    expect(fresh.options.some((o) => o.type === 'external')).toBe(false);
    fake.fail = false;
  });

  it('offers no app method while its gate method is not eligible', async () => {
    fake.methods = [appMethod('sd')];
    const listed = await list('2000.00', checkout);
    expect(listed.options.some((o) => o.type === 'external')).toBe(false);
    expect(listed.explanations).toContainEqual(
      expect.objectContaining({ method_id: gate, code: 'ORDER_VALUE_TOO_HIGH' }),
    );
  });

  it('quotes an app option by its id', async () => {
    fake.methods = [appMethod('sd')];
    const quoted = ok<{ option: DeliveryOption }>(
      await post('/delivery/quote', {
        option_id: optionId('sd'),
        channel_id: pl.id,
        destination: { country: 'PL', postal_code: '00-001' },
        lines: [{ variant_id: item, quantity: 1 }],
        subtotal: '150.00',
        checkout_id: encodePublicId('chk', checkout),
      }),
    );
    expect(quoted.option.type).toBe('external');
  });
});

describe('filter webhook (AC-F17-17)', () => {
  it('removes the options the app excludes, with its reason', async () => {
    fake.methods = [appMethod('sd')];
    fake.excluded = [{ id: courier, reason: 'No couriers to this island' }, { id: 'unknown' }];
    const listed = await list('150.00', checkout);
    const removed = listed.options.find((o) => o.id === courier);
    expect(removed).toMatchObject({ is_available: false, unavailable_reason: 'FILTERED_BY_APP' });
    expect(listed.explanations).toContainEqual({
      method_id: courier,
      code: 'FILTERED_BY_APP',
      details: { reason: 'No couriers to this island', app_id: encodePublicId('app', OTHER_APP) },
    });
    expect(listed.options.find((o) => o.id === optionId('sd'))?.is_available).toBe(true);
    const sent = fake.filterCalls.at(-1);
    expect(sent?.purpose).toBe('checkout');
    expect((sent?.data['options'] as { id: string }[]).map((o) => o.id)).toContain(courier);
    fake.excluded = [];
  });

  it('filters nothing when the app fails (fail-open)', async () => {
    fake.filterFails = true;
    fake.excluded = [{ id: courier }];
    const listed = await list('150.00', checkout);
    expect(listed.options.find((o) => o.id === courier)?.is_available).toBe(true);
    fake.filterFails = false;
    fake.excluded = [];
  });
});

describe('external_app method validation', () => {
  it('requires the app iff the rate type is external_app', async () => {
    const missing = await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: 'No app',
      fulfillment_type: 'ship_to_address',
      rate_type: 'external_app',
    });
    expect(missing.status).toBe(422);
    expect(errorOf(missing)).toMatchObject({ field: 'external_app_id' });
    const stray = await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: 'Stray app',
      fulfillment_type: 'ship_to_address',
      rate_type: 'flat',
      external_app_id: encodePublicId('app', APP),
    });
    expect(stray.status).toBe(422);
    expect(errorOf(stray)).toMatchObject({ field: 'external_app_id' });
    const badConfig = await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: 'Bad config',
      fulfillment_type: 'ship_to_address',
      rate_type: 'external_app',
      external_app_id: encodePublicId('app', APP),
      rate_config: { markup_percent: '10' },
    });
    expect(badConfig.status).toBe(422);
    expect(errorOf(badConfig)).toMatchObject({ field: 'rate_config.markup_percent' });
  });

  it('presents the app as its public id and drops it when the rate type changes', async () => {
    const shown = ok<{ external_app_id: string | null; version: number }>(
      await app.call(admin, 'GET', `/shipping-method/${gate}`),
    );
    expect(shown.external_app_id).toBe(encodePublicId('app', APP));
    const changed = ok<{ external_app_id: string | null; rate_type: string }>(
      await app.call(admin, 'PATCH', `/shipping-method/${gate}`, {
        rate_type: 'flat',
        rate_config: {},
      }),
    );
    expect(changed).toMatchObject({ rate_type: 'flat', external_app_id: null });
  });
});
