import { decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChannelShippingProvider } from '../src/shipping/channel-shipping.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F17.2 shipping methods and simple rates: methods with listings, tiers, postal rules and product
 * exclusions, `delivery.simulate` (AC-F17-04..10), validation, channel currency change (AC-F17-31),
 * events, audit and permissions.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let pl: { uuid: string; id: string };
let eu: { uuid: string; id: string };
let zoneId: string;
let typeId: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Listing = {
  channel_id: string;
  currency: string;
  price: string | null;
  free_above: string | null;
  is_enabled: boolean;
};
type MethodBody = {
  id: string;
  name: string;
  rate_type: string;
  version: number;
  channel_listings: Listing[];
  tiers: {
    id: string;
    min_value: string;
    max_value: string | null;
    price: string;
    basis: string;
  }[];
  postal_rules: { id: string; pattern: string; inclusion: string }[];
  excluded_product_count: number;
  translations: { locale: string; is_outdated: boolean }[];
};
type Simulated = {
  method_id: string;
  offered: boolean;
  reason_code: string | null;
  price: { amount: string; currency: string } | null;
  original_price: { amount: string } | null;
  is_free_by_threshold: boolean;
};
type SimulateBody = {
  no_zone: boolean;
  requires_shipping: boolean;
  zone_ids: string[];
  methods: Simulated[];
  options: Simulated[];
  packing: { actual_weight_grams: string; unit_count: number };
};
type ErrorBody = {
  error?: { code?: string; field?: string };
  errors?: { code: string; field?: string }[];
};
const errorOf = (result: { body: Json }) => {
  const body = result.body as unknown as ErrorBody;
  return (body.errors ?? [body.error]).filter(Boolean)[0] as { code: string; field?: string };
};

let sequence = 0;
const nextName = (prefix: string) => `${prefix} ${String((sequence += 1))} ${String(Date.now())}`;

async function method(extra: Json = {}): Promise<MethodBody> {
  return ok<MethodBody>(
    await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: nextName('Method'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id, price: '13.99' }],
      ...extra,
    }),
    201,
  );
}

/** A product of 1 variant weighing `grams`; returns the product and variant ids. */
async function product(grams: number): Promise<{ product: string; variant: string }> {
  const made = ok<{ id: string; variants: { id: string }[] }>(
    await post('/product', { name: nextName('Item'), product_type: typeId }),
    201,
  );
  const variant = made.variants[0]?.id as string;
  const uuid = decodePublicId('var', variant) as string;
  await app.inEnvironment(() =>
    db.execute(sql`update product_variant set weight_grams = ${grams} where id = ${uuid}::uuid`),
  );
  return { product: made.id, variant };
}

const simulate = async (body: {
  lines: { variant_id: string; quantity: number }[];
  postal_code?: string;
  subtotal?: string;
}): Promise<SimulateBody> =>
  ok<SimulateBody>(
    await post('/delivery/simulate', {
      channel_id: pl.id,
      destination: { country: 'PL', postal_code: body.postal_code ?? '00-950' },
      lines: body.lines,
      ...(body.subtotal === undefined ? {} : { subtotal: body.subtotal }),
    }),
  );

const verdict = (result: SimulateBody, id: string) => {
  const found = result.methods.find((entry) => entry.method_id === id);
  expect(found, `method ${id} in ${JSON.stringify(result.methods)}`).toBeDefined();
  return found as Simulated;
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'shipping-methods' });
  pl = await app.seedChannel('PLM', 'PLN');
  eu = await app.seedChannel('EUM', 'EUR');
  await app.inEnvironment(async () => {
    await db.insert(schema.channelCountry).values([
      { channel_id: pl.uuid, country_code: 'PL' },
      { channel_id: eu.uuid, country_code: 'DE' },
    ]);
  });
  admin = await app.seedKey([
    'shipping:read',
    'shipping:write',
    'shipping:delete',
    'channels:write',
    'translations:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  reader = await app.seedKey(['shipping:read']);
  const zone = ok<{ id: string }>(
    await post('/shipping-zone', {
      name: nextName('Poland'),
      countries: [{ country: 'PL' }],
      channel_ids: [pl.id],
    }),
    201,
  );
  zoneId = zone.id;
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: nextName('Type'), has_variants: false }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('methods, listings and validation', () => {
  it('creates a method with a listing, an audit entry and an outbox event', async () => {
    const made = await method({
      name: 'Courier',
      channel_listings: [{ channel_id: pl.id, price: '13.99', free_above: '199.00' }],
    });
    expect(made.id).toMatch(/^shm_/);
    expect(made.channel_listings).toMatchObject([
      {
        channel_id: pl.id,
        currency: 'PLN',
        price: '13.99',
        free_above: '199.00',
        is_enabled: true,
      },
    ]);
    const audit = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'shipping_method.create'`),
    );
    expect(audit.length).toBeGreaterThan(0);
    expect((await app.eventsOf('shipping.method.created')).length).toBeGreaterThan(0);
    const fetched = ok<MethodBody>(await get(`/shipping-method/${made.id}`));
    expect(fetched.name).toBe('Courier');
    const listed = ok<{ items: MethodBody[] }>(
      await get(
        `/shipping-method?filter=${encodeURIComponent(JSON.stringify({ zone_id: { eq: zoneId } }))}`,
      ),
    );
    expect(listed.items.map((entry) => entry.id)).toContain(made.id);
  });

  it('refuses a listing in a channel the zone is not assigned to (ZONE_NOT_IN_CHANNEL)', async () => {
    const result = await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: nextName('Wrong channel'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: eu.id, price: '5.00' }],
    });
    expect(result.status).toBe(422);
    expect(errorOf(result).code).toBe('ZONE_NOT_IN_CHANNEL');
  });

  it('validates prices, rate types and tiers', async () => {
    const decimals = await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: nextName('Decimals'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id, price: '13.999' }],
    });
    expect(errorOf(decimals).field).toBe('channel_listings[0].price');
    const noPrice = await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: nextName('No price'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id }],
    });
    expect(noPrice.status).toBe(422);
    const carrier = await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: nextName('Carrier'),
      rate_type: 'carrier_calculated',
    });
    expect(carrier.status).toBe(422);
    const weight = await method({
      rate_type: 'weight_based',
      channel_listings: [{ channel_id: pl.id }],
    });
    const overlap = await post(`/shipping-method/${weight.id}/set-tiers`, {
      channel_id: pl.id,
      tiers: [
        { min_value: '0', max_value: '1000', price: '10' },
        { min_value: '500', max_value: '2000', price: '12' },
      ],
    });
    expect(overlap.status).toBe(422);
    expect(errorOf(overlap).code).toBe('TIER_OVERLAP');
    const touching = await post(`/shipping-method/${weight.id}/set-tiers`, {
      channel_id: pl.id,
      tiers: [
        { min_value: '0', max_value: '1000', price: '10' },
        { min_value: '1000', price: '12' },
      ],
    });
    expect(ok<MethodBody>(touching).tiers).toHaveLength(2);
    const flat = await method();
    const noTiers = await post(`/shipping-method/${flat.id}/set-tiers`, {
      channel_id: pl.id,
      tiers: [{ min_value: '0', price: '1' }],
    });
    expect(noTiers.status).toBe(422);
    const badPattern = await post(`/shipping-method/${flat.id}/set-postal-rules`, {
      rules: [{ inclusion: 'exclude', pattern: 're:(a+)+$' }],
    });
    expect(errorOf(badPattern).code).toBe('INVALID_POSTAL_PATTERN');
  });

  it('enforces permissions and versions', async () => {
    const denied = await app.call(reader, 'POST', '/shipping-method', {
      shipping_zone_id: zoneId,
      name: nextName('Denied'),
    });
    expect(denied.status).toBe(403);
    const made = await method();
    const stale = await patch(`/shipping-method/${made.id}`, {
      name: 'Renamed',
      expected_version: made.version + 5,
    });
    expect(stale.status).toBe(409);
    const renamed = ok<MethodBody>(
      await patch(`/shipping-method/${made.id}`, {
        name: 'Renamed',
        expected_version: made.version,
      }),
    );
    expect(renamed.version).toBe(made.version + 1);
    expect((await app.eventsOf('shipping.method.updated')).length).toBeGreaterThan(0);
  });

  it('translates, reorders, deletes and keeps the translation outdated after a rename', async () => {
    const made = await method({ name: 'Original' });
    const translated = ok<MethodBody>(
      await post(`/shipping-method/${made.id}/translate`, { locale: 'bs', name: 'Kurir' }),
    );
    expect(translated.translations).toMatchObject([{ locale: 'bs', is_outdated: false }]);
    const renamed = ok<MethodBody>(await patch(`/shipping-method/${made.id}`, { name: 'Changed' }));
    expect(renamed.translations[0]?.is_outdated).toBe(true);
    const other = await method();
    const all = ok<{ items: MethodBody[] }>(
      await get(
        `/shipping-method?filter=${encodeURIComponent(JSON.stringify({ zone_id: { eq: zoneId } }))}&first=100`,
      ),
    );
    const ids = all.items.map((entry) => entry.id).reverse();
    const reordered = ok<{ method_ids: string[] }>(
      await post('/shipping-method/reorder', { zone_id: zoneId, method_ids: ids }),
    );
    expect(reordered.method_ids).toEqual(ids);
    const partial = await post('/shipping-method/reorder', {
      zone_id: zoneId,
      method_ids: [other.id],
    });
    expect(partial.status).toBe(422);
    const removed = await app.call(admin, 'DELETE', `/shipping-method/${other.id}`);
    expect(ok<{ deleted: boolean }>(removed).deleted).toBe(true);
    expect((await get(`/shipping-method/${other.id}`)).status).toBe(404);
  });
});

describe('delivery.simulate (AC-F17-04..10)', () => {
  it('AC-04: a flat price is free from the free-above threshold', async () => {
    const made = await method({
      channel_listings: [{ channel_id: pl.id, price: '13.99', free_above: '199.00' }],
    });
    const item = await product(500);
    const free = verdict(
      await simulate({ lines: [{ variant_id: item.variant, quantity: 1 }], subtotal: '199.00' }),
      made.id,
    );
    expect(free).toMatchObject({
      offered: true,
      is_free_by_threshold: true,
      price: { amount: '0.00', currency: 'PLN' },
      original_price: { amount: '13.99' },
    });
    const paid = verdict(
      await simulate({ lines: [{ variant_id: item.variant, quantity: 1 }], subtotal: '150.00' }),
      made.id,
    );
    expect(paid).toMatchObject({
      is_free_by_threshold: false,
      price: { amount: '13.99' },
      original_price: null,
    });
  });

  it('AC-05: weight tiers pick the tier of the cart weight', async () => {
    const made = await method({
      rate_type: 'weight_based',
      channel_listings: [{ channel_id: pl.id }],
    });
    ok<MethodBody>(
      await post(`/shipping-method/${made.id}/set-tiers`, {
        channel_id: pl.id,
        tiers: [
          { min_value: '0', max_value: '5000', price: '16.99' },
          { min_value: '5000', max_value: '10000', price: '21.99' },
        ],
      }),
    );
    const item = await product(5000);
    const result = await simulate({ lines: [{ variant_id: item.variant, quantity: 1 }] });
    expect(verdict(result, made.id).price?.amount).toBe('21.99');
    expect(result.packing.actual_weight_grams).toBe('5000.000');
    const heavy = await product(20_000);
    const none = verdict(
      await simulate({ lines: [{ variant_id: heavy.variant, quantity: 1 }] }),
      made.id,
    );
    expect(none).toMatchObject({ offered: false, reason_code: 'NO_TIER' });
  });

  it('AC-06: per item charges the first item and each additional one', async () => {
    const made = await method({
      rate_type: 'per_item',
      channel_listings: [{ channel_id: pl.id, price: '9.99', additional_item: '4.00' }],
    });
    const item = await product(100);
    const result = verdict(
      await simulate({ lines: [{ variant_id: item.variant, quantity: 3 }] }),
      made.id,
    );
    expect(result.price?.amount).toBe('17.99');
  });

  it('AC-07: a table rate prefers the destination with a postal pattern', async () => {
    const made = await method({
      rate_type: 'table',
      rate_config: { dimension: 'weight' },
      channel_listings: [{ channel_id: pl.id }],
    });
    ok<MethodBody>(
      await post(`/shipping-method/${made.id}/set-tiers`, {
        channel_id: pl.id,
        tiers: [
          { min_value: '0', max_value: '10000', destination_country: 'PL', price: '19.99' },
          {
            min_value: '0',
            max_value: '10000',
            destination_country: 'PL',
            destination_postal_pattern: '84-1*',
            price: '39.99',
          },
        ],
      }),
    );
    const item = await product(1000);
    const lines = [{ variant_id: item.variant, quantity: 1 }];
    expect(verdict(await simulate({ lines, postal_code: '84-150' }), made.id).price?.amount).toBe(
      '39.99',
    );
    expect(verdict(await simulate({ lines, postal_code: '00-950' }), made.id).price?.amount).toBe(
      '19.99',
    );
  });

  it('AC-08: an excluded postal code hides the method', async () => {
    const made = await method();
    ok<MethodBody>(
      await post(`/shipping-method/${made.id}/set-postal-rules`, {
        rules: [{ country: 'PL', inclusion: 'exclude', pattern: '84-150' }],
      }),
    );
    const item = await product(100);
    const lines = [{ variant_id: item.variant, quantity: 1 }];
    expect(verdict(await simulate({ lines, postal_code: '84-150' }), made.id)).toMatchObject({
      offered: false,
      reason_code: 'POSTAL_EXCLUDED',
    });
    expect(verdict(await simulate({ lines, postal_code: '84-151' }), made.id).offered).toBe(true);
  });

  it('AC-09: an excluded product hides the method; including it brings it back', async () => {
    const made = await method();
    const item = await product(100);
    const added = ok<{ added: number; excluded_product_count: number }>(
      await post(`/shipping-method/${made.id}/exclude-products`, { product_ids: [item.product] }),
    );
    expect(added).toEqual({ added: 1, excluded_product_count: 1 });
    const lines = [{ variant_id: item.variant, quantity: 1 }];
    expect(verdict(await simulate({ lines }), made.id)).toMatchObject({
      offered: false,
      reason_code: 'PRODUCT_EXCLUDED',
    });
    const again = ok<{ added: number }>(
      await post(`/shipping-method/${made.id}/exclude-products`, { product_ids: [item.product] }),
    );
    expect(again.added).toBe(0);
    ok<{ removed: number }>(
      await post(`/shipping-method/${made.id}/include-products`, { product_ids: [item.product] }),
    );
    expect(verdict(await simulate({ lines }), made.id).offered).toBe(true);
  });

  it('AC-10: order value limits hide the method', async () => {
    const made = await method({
      channel_listings: [
        { channel_id: pl.id, price: '5.00', min_order_value: '100.00', max_order_value: '500.00' },
      ],
    });
    const item = await product(100);
    const lines = [{ variant_id: item.variant, quantity: 1 }];
    expect(verdict(await simulate({ lines, subtotal: '99.99' }), made.id)).toMatchObject({
      offered: false,
      reason_code: 'ORDER_VALUE_TOO_LOW',
    });
    expect(verdict(await simulate({ lines, subtotal: '100.00' }), made.id).offered).toBe(true);
    expect(verdict(await simulate({ lines, subtotal: '500.01' }), made.id).reason_code).toBe(
      'ORDER_VALUE_TOO_HIGH',
    );
  });

  it('reports no zone for a destination outside every zone and inactive methods', async () => {
    const item = await product(100);
    const lines = [{ variant_id: item.variant, quantity: 1 }];
    const abroad = ok<SimulateBody>(
      await post('/delivery/simulate', {
        channel_id: pl.id,
        destination: { country: 'DE', postal_code: '10115' },
        lines,
      }),
    );
    expect(abroad.no_zone).toBe(true);
    const made = await method({ is_active: false });
    expect(verdict(await simulate({ lines }), made.id)).toMatchObject({
      offered: false,
      reason_code: 'METHOD_INACTIVE',
    });
    expect((await simulate({ lines })).options.map((entry) => entry.method_id)).not.toContain(
      made.id,
    );
  });
});

describe('bulk updates, duplicate and channel currency', () => {
  it('adjusts listing prices by a percentage, with a dry run first', async () => {
    const made = await method({ channel_listings: [{ channel_id: pl.id, price: '10.00' }] });
    const dry = ok<{
      results: { method_id: string; before: string; after: string }[];
      dry_run: boolean;
    }>(
      await post('/shipping-method/bulk-update-listings', {
        adjust: {
          channel_id: pl.id,
          zone_id: zoneId,
          method_ids: [made.id],
          field: 'price',
          mode: 'percent',
          value: '10',
        },
        dry_run: true,
      }),
    );
    expect(dry.results).toMatchObject([
      { method_id: made.id, before: '10.00', after: '11.00', ok: true },
    ]);
    expect(
      ok<MethodBody>(await get(`/shipping-method/${made.id}`)).channel_listings[0]?.price,
    ).toBe('10.00');
    ok<unknown>(
      await post('/shipping-method/bulk-update-listings', {
        adjust: {
          channel_id: pl.id,
          method_ids: [made.id],
          field: 'price',
          mode: 'percent',
          value: '10',
        },
      }),
    );
    expect(
      ok<MethodBody>(await get(`/shipping-method/${made.id}`)).channel_listings[0]?.price,
    ).toBe('11.00');
  });

  it('copies methods with their rules when a zone is duplicated', async () => {
    const source = ok<{ id: string }>(
      await post('/shipping-zone', {
        name: nextName('Source'),
        countries: [{ country: 'PL', postal_include: ['00*'] }],
        channel_ids: [pl.id],
      }),
      201,
    );
    const made = ok<MethodBody>(
      await post('/shipping-method', {
        shipping_zone_id: source.id,
        name: 'Copied',
        rate_type: 'flat',
        channel_listings: [{ channel_id: pl.id, price: '7.00' }],
        postal_rules: [{ inclusion: 'exclude', pattern: '00-001' }],
      }),
      201,
    );
    const copy = ok<{ id: string; method_count: number; methods: { name: string }[] }>(
      await post(`/shipping-zone/${source.id}/duplicate`, { name: nextName('Copy') }),
    );
    expect(copy.method_count).toBe(1);
    expect(copy.methods[0]?.name).toBe('Copied');
    const copied = ok<{ items: MethodBody[] }>(
      await get(
        `/shipping-method?filter=${encodeURIComponent(JSON.stringify({ zone_id: { eq: copy.id } }))}`,
      ),
    );
    expect(copied.items[0]?.postal_rules.map((rule) => rule.pattern)).toEqual(['00-001']);
    expect(copied.items[0]?.id).not.toBe(made.id);
  });

  it('AC-31: clearing prices on a currency change disables listings and drops tiers', async () => {
    const channel = await app.seedChannel('CLR', 'PLN');
    await app.inEnvironment(() =>
      db.execute(
        sql`insert into channel_country (channel_id, country_code) values (${channel.uuid}, 'PL') on conflict do nothing`,
      ),
    );
    const clearZone = ok<{ id: string }>(
      await post('/shipping-zone', {
        name: nextName('Clear'),
        countries: [{ country: 'PL', postal_include: ['11*'] }],
        channel_ids: [channel.id],
      }),
      201,
    );
    const flat = ok<MethodBody>(
      await post('/shipping-method', {
        shipping_zone_id: clearZone.id,
        name: 'Flat',
        rate_type: 'flat',
        channel_listings: [{ channel_id: channel.id, price: '13.99', free_above: '100.00' }],
      }),
      201,
    );
    const weight = ok<MethodBody>(
      await post('/shipping-method', {
        shipping_zone_id: clearZone.id,
        name: 'Weight',
        rate_type: 'weight_based',
        channel_listings: [{ channel_id: channel.id }],
        tiers: [{ channel_id: channel.id, min_value: '0', price: '9.99' }],
      }),
      201,
    );
    const row = { id: channel.uuid, environment_id: '' } as never;
    await app.inEnvironment(() =>
      new ChannelShippingProvider().onCurrencyChanged(row, {
        from: 'PLN',
        to: 'EUR',
        strategy: 'clear_prices',
      }),
    );
    const flatAfter = ok<MethodBody>(await get(`/shipping-method/${flat.id}`));
    expect(flatAfter.channel_listings).toMatchObject([
      { currency: 'EUR', price: null, free_above: null, is_enabled: false },
    ]);
    expect(ok<MethodBody>(await get(`/shipping-method/${weight.id}`)).tiers).toEqual([]);
  });

  it('converts listings and price tiers with a rate and rounds to the new currency', async () => {
    const channel = await app.seedChannel('CNV', 'PLN');
    const zoneRow = ok<{ id: string }>(
      await post('/shipping-zone', {
        name: nextName('Convert'),
        countries: [{ country: 'PL', postal_include: ['22*'] }],
        channel_ids: [channel.id],
      }),
      201,
    );
    const flat = ok<MethodBody>(
      await post('/shipping-method', {
        shipping_zone_id: zoneRow.id,
        name: 'Flat',
        rate_type: 'flat',
        channel_listings: [{ channel_id: channel.id, price: '100.00', free_above: '250.00' }],
      }),
      201,
    );
    const priced = ok<MethodBody>(
      await post('/shipping-method', {
        shipping_zone_id: zoneRow.id,
        name: 'Priced',
        rate_type: 'price_based',
        channel_listings: [{ channel_id: channel.id }],
        tiers: [{ channel_id: channel.id, min_value: '0', max_value: '100.00', price: '10.00' }],
      }),
      201,
    );
    await app.inEnvironment(() =>
      new ChannelShippingProvider().onCurrencyChanged({ id: channel.uuid } as never, {
        from: 'PLN',
        to: 'EUR',
        strategy: 'convert_with_rate',
        rate: 0.23,
      }),
    );
    const after = ok<MethodBody>(await get(`/shipping-method/${flat.id}`));
    expect(after.channel_listings[0]).toMatchObject({
      currency: 'EUR',
      price: '23.00',
      free_above: '57.50',
    });
    expect(ok<MethodBody>(await get(`/shipping-method/${priced.id}`)).tiers[0]).toMatchObject({
      max_value: '23.00',
      price: '2.30',
    });
  });
});
