import { randomUUID } from 'node:crypto';
import {
  decodePublicId,
  encodePublicId,
  type Availability,
  type Reservation,
  type StockProblem,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepEnvironment } from '../src/inventory/reservations.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.6 reservations: AC-F10-06 (TTL, expired holds ignored at once), AC-F10-07 (no oversell under
 * 100 concurrent checkouts, atomic and locking paths), AC-F10-14 (backorder headroom), BR-F10-22
 * (who reserves), BR-F10-25 (own holds), the idempotent re-sync, refresh, release, the sweeper and
 * the releases of BR-F10-04/10/12.
 */

let app: CatalogApp;
let admin: string;
let typeId: string;
let sequence = 0;

const post = (url: string, body: Json = {}, token = admin) => app.call(token, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const sql_ = <T extends Record<string, unknown>>(text: ReturnType<typeof sql>) =>
  app.inEnvironment(() => db.execute<T>(text));

const HOURS = { regular: { mon: [{ open: '09:00', close: '17:00' }] } };
const warehouse = async (extra: Json = {}) =>
  ok<{ id: string; name: string }>(
    await post('/warehouse', {
      name: uniqueName('Res WH'),
      address: {
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
      opening_hours: HOURS,
      ...extra,
    }),
    201,
  );
const variant = async () => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `RS-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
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
/** A fresh channel with reservations on and its warehouses in this order. */
async function channelWith(warehouses: { id: string }[], settings: Json = {}): Promise<Channel> {
  const channel = await app.seedChannel(`RS${String((channelSeq += 1))}`, 'BAM');
  ok(
    await post('/channel-warehouse/assign', {
      channel_id: channel.id,
      warehouse_ids: warehouses.map((w) => w.id),
    }),
  );
  ok(
    await patch(`/channel-inventory-settings/${channel.id}`, {
      reservation_enabled: true,
      reservation_ttl_minutes: 20,
      ...settings,
    }),
  );
  return channel;
}

const checkoutId = () => encodePublicId('chk', randomUUID());
const lineId = () => encodePublicId('chl', randomUUID());
type Line = { line_id: string; variant_id: string; quantity: number; parent_line_id?: string };
type Outcome = {
  problems: StockProblem[];
  reservation_expires_at: string | null;
  reservations: Reservation[];
};
const reserve = async (channel: Channel, checkout: string, lines: Line[], extra: Json = {}) =>
  ok<Outcome>(
    await post('/inventory/reserve-checkout', {
      checkout_id: checkout,
      channel_id: channel.id,
      has_email: true,
      lines,
      ...extra,
    }),
  );
const check = async (channel: Channel, checkout: string | undefined, lines: Line[]) =>
  ok<{ problems: StockProblem[] }>(
    await post('/inventory/check-lines', {
      ...(checkout ? { checkout_id: checkout } : {}),
      channel_id: channel.id,
      lines,
    }),
  ).problems;
const availability = async (channel: Channel, variantId: string) =>
  (
    ok<{ items: Availability[] }>(
      await post('/inventory/availability', { variant_ids: [variantId], channel_id: channel.id }),
    ).items[0] as Availability
  ).quantity;

/** Cached `quantity_reserved` and the Σ of reservation rows per stock row of a variant. */
async function reservedOf(variantId: string) {
  const rows = await sql_<{ warehouse_id: string; cached: number; rows: number }>(sql`
    select s.warehouse_id, s.quantity_reserved as cached,
      coalesce((select sum(quantity)::int from stock_reservation r where r.stock_id = s.id), 0) as rows
    from stock s where s.variant_id = ${decodePublicId('var', variantId)}::uuid`);
  return rows.rows.map((row) => ({
    warehouse: encodePublicId('wh', row.warehouse_id),
    cached: row.cached,
    rows: row.rows,
  }));
}
const totalReserved = async (variantId: string) =>
  (await reservedOf(variantId)).reduce((sum, row) => sum + row.cached, 0);

/** Moves the reservations of a checkout into the past, as if the TTL had run out. */
const expire = (checkout: string) =>
  sql_(sql`update stock_reservation set expires_at = now() - interval '1 minute',
    updated_at = now() - interval '21 minutes'
    where checkout_id = ${decodePublicId('chk', checkout)}::uuid`);

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-reservations' });
  admin = await app.seedKey([
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
    'channels:read',
    'channels:write',
    'checkouts:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('inventory.reserve_checkout (§8.4)', () => {
  it('holds stock for one checkout and lets others see it gone until the TTL runs out (AC-F10-06)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a]);
    const v = await variant();
    await setStock(v, a.id, 2);

    const first = checkoutId();
    const held = await reserve(channel, first, [{ line_id: lineId(), variant_id: v, quantity: 2 }]);
    expect(held.problems).toEqual([]);
    expect(held.reservations).toHaveLength(1);
    expect(held.reservations[0]).toMatchObject({ quantity: 2, warehouse_id: a.id });
    expect(held.reservation_expires_at).not.toBeNull();
    const ttl = new Date(held.reservation_expires_at as string).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(19 * 60_000);
    expect(ttl).toBeLessThanOrEqual(20 * 60_000 + 1000);
    expect(await reservedOf(v)).toEqual([{ warehouse: a.id, cached: 2, rows: 2 }]);
    expect(await availability(channel, v)).toBe(0);

    const second = checkoutId();
    const secondLine = { line_id: lineId(), variant_id: v, quantity: 1 };
    const refused = await reserve(channel, second, [secondLine]);
    expect(refused.problems).toEqual([
      {
        code: 'INSUFFICIENT_STOCK',
        variant_id: v,
        required: 1,
        available: 0,
        line_ids: [secondLine.line_id],
      },
    ]);
    expect(refused.reservations).toEqual([]);
    expect(await check(channel, second, [secondLine])).toHaveLength(1);
    // BR-F10-25: the first checkout's own holds do not count against it.
    expect(await check(channel, first, [{ ...secondLine, quantity: 2 }])).toEqual([]);

    // 20 minutes without activity: ignored at once, even before the sweeper ran (BR-F10-26).
    await expire(first);
    expect(await availability(channel, v)).toBe(2);
    expect(await check(channel, second, [secondLine])).toEqual([]);
    const later = await reserve(channel, second, [secondLine]);
    expect(later.problems).toEqual([]);
    expect(later.reservations[0]).toMatchObject({ quantity: 1 });
    // The cache still counts the expired hold until the sweeper removes it.
    expect(await totalReserved(v)).toBe(3);
    expect(await app.inEnvironment(() => sweepEnvironment())).toBeGreaterThanOrEqual(1);
    expect(await reservedOf(v)).toEqual([{ warehouse: a.id, cached: 1, rows: 1 }]);
  });

  it('never oversells under 100 concurrent checkouts (AC-F10-07)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a]);
    const v = await variant();
    await setStock(v, a.id, 10);
    const results = await Promise.all(
      Array.from({ length: 100 }, () =>
        post('/inventory/reserve-checkout', {
          checkout_id: checkoutId(),
          channel_id: channel.id,
          has_email: true,
          lines: [{ line_id: lineId(), variant_id: v, quantity: 1 }],
        }),
      ),
    );
    for (const result of results) expect(result.status, JSON.stringify(result.body)).toBe(200);
    const held = results.filter(
      (result) => (result.body['reservations'] as unknown[]).length === 1,
    );
    expect(held).toHaveLength(10);
    expect(await reservedOf(v)).toEqual([{ warehouse: a.id, cached: 10, rows: 10 }]);
  }, 120_000);

  it('never oversells on the locking path either (two lines, two warehouses)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b]);
    const x = await variant();
    const y = await variant();
    await setStock(x, a.id, 3);
    await setStock(x, b.id, 4);
    await setStock(y, b.id, 5);
    const results = await Promise.all(
      Array.from({ length: 40 }, () =>
        post('/inventory/reserve-checkout', {
          checkout_id: checkoutId(),
          channel_id: channel.id,
          has_email: true,
          lines: [
            { line_id: lineId(), variant_id: x, quantity: 1 },
            { line_id: lineId(), variant_id: y, quantity: 1 },
          ],
        }),
      ),
    );
    for (const result of results) expect(result.status, JSON.stringify(result.body)).toBe(200);
    for (const row of [...(await reservedOf(x)), ...(await reservedOf(y))]) {
      expect(row.cached).toBe(row.rows);
    }
    expect(await totalReserved(x)).toBe(7);
    expect(await totalReserved(y)).toBe(5);
  }, 120_000);

  it('re-syncs idempotently: keeps placements, grows, shrinks and drops holds', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b]);
    const v = await variant();
    await setStock(v, a.id, 3);
    await setStock(v, b.id, 10);
    const checkout = checkoutId();
    const line = { line_id: lineId(), variant_id: v, quantity: 5 };
    const first = await reserve(channel, checkout, [line]);
    // Sorting order: A first, the rest from B (split allowed).
    expect(first.reservations.map((r) => [r.warehouse_id, r.quantity])).toEqual([
      [a.id, 3],
      [b.id, 2],
    ]);
    const again = await reserve(channel, checkout, [line]);
    expect(again.reservations.map((r) => [r.warehouse_id, r.quantity])).toEqual([
      [a.id, 3],
      [b.id, 2],
    ]);
    expect(await totalReserved(v)).toBe(5);
    const smaller = await reserve(channel, checkout, [{ ...line, quantity: 2 }]);
    expect(smaller.reservations.map((r) => r.quantity).reduce((s, q) => s + q, 0)).toBe(2);
    expect(await totalReserved(v)).toBe(2);
    const gone = await reserve(channel, checkout, []);
    expect(gone.reservations).toEqual([]);
    expect(gone.reservation_expires_at).toBeNull();
    expect(await reservedOf(v)).toEqual(
      expect.arrayContaining([
        { warehouse: a.id, cached: 0, rows: 0 },
        { warehouse: b.id, cached: 0, rows: 0 },
      ]),
    );
  });

  it('reserves only for guests with an email or signed-in customers, per channel toggle (BR-F10-22)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a], { reservation_authenticated_enabled: false });
    const v = await variant();
    await setStock(v, a.id, 1);
    const line = { line_id: lineId(), variant_id: v, quantity: 2 };
    const anonymous = await reserve(channel, checkoutId(), [line], { has_email: false });
    expect(anonymous.reservations).toEqual([]);
    expect(anonymous.problems.map((p) => [p.code, p.available])).toEqual([
      ['INSUFFICIENT_STOCK', 1],
    ]);
    const signedIn = await reserve(channel, checkoutId(), [line], { authenticated: true });
    expect(signedIn.reservations).toEqual([]);
    ok(
      await patch(`/channel-inventory-settings/${channel.id}`, {
        reservation_authenticated_enabled: true,
        reservation_ttl_authenticated_minutes: 60,
      }),
    );
    const member = await reserve(channel, checkoutId(), [{ ...line, quantity: 1 }], {
      authenticated: true,
      has_email: false,
    });
    expect(member.reservations).toHaveLength(1);
    const ttl = new Date(member.reservation_expires_at as string).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(59 * 60_000);
  });

  it('reserves within backorder headroom and reports what is left (AC-F10-14)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a], {
      backorder_policy: 'allow_with_limit',
      backorder_limit_default: 5,
    });
    const v = await variant();
    await setStock(v, a.id, 0);
    const line = { line_id: lineId(), variant_id: v, quantity: 6 };
    const checkout = checkoutId();
    const short = await reserve(channel, checkout, [line]);
    expect(short.problems).toEqual([
      expect.objectContaining({ code: 'INSUFFICIENT_STOCK', required: 6, available: 5 }),
    ]);
    ok(await post('/inventory/release-checkout', { checkout_id: checkout }));
    expect(await totalReserved(v)).toBe(0);
  });

  it('places backordered units with quantity_backordered when headroom is free (AC-F10-14)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a], {
      backorder_policy: 'allow_with_limit',
      backorder_limit_default: 5,
    });
    const v = await variant();
    await setStock(v, a.id, 0);
    const checkout = checkoutId();
    const fits = await reserve(channel, checkout, [
      { line_id: lineId(), variant_id: v, quantity: 5 },
    ]);
    expect(fits.problems).toEqual([]);
    expect(fits.reservations).toEqual([
      expect.objectContaining({ quantity: 5, quantity_backordered: 5 }),
    ]);
    const stock = await sql_<{ id: string }>(sql`
      select id from stock where variant_id = ${decodePublicId('var', v)}::uuid`);
    const id = encodePublicId('stk', (stock.rows[0] as { id: string }).id);
    const row = ok<{ quantity_backordered: number; reservations: { quantity: number } }>(
      await app.call(admin, 'GET', `/stock/${id}`),
    );
    expect(row.quantity_backordered).toBe(5);
    expect(row.reservations.quantity).toBe(5);
    const more = await reserve(channel, checkoutId(), [
      { line_id: lineId(), variant_id: v, quantity: 1 },
    ]);
    expect(more.problems[0]).toMatchObject({ available: 0 });
  });

  it('reserves bundle components, not the bundle line (BR-F10-54)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a]);
    const parent = await variant();
    const part = await variant();
    await setStock(part, a.id, 4);
    const parentLine = lineId();
    const outcome = await reserve(channel, checkoutId(), [
      { line_id: parentLine, variant_id: parent, quantity: 2 },
      { line_id: lineId(), variant_id: part, quantity: 4, parent_line_id: parentLine },
    ]);
    expect(outcome.problems).toEqual([]);
    expect(outcome.reservations.map((r) => [r.variant_id, r.quantity])).toEqual([[part, 4]]);
  });

  it('refreshes and releases a checkout', async () => {
    const a = await warehouse();
    const channel = await channelWith([a]);
    const v = await variant();
    await setStock(v, a.id, 5);
    const checkout = checkoutId();
    await reserve(channel, checkout, [{ line_id: lineId(), variant_id: v, quantity: 2 }]);
    await sql_(sql`update stock_reservation set expires_at = now() + interval '1 minute',
      updated_at = now() - interval '19 minutes'
      where checkout_id = ${decodePublicId('chk', checkout)}::uuid`);
    const refreshed = ok<{ expires_at: string }>(
      await post('/inventory/refresh-reservations', { checkout_id: checkout }),
    );
    expect(new Date(refreshed.expires_at).getTime() - Date.now()).toBeGreaterThan(19 * 60_000);
    expect(
      ok<{ released: number }>(await post('/inventory/release-checkout', { checkout_id: checkout }))
        .released,
    ).toBe(1);
    expect(await totalReserved(v)).toBe(0);
    expect(
      ok<{ expires_at: string | null }>(
        await post('/inventory/refresh-reservations', { checkout_id: checkout }),
      ).expires_at,
    ).toBeNull();
    const audit = await sql_<{ n: number }>(sql`
      select count(*)::int as n from audit_log_entry where operation = 'inventory.release_checkout'`);
    expect(Number(audit.rows[0]?.n)).toBeGreaterThanOrEqual(1);
  });

  it('releases holds when the warehouse leaves the channel, the toggle goes off or the warehouse is deactivated (BR-F10-04, BR-F10-10, BR-F10-12)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b]);
    const v = await variant();
    await setStock(v, a.id, 1);
    await setStock(v, b.id, 5);
    await reserve(channel, checkoutId(), [{ line_id: lineId(), variant_id: v, quantity: 3 }]);
    expect(await totalReserved(v)).toBe(3);
    ok(
      await post('/channel-warehouse/unassign', { channel_id: channel.id, warehouse_ids: [a.id] }),
    );
    expect(await reservedOf(v)).toEqual(
      expect.arrayContaining([{ warehouse: a.id, cached: 0, rows: 0 }]),
    );
    expect(await totalReserved(v)).toBe(2);
    ok(await patch(`/channel-inventory-settings/${channel.id}`, { reservation_enabled: false }));
    expect(await totalReserved(v)).toBe(0);

    ok(await patch(`/channel-inventory-settings/${channel.id}`, { reservation_enabled: true }));
    await reserve(channel, checkoutId(), [{ line_id: lineId(), variant_id: v, quantity: 2 }]);
    expect(await totalReserved(v)).toBe(2);
    ok(await post(`/warehouse/${b.id}/set-active`, { is_active: false }));
    expect(await totalReserved(v)).toBe(0);
  });

  it('reports NOT_DELIVERABLE when no warehouse serves the checkout', async () => {
    const a = await warehouse({ is_shipping_enabled: false });
    const channel = await channelWith([a]);
    const v = await variant();
    await setStock(v, a.id, 3);
    const outcome = await reserve(channel, checkoutId(), [
      { line_id: lineId(), variant_id: v, quantity: 1 },
    ]);
    expect(outcome.problems.map((p) => p.code)).toEqual(['NOT_DELIVERABLE']);
  });

  it('rejects ids of the wrong kind', async () => {
    const a = await warehouse();
    const channel = await channelWith([a]);
    const result = await post('/inventory/reserve-checkout', {
      checkout_id: 'ord_nope',
      channel_id: channel.id,
      lines: [],
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)?.field).toBe('checkout_id');
  });
});

describe('the reservation sweeper (§8.17)', () => {
  it('deletes expired reservations and gives the units back', async () => {
    const a = await warehouse();
    const channel = await channelWith([a]);
    const v = await variant();
    await setStock(v, a.id, 4);
    const checkout = checkoutId();
    await reserve(channel, checkout, [{ line_id: lineId(), variant_id: v, quantity: 4 }]);
    await expire(checkout);
    await sweepAll();
    expect(await reservedOf(v)).toEqual([{ warehouse: a.id, cached: 0, rows: 0 }]);
    const events = await app.eventsOf('stock.updated');
    expect(
      events.some((event) =>
        (event.data as { reasons: string[] }).reasons.includes('reservation_expired'),
      ),
    ).toBe(true);
  });
});

async function sweepAll() {
  while ((await app.inEnvironment(() => sweepEnvironment())) > 0) {
    /* drain */
  }
}
