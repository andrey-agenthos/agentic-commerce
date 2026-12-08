import { randomUUID } from 'node:crypto';
import { encodePublicId, type PickupPoint } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { alignToOpeningHours } from '../src/inventory/pickup.js';
import {
  estimateDelivery,
  estimateTransferArrival,
  zonedInstant,
  type WarehouseCalendar,
} from '../src/shipping/calendar.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F10.13 click & collect: AC-F10-39 (a `local_stock` point without enough own stock is listed as
 * unavailable), AC-F10-40 (an `all_warehouses` point without stock is ready after the transfer
 * estimate), AC-F10-36 (private warehouses never appear in `variant.availability_by_store`),
 * `inventory.fulfillable_warehouses` with F17 zones, and the calendar helpers behind `ready_at`.
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let typeId: string;
let sequence = 0;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

const WEEKDAYS = { open: '09:00', close: '17:00' };
const HOURS = {
  regular: { mon: [WEEKDAYS], tue: [WEEKDAYS], wed: [WEEKDAYS], thu: [WEEKDAYS], fri: [WEEKDAYS] },
};
/** Thursday 2026-12-03 10:00 in Warsaw. */
const AT = '2026-12-03T09:00:00.000Z';

const warehouse = async (extra: Json = {}) =>
  ok<{ id: string; name: string }>(
    await post('/warehouse', {
      name: uniqueName('CC WH'),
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
      ...extra,
    }),
    201,
  );
const variant = async () => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `CC-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
  });
  return (ok<{ variants: { id: string }[] }>(made, 201).variants[0] as { id: string }).id;
};
const setStock = async (variantId: string, warehouseId: string, quantity: number) =>
  ok(
    await post('/inventory/adjust', {
      items: [
        {
          variant_id: variantId,
          warehouse_id: warehouseId,
          set_quantity: quantity,
          reason_code: 'count_correction',
        },
      ],
    }),
  );

type Channel = { uuid: string; id: string };
let channelSeq = 0;
async function channelWith(warehouses: { id: string }[]): Promise<Channel> {
  const channel = await app.seedChannel(`CC${String((channelSeq += 1))}`, 'PLN');
  ok(
    await post('/channel-warehouse/assign', {
      channel_id: channel.id,
      warehouse_ids: warehouses.map((w) => w.id),
    }),
  );
  return channel;
}

const pickupPoints = async (
  channel: Channel,
  lines: { variant_id: string; quantity: number }[],
  extra: Json = {},
) =>
  ok<{ items: PickupPoint[] }>(
    await post('/inventory/pickup-points', { channel_id: channel.id, lines, at: AT, ...extra }),
  ).items;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-pickup' });
  admin = await app.seedKey([
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
    'channels:write',
    'shipping:read',
    'shipping:write',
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
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('pickup points (§8.20)', () => {
  it('lists a local_stock point without enough own stock as unavailable (AC-F10-39)', async () => {
    const shop = await warehouse({
      click_and_collect_option: 'local_stock',
      pickup_ready_minutes: 120,
    });
    const dc = await warehouse({ name: uniqueName('DC') });
    const channel = await channelWith([shop, dc]);
    const item = await variant();
    await setStock(item, shop.id, 1);
    await setStock(item, dc.id, 50);

    const two = await pickupPoints(channel, [{ variant_id: item, quantity: 2 }]);
    expect(two).toHaveLength(1);
    expect(two[0]).toMatchObject({
      warehouse: { id: shop.id, click_and_collect_option: 'local_stock' },
      is_available: false,
      ready_at: null,
    });

    // One unit is on the shelf: ready after 120 minutes of preparation, within opening hours.
    const one = await pickupPoints(channel, [{ variant_id: item, quantity: 1 }]);
    expect(one[0]).toMatchObject({
      is_available: true,
      readiness: 'local',
      ready_at: '2026-12-03T11:00:00.000Z',
    });
  });

  it('readies an all_warehouses point without stock after the transfer estimate (AC-F10-40)', async () => {
    const point = await warehouse({
      click_and_collect_option: 'all_warehouses',
      pickup_ready_minutes: 120,
      is_shipping_enabled: false,
    });
    const source = await warehouse({ name: uniqueName('Source') });
    const channel = await channelWith([point, source]);
    const item = await variant();
    await setStock(item, source.id, 5);

    const [found] = await pickupPoints(channel, [{ variant_id: item, quantity: 3 }]);
    // Source ships Fri 12-04 (before the 14:00 cutoff, 1 processing day); +2 business days = Tue
    // 12-08; ready 120 minutes after the day starts, aligned to the 09:00 opening (08:00 UTC).
    expect(found).toMatchObject({
      warehouse: { id: point.id },
      is_available: true,
      readiness: 'transfer',
      ready_at: '2026-12-08T08:00:00.000Z',
    });

    // Asking for more than the channel holds makes it unavailable.
    const [short] = await pickupPoints(channel, [{ variant_id: item, quantity: 6 }]);
    expect(short).toMatchObject({ is_available: false, ready_at: null });

    // With the units on its own shelf, the point is ready like a local_stock point.
    await setStock(item, point.id, 3);
    const [local] = await pickupPoints(channel, [{ variant_id: item, quantity: 3 }]);
    expect(local).toMatchObject({ readiness: 'local', ready_at: '2026-12-03T11:00:00.000Z' });
  });

  it('sorts available points first, then by distance; never lists private or disabled warehouses', async () => {
    const far = await warehouse({
      click_and_collect_option: 'local_stock',
      latitude: 50.06,
      longitude: 19.94,
    });
    const near = await warehouse({
      click_and_collect_option: 'local_stock',
      latitude: 52.23,
      longitude: 21.01,
    });
    const empty = await warehouse({
      click_and_collect_option: 'local_stock',
      latitude: 52.231,
      longitude: 21.011,
    });
    const hidden = await warehouse({ is_private: true });
    const channel = await channelWith([far, empty, near, hidden]);
    const item = await variant();
    await setStock(item, far.id, 2);
    await setStock(item, near.id, 2);
    await setStock(item, hidden.id, 9);

    const points = await pickupPoints(channel, [{ variant_id: item, quantity: 1 }], {
      near: { latitude: 52.2297, longitude: 21.0122 },
    });
    expect(points.map((p) => [p.warehouse.id, p.is_available])).toEqual([
      [near.id, true],
      [far.id, true],
      [empty.id, false],
    ]);
    expect(points[0]?.distance_km).toBeLessThan(1);
    expect(points[1]?.distance_km).toBeGreaterThan(200);
  });
});

describe('fulfillable warehouses (§9.9) with F17 zones', () => {
  it('keeps only warehouses of zones that cover the destination', async () => {
    const pl = await warehouse({ name: uniqueName('PL DC') });
    const de = await warehouse({ name: uniqueName('DE DC') });
    const channel = await channelWith([pl, de]);
    const item = await variant();
    await setStock(item, pl.id, 4);
    await setStock(item, de.id, 1);

    const fulfillable = async (country: string, quantity = 2) =>
      ok<{
        items: { warehouse_id: string; can_fulfill_all: boolean; missing: string[] }[];
        needs_stock: boolean;
      }>(
        await post('/inventory/fulfillable-warehouses', {
          channel_id: channel.id,
          destination: { country },
          lines: [{ variant_id: item, quantity }],
        }),
      );

    // No zone yet: every channel warehouse counts.
    expect((await fulfillable('DE')).items.map((w) => w.warehouse_id)).toEqual([pl.id, de.id]);

    await app.inEnvironment(() =>
      db.insert(schema.channelCountry).values([
        { channel_id: channel.uuid, country_code: 'PL' },
        { channel_id: channel.uuid, country_code: 'DE' },
      ]),
    );
    ok(
      await post('/shipping-zone', {
        name: uniqueName('Poland'),
        countries: [{ country: 'PL' }],
        channel_ids: [channel.id],
        warehouse_ids: [pl.id],
      }),
      201,
    );
    ok(
      await post('/shipping-zone', {
        name: uniqueName('Germany'),
        countries: [{ country: 'DE' }],
        channel_ids: [channel.id],
        warehouse_ids: [de.id],
      }),
      201,
    );
    const germany = await fulfillable('DE');
    expect(germany).toEqual({
      items: [{ warehouse_id: de.id, can_fulfill_all: false, missing: [item] }],
      needs_stock: true,
    });
    expect((await fulfillable('PL')).items).toEqual([
      { warehouse_id: pl.id, can_fulfill_all: true, missing: [] },
    ]);
    expect((await fulfillable('FR')).items).toEqual([]);
  });
});

describe('variant.availability_by_store (Storefront, §9.10)', () => {
  it('shows own stock for local_stock stores, channel stock for all_warehouses, never private ones (AC-F10-36)', async () => {
    const shop = await warehouse({
      click_and_collect_option: 'local_stock',
      pickup_ready_minutes: 30,
    });
    const hub = await warehouse({
      click_and_collect_option: 'all_warehouses',
      pickup_ready_minutes: 60,
    });
    const hidden = await warehouse({ is_private: true });
    const channel = await channelWith([shop, hub, hidden]);
    await app.inEnvironment(() =>
      db
        .update(schema.channel)
        .set({ status: 'active' })
        .where(eq(schema.channel.id, channel.uuid)),
    );
    ok(await patch(`/channel-inventory-settings/${channel.id}`, { stock_display_mode: 'exact' }));
    const item = await variant();
    await setStock(item, hidden.id, 7);

    type Body = {
      items: {
        variant_id: string;
        stores: {
          warehouse: { id: string };
          stock_status: string;
          is_available: boolean;
          quantity_available: number | null;
          ready_in_minutes: number | null;
        }[];
      }[];
    };
    const result = ok<Body>(
      await store(`/variant/availability-by-store?variant_ids=${item}&channel=${channel.id}`),
    );
    const stores = result.items[0]?.stores ?? [];
    expect(stores.map((s) => s.warehouse.id)).toEqual([shop.id, hub.id]);
    expect(stores[0]).toMatchObject({
      stock_status: 'out_of_stock',
      is_available: false,
      ready_in_minutes: null,
    });
    // The private warehouse's 7 units count for the all_warehouses store; it needs a transfer.
    expect(stores[1]).toMatchObject({
      stock_status: 'in_stock',
      is_available: true,
      quantity_available: 7,
    });
    expect(stores[1]?.ready_in_minutes).toBeGreaterThan(60);

    await setStock(item, shop.id, 2);
    const again = ok<Body>(
      await store(`/variant/availability-by-store?variant_ids=${item}&channel=${channel.id}`),
    );
    expect(again.items[0]?.stores[0]).toMatchObject({
      warehouse: { id: shop.id },
      is_available: true,
      quantity_available: 2,
      ready_in_minutes: expect.any(Number) as unknown,
    });
    expect(JSON.stringify(again)).not.toContain(hidden.id);
  });
});

describe('calendar helpers', () => {
  const warsaw: WarehouseCalendar = {
    id: 'wh',
    timezone: 'Europe/Warsaw',
    cutoff: '14:00',
    processingDays: 1,
    businessDays: [1, 2, 3, 4, 5],
    holidays: [],
  };

  it('converts wall clock times across daylight saving changes', () => {
    expect(zonedInstant('2026-12-08', 9 * 60, 'Europe/Warsaw').toISOString()).toBe(
      '2026-12-08T08:00:00.000Z',
    );
    expect(zonedInstant('2026-07-08', 9 * 60, 'Europe/Warsaw').toISOString()).toBe(
      '2026-07-08T07:00:00.000Z',
    );
  });

  it('aligns to the next opening, honouring exceptions and holidays', () => {
    const hours = { ...HOURS, exceptions: [{ date: '2026-12-07', intervals: [] }] };
    // Friday 18:00 → closed until Monday, Monday is an exception (closed), Tuesday is a holiday.
    const aligned = alignToOpeningHours(
      new Date('2026-12-04T17:00:00Z'),
      hours,
      [{ date: '2026-12-08' }],
      'Europe/Warsaw',
    );
    expect(aligned.toISOString()).toBe('2026-12-09T08:00:00.000Z');
    // Inside opening hours nothing moves; without published hours neither.
    const inside = new Date('2026-12-03T10:30:00Z');
    expect(alignToOpeningHours(inside, HOURS, [], 'Europe/Warsaw')).toEqual(inside);
    const late = new Date('2026-12-03T22:00:00Z');
    expect(alignToOpeningHours(late, {}, [], 'Europe/Warsaw')).toEqual(late);
  });

  it('estimates the transfer arrival on the source calendar', () => {
    expect(estimateTransferArrival(warsaw, null, new Date(AT))).toEqual({
      ship_by_date: '2026-12-04',
      arrival_date: '2026-12-08',
      transit_days: 2,
    });
    // After the cutoff the order starts the next business day.
    expect(
      estimateTransferArrival(warsaw, null, new Date('2026-12-03T14:10:00Z')).arrival_date,
    ).toBe('2026-12-09');
    expect(
      estimateDelivery(
        {
          processingDaysOverride: null,
          cutoffOverride: null,
          transitDaysMin: null,
          transitDaysMax: null,
          deliveryWeekdays: [1, 2, 3, 4, 5],
        },
        warsaw,
        new Date(AT),
      ),
    ).toBeNull();
  });
});
