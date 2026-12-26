import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId, type Allocation } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.7 allocations: AC-F10-02…05 (strategies, prefer single warehouse, no split), AC-F10-08/09
 * (reservations convert, allocation on payment), AC-F10-10/11 (deduction), AC-F10-12/13 (restock),
 * AC-F10-15 (backorder coverage), §8.5.2 deallocation, §8.5.3 reallocation, §8.5.5 over-allocation
 * and no oversell under concurrent staff orders.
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
const query = <T extends Record<string, unknown>>(text: ReturnType<typeof sql>) =>
  app.inEnvironment(() => db.execute<T>(text));

const HOURS = { regular: { mon: [{ open: '09:00', close: '17:00' }] } };
const warehouse = async () =>
  ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Alloc WH'),
      address: {
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
      opening_hours: HOURS,
    }),
    201,
  );
const variant = async () => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `AL-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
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

type Channel = { id: string };
let channelSeq = 0;
async function channelWith(warehouses: { id: string }[], settings: Json = {}): Promise<Channel> {
  const channel = await app.seedChannel(`AL${String((channelSeq += 1))}`, 'BAM');
  ok(
    await post('/channel-warehouse/assign', {
      channel_id: channel.id,
      warehouse_ids: warehouses.map((w) => w.id),
    }),
  );
  ok(
    await patch(`/channel-inventory-settings/${channel.id}`, {
      reservation_enabled: true,
      prefer_single_warehouse_per_order: false,
      ...settings,
    }),
  );
  return channel;
}

const orderId = () => encodePublicId('ord', randomUUID());
const lineId = () => encodePublicId('orl', randomUUID());
type OrderLine = { id: string; variant_id: string; quantity: number; checkout_line_id?: string };
const order = (channel: Channel, lines: OrderLine[], extra: Json = {}) => ({
  id: orderId(),
  number: `#${String((sequence += 1))}`,
  channel_id: channel.id,
  origin: 'checkout',
  lines,
  ...extra,
});
type Outcome = {
  allocations: Allocation[];
  oversold: { order_line_id: string; quantity: number }[];
};
const allocate = (body: Json) => post('/inventory/allocate-order', body);
const split = (outcome: Outcome) =>
  outcome.allocations
    .map((a) => [a.warehouse_id, a.quantity, a.quantity_backordered])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

async function rowOf(variantId: string, warehouseId: string) {
  const found = await query<{
    on_hand: number;
    allocated: number;
    reserved: number;
  }>(sql`
    select quantity_on_hand as on_hand, quantity_allocated as allocated, quantity_reserved as reserved
    from stock where variant_id = ${decodePublicId('var', variantId)}::uuid
      and warehouse_id = ${decodePublicId('wh', warehouseId)}::uuid`);
  return found.rows[0] ?? { on_hand: 0, allocated: 0, reserved: 0 };
}
const movementsOf = async (orderRef: string, reason: string) =>
  (
    await query<{ on_hand_delta: number; allocated_delta: number; reference_type: string }>(sql`
      select on_hand_delta, allocated_delta, reference_type from stock_movement
      where order_id = ${decodePublicId('ord', orderRef)}::uuid and reason = ${reason}`)
  ).rows;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-allocations' });
  await app.inEnvironment(() =>
    provisionStoreSettings(
      { storeName: 'Olymp', timezone: 'Europe/Sarajevo', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    ),
  );
  admin = await app.seedKey([
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
    'channels:read',
    'channels:write',
    'checkouts:write',
    'orders:read',
    'orders:write',
    'orders:edit',
    'orders:fulfill',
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

describe('inventory.allocate_order (§8.5)', () => {
  it('fills warehouses in sorting order and splits a line (AC-F10-02)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b]);
    const v = await variant();
    await setStock(v, a.id, 2);
    await setStock(v, b.id, 10);
    const body = order(channel, [{ id: lineId(), variant_id: v, quantity: 5 }]);
    const outcome = ok<Outcome>(await allocate({ order: body }));
    expect(split(outcome)).toEqual(
      [
        [a.id, 2, 0],
        [b.id, 3, 0],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
    expect(await movementsOf(body.id, 'allocation')).toHaveLength(2);
    expect(await rowOf(v, a.id)).toMatchObject({ allocated: 2 });
    expect(await rowOf(v, b.id)).toMatchObject({ allocated: 3 });
    // Idempotent top-up: the line is fully allocated, nothing more happens.
    const again = ok<Outcome>(await allocate({ order: body }));
    expect(again.allocations.reduce((sum, row) => sum + row.quantity, 0)).toBe(5);
    expect(await movementsOf(body.id, 'allocation')).toHaveLength(2);
  });

  it('prefers one warehouse for the whole order (AC-F10-03)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b], { prefer_single_warehouse_per_order: true });
    const v = await variant();
    await setStock(v, a.id, 2);
    await setStock(v, b.id, 10);
    const outcome = ok<Outcome>(
      await allocate({ order: order(channel, [{ id: lineId(), variant_id: v, quantity: 5 }]) }),
    );
    expect(split(outcome)).toEqual([[b.id, 5, 0]]);
  });

  it('takes the warehouse with the most stock under prioritize_high_stock (AC-F10-04)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b], { allocation_strategy: 'prioritize_high_stock' });
    const v = await variant();
    await setStock(v, a.id, 4);
    await setStock(v, b.id, 10);
    const outcome = ok<Outcome>(
      await allocate({ order: order(channel, [{ id: lineId(), variant_id: v, quantity: 3 }]) }),
    );
    expect(split(outcome)).toEqual([[b.id, 3, 0]]);
  });

  it('refuses a staff order it cannot fill without splitting, and allocates nothing (AC-F10-05)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b], { split_allocation_allowed: false });
    const v = await variant();
    await setStock(v, a.id, 3);
    await setStock(v, b.id, 3);
    const line = { id: lineId(), variant_id: v, quantity: 5 };
    const staff = order(channel, [line], { origin: 'draft' });
    const refused = await allocate({ order: staff });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('INSUFFICIENT_STOCK');
    expect(await rowOf(v, a.id)).toMatchObject({ allocated: 0 });
    expect(await rowOf(v, b.id)).toMatchObject({ allocated: 0 });
    expect(await movementsOf(staff.id, 'allocation')).toEqual([]);

    // A checkout order is never refused: the shortage is allocated as backordered (BR-F10-32).
    const placed = order(channel, [{ ...line, id: lineId() }]);
    const outcome = ok<Outcome>(await allocate({ order: placed }));
    expect(split(outcome)).toEqual([[a.id, 5, 5]]);
    expect(outcome.oversold).toEqual([expect.objectContaining({ quantity: 5 })]);
    const events = await app.eventsOf('stock.oversold');
    expect(
      events.some((event) => (event.data as { order_id: string }).order_id === placed.id),
    ).toBe(true);

    // Oversell on a staff order needs inventory:adjust besides orders:write.
    const writer = await app.seedKey(['orders:write']);
    const denied = await post(
      '/inventory/allocate-order',
      {
        order: order(channel, [{ ...line, id: lineId() }], { origin: 'draft' }),
        allow_oversell: true,
      },
      writer,
    );
    expect(denied.status).toBe(403);
  });

  it('allocates within backorder headroom and covers backorders when stock arrives (AC-F10-15)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a], {
      backorder_policy: 'allow_with_limit',
      backorder_limit_default: 10,
    });
    const v = await variant();
    await setStock(v, a.id, 0);
    const first = order(channel, [{ id: lineId(), variant_id: v, quantity: 2 }], {
      origin: 'draft',
    });
    const second = order(channel, [{ id: lineId(), variant_id: v, quantity: 3 }], {
      origin: 'draft',
    });
    expect(split(ok<Outcome>(await allocate({ order: first })))).toEqual([[a.id, 2, 2]]);
    expect(split(ok<Outcome>(await allocate({ order: second })))).toEqual([[a.id, 3, 3]]);
    ok(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: v,
            warehouse_id: a.id,
            delta: 3,
            reason_code: 'received',
            unit_cost: { amount: '4.00', currency: 'BAM' },
          },
        ],
      }),
    );
    const after = await query<{ order_id: string; quantity_backordered: number }>(sql`
      select order_id, quantity_backordered from stock_allocation
      where variant_id = ${decodePublicId('var', v)}::uuid order by created_at`);
    expect(after.rows.map((row) => row.quantity_backordered)).toEqual([0, 2]);
    const covered = (await app.eventsOf('stock.backorder_covered')).filter(
      (event) => (event.data as { variant_id: string }).variant_id === v,
    );
    expect(covered.map((event) => (event.data as { quantity: number }).quantity).sort()).toEqual([
      1, 2,
    ]);
  });

  it('never oversells under concurrent staff orders', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b]);
    const v = await variant();
    await setStock(v, a.id, 6);
    await setStock(v, b.id, 4);
    const results = await Promise.all(
      Array.from({ length: 30 }, () =>
        allocate({
          order: order(channel, [{ id: lineId(), variant_id: v, quantity: 1 }], { origin: 'api' }),
        }),
      ),
    );
    expect(results.filter((result) => result.status === 200)).toHaveLength(10);
    expect(results.filter((result) => result.status === 409)).toHaveLength(20);
    expect((await rowOf(v, a.id)).allocated + (await rowOf(v, b.id)).allocated).toBe(10);
  }, 120_000);
});

describe('reservations become allocations (BR-F10-30, BR-F10-31)', () => {
  it('converts the checkout reservations on the same rows (AC-F10-08)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b]);
    const v = await variant();
    await setStock(v, a.id, 1);
    await setStock(v, b.id, 5);
    const checkout = encodePublicId('chk', randomUUID());
    const checkoutLine = encodePublicId('chl', randomUUID());
    ok(
      await post('/inventory/reserve-checkout', {
        checkout_id: checkout,
        channel_id: channel.id,
        has_email: true,
        lines: [{ line_id: checkoutLine, variant_id: v, quantity: 3 }],
      }),
    );
    expect(await rowOf(v, a.id)).toMatchObject({ reserved: 1 });
    // Stock moved meanwhile: B would now be first by sorting order, the reservations still win.
    ok(
      await post('/channel-warehouse/reorder', {
        channel_id: channel.id,
        warehouse_ids: [b.id, a.id],
      }),
    );
    const outcome = ok<Outcome>(
      await allocate({
        order: order(
          channel,
          [{ id: lineId(), variant_id: v, quantity: 3, checkout_line_id: checkoutLine }],
          { checkout_id: checkout },
        ),
      }),
    );
    expect(split(outcome)).toEqual(
      [
        [a.id, 1, 0],
        [b.id, 2, 0],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
    expect(outcome.allocations.every((row) => row.source === 'reservation')).toBe(true);
    expect(await rowOf(v, a.id)).toMatchObject({ reserved: 0, allocated: 1 });
    expect(await rowOf(v, b.id)).toMatchObject({ reserved: 0, allocated: 2 });
    const left = await query<{ n: number }>(sql`
      select count(*)::int as n from stock_reservation
      where checkout_id = ${decodePublicId('chk', checkout)}::uuid`);
    expect(left.rows[0]?.n).toBe(0);
  });

  it('holds reservations until payment, then allocates (AC-F10-09)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a], { allocate_on: 'payment' });
    const v = await variant();
    await setStock(v, a.id, 4);
    const checkout = encodePublicId('chk', randomUUID());
    const checkoutLine = encodePublicId('chl', randomUUID());
    ok(
      await post('/inventory/reserve-checkout', {
        checkout_id: checkout,
        channel_id: channel.id,
        has_email: true,
        lines: [{ line_id: checkoutLine, variant_id: v, quantity: 2 }],
      }),
    );
    const placed = order(
      channel,
      [{ id: lineId(), variant_id: v, quantity: 2, checkout_line_id: checkoutLine }],
      { checkout_id: checkout },
    );
    const until = new Date(Date.now() + 3 * 24 * 3600_000).toISOString();
    const held = ok<{ held: number; expires_at: string }>(
      await post('/inventory/hold-for-payment', {
        order_id: placed.id,
        checkout_id: checkout,
        until,
      }),
    );
    expect(held.held).toBe(1);
    expect(new Date(held.expires_at).toISOString()).toBe(until);
    const before = ok<{ items: Allocation[] }>(
      await post('/inventory/allocations', { order_id: placed.id }),
    );
    expect(before.items).toEqual([]);
    expect(await rowOf(v, a.id)).toMatchObject({ reserved: 2, allocated: 0 });

    ok(await allocate({ order: placed, source: 'payment' }));
    expect(await rowOf(v, a.id)).toMatchObject({ reserved: 0, allocated: 2 });
    const after = ok<{ items: Allocation[] }>(
      await post('/inventory/allocations', { order_id: placed.id }),
    );
    expect(after.items.map((row) => [row.quantity, row.source])).toEqual([[2, 'reservation']]);
  });
});

describe('deallocation and reallocation (§8.5.2, §8.5.3)', () => {
  it('releases backordered units first, then the last-priority warehouse', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b], {
      backorder_policy: 'allow_with_limit',
      backorder_limit_default: 5,
    });
    const v = await variant();
    await setStock(v, a.id, 2);
    await setStock(v, b.id, 2);
    const line = { id: lineId(), variant_id: v, quantity: 6 };
    const placed = order(channel, [line], { origin: 'draft' });
    const outcome = ok<Outcome>(await allocate({ order: placed }));
    // A:2, B:2, then 2 backordered on A (first row with headroom).
    expect(outcome.allocations.reduce((sum, row) => sum + row.quantity_backordered, 0)).toBe(2);
    const first = ok<{ released: number; allocations: Allocation[] }>(
      await post('/inventory/deallocate', { order_line_id: line.id, quantity: 3 }),
    );
    expect(first.released).toBe(3);
    // The backordered row of A (4 units, 2 backordered) goes first.
    expect(split({ allocations: first.allocations, oversold: [] })).toEqual(
      [
        [a.id, 1, 0],
        [b.id, 2, 0],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
    const second = ok<{ released: number; allocations: Allocation[] }>(
      await post('/inventory/deallocate', { order_line_id: line.id, quantity: 2 }),
    );
    // Then the last-priority warehouse (B).
    expect(split({ allocations: second.allocations, oversold: [] })).toEqual([[a.id, 1, 0]]);
    const rest = ok<{ released: number }>(
      await post('/inventory/deallocate', { order_line_id: line.id, quantity: 'all' }),
    );
    expect(rest.released).toBe(1);
    expect(await rowOf(v, a.id)).toMatchObject({ allocated: 0 });
    expect(await rowOf(v, b.id)).toMatchObject({ allocated: 0 });
    expect(await movementsOf(placed.id, 'allocation_release')).toHaveLength(3);
  });

  it('moves units to another warehouse of the channel (BR-F10-36)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const outside = await warehouse();
    const channel = await channelWith([a, b]);
    const v = await variant();
    await setStock(v, a.id, 3);
    await setStock(v, b.id, 1);
    const line = { id: lineId(), variant_id: v, quantity: 3 };
    ok(await allocate({ order: order(channel, [line]) }));
    const moved = ok<{ allocations: Allocation[] }>(
      await post('/inventory/reallocate', {
        order_line_id: line.id,
        from_warehouse_id: a.id,
        to_warehouse_id: b.id,
        quantity: 1,
      }),
    );
    expect(split({ allocations: moved.allocations, oversold: [] })).toEqual(
      [
        [a.id, 2, 0],
        [b.id, 1, 0],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
    const tooMuch = await post('/inventory/reallocate', {
      order_line_id: line.id,
      from_warehouse_id: a.id,
      to_warehouse_id: b.id,
      quantity: 1,
    });
    expect(errorOf(tooMuch)?.code).toBe('INSUFFICIENT_STOCK');
    const elsewhere = await post('/inventory/reallocate', {
      order_line_id: line.id,
      from_warehouse_id: a.id,
      to_warehouse_id: outside.id,
      quantity: 1,
    });
    expect(errorOf(elsewhere)?.code).toBe('NOT_FULFILLABLE_FROM_WAREHOUSE');
  });

  it('flags the newest allocations as backordered when on hand falls below them (§8.5.5)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a]);
    const v = await variant();
    await setStock(v, a.id, 3);
    const older = order(channel, [{ id: lineId(), variant_id: v, quantity: 1 }]);
    const newer = order(channel, [{ id: lineId(), variant_id: v, quantity: 2 }]);
    ok(await allocate({ order: older }));
    ok(await allocate({ order: newer }));
    ok(
      await post('/inventory/adjust', {
        force: true,
        items: [{ variant_id: v, warehouse_id: a.id, delta: -2, reason_code: 'damaged' }],
      }),
    );
    const rows = await query<{ order_id: string; quantity_backordered: number }>(sql`
      select order_id, quantity_backordered from stock_allocation
      where variant_id = ${decodePublicId('var', v)}::uuid order by created_at`);
    expect(rows.rows.map((row) => row.quantity_backordered)).toEqual([0, 2]);
    const oversold = (await app.eventsOf('stock.oversold')).filter(
      (event) => (event.data as { order_id: string }).order_id === newer.id,
    );
    expect(oversold).toHaveLength(1);
  });
});

describe('deduction and restock (§8.7, §8.8)', () => {
  it('consumes the allocation of the fulfillment warehouse (AC-F10-10)', async () => {
    const a = await warehouse();
    const channel = await channelWith([a]);
    const v = await variant();
    await setStock(v, a.id, 5);
    const line = { id: lineId(), variant_id: v, quantity: 2 };
    const placed = order(channel, [line]);
    ok(await allocate({ order: placed }));
    const deducted = ok<{ movements: { on_hand_delta: number; allocated_delta: number }[] }>(
      await post('/inventory/deduct-for-fulfillment', {
        fulfillment: {
          id: encodePublicId('ful', randomUUID()),
          number: '#1-1',
          order_id: placed.id,
          warehouse_id: a.id,
          lines: [{ order_line_id: line.id, variant_id: v, quantity: 2 }],
        },
      }),
    );
    expect(deducted.movements).toEqual([
      expect.objectContaining({ on_hand_delta: -2, allocated_delta: -2, reason: 'fulfillment' }),
    ]);
    expect(await rowOf(v, a.id)).toMatchObject({ on_hand: 3, allocated: 0 });
    expect(await movementsOf(placed.id, 'fulfillment')).toEqual([
      { on_hand_delta: -2, allocated_delta: -2, reference_type: 'fulfillment' },
    ]);
  });

  it('refuses to ship units that are not there and changes nothing (AC-F10-11)', async () => {
    const a = await warehouse();
    const c = await warehouse();
    const channel = await channelWith([a, c]);
    const v = await variant();
    await setStock(v, a.id, 5);
    await setStock(v, c.id, 1);
    const line = { id: lineId(), variant_id: v, quantity: 2 };
    const placed = order(channel, [line]);
    ok(await allocate({ order: placed }));
    const body = {
      fulfillment: {
        id: encodePublicId('ful', randomUUID()),
        order_id: placed.id,
        warehouse_id: c.id,
        lines: [{ order_line_id: line.id, variant_id: v, quantity: 2 }],
      },
    };
    const refused = await post('/inventory/deduct-for-fulfillment', body);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('INSUFFICIENT_STOCK');
    expect(await rowOf(v, a.id)).toMatchObject({ on_hand: 5, allocated: 2 });
    expect(await rowOf(v, c.id)).toMatchObject({ on_hand: 1, allocated: 0 });

    // Allowed to exceed: the units allocated at A are released there, C goes negative.
    ok(
      await post('/inventory/deduct-for-fulfillment', {
        ...body,
        allow_stock_to_be_exceeded: true,
      }),
    );
    expect(await rowOf(v, a.id)).toMatchObject({ on_hand: 5, allocated: 0 });
    expect(await rowOf(v, c.id)).toMatchObject({ on_hand: -1, allocated: 0 });
  });

  it('restocks a cancelled fulfillment and allocates the line again there (AC-F10-12)', async () => {
    const a = await warehouse();
    const b = await warehouse();
    const channel = await channelWith([a, b]);
    const v = await variant();
    await setStock(v, a.id, 2);
    await setStock(v, b.id, 5);
    const line = { id: lineId(), variant_id: v, quantity: 2 };
    const placed = order(channel, [line]);
    ok(await allocate({ order: placed }));
    const fulfillment = encodePublicId('ful', randomUUID());
    ok(
      await post('/inventory/deduct-for-fulfillment', {
        fulfillment: {
          id: fulfillment,
          order_id: placed.id,
          warehouse_id: a.id,
          lines: [{ order_line_id: line.id, variant_id: v, quantity: 2 }],
        },
      }),
    );
    expect(await rowOf(v, a.id)).toMatchObject({ on_hand: 0, allocated: 0 });
    ok(
      await post('/inventory/restock', {
        items: [
          {
            variant_id: v,
            warehouse_id: a.id,
            quantity: 2,
            reason: 'fulfillment_cancel',
            reference: { type: 'fulfillment', id: fulfillment },
            order_id: placed.id,
          },
        ],
      }),
    );
    expect(await rowOf(v, a.id)).toMatchObject({ on_hand: 2 });
    const again = ok<Outcome>(
      await post('/inventory/allocate-lines', {
        order: placed,
        lines: [{ order_line_id: line.id, quantity: 2 }],
        prefer_warehouse_id: a.id,
        source: 'reallocation',
      }),
    );
    expect(split(again)).toEqual([[a.id, 2, 0]]);
    expect(again.allocations[0]?.source).toBe('reallocation');
    expect(await movementsOf(placed.id, 'fulfillment_cancel')).toEqual([
      { on_hand_delta: 2, allocated_delta: 0, reference_type: 'fulfillment' },
    ]);
  });

  it('copies the warehouses of a duplicated channel in their order', async () => {
    const [a, b] = [await warehouse(), await warehouse()];
    const source = await channelWith([b, a]);
    const channelId = decodePublicId('chn', source.id);
    await query(sql`
      insert into channel_country (environment_id, channel_id, country_code)
      select environment_id, id, default_country from channel where id = ${channelId}::uuid`);
    await query(sql`
      insert into channel_locale (environment_id, channel_id, locale)
      select environment_id, id, default_locale from channel where id = ${channelId}::uuid`);
    const copy = ok<{ id: string }>(
      await post(`/channel/${source.id}/duplicate`, { name: 'Copied warehouses' }),
    );
    const rows = await query<{ warehouse_id: string }>(sql`
      select warehouse_id from channel_warehouse
      where channel_id = ${decodePublicId('chn', copy.id)}::uuid order by sort`);
    expect(rows.rows.map((row) => encodePublicId('wh', row.warehouse_id))).toEqual([b.id, a.id]);
  });

  it('refuses a unit cost that is not an amount', async () => {
    const refused = await post('/inventory/restock', {
      items: [
        {
          variant_id: await variant(),
          warehouse_id: (await warehouse()).id,
          quantity: 1,
          reason: 'return_restock',
          reference: { type: 'return', id: encodePublicId('ret', randomUUID()) },
          unit_cost: { amount: 'ten', currency: 'BAM' },
        },
      ],
    });
    expect(refused.status).toBe(422);
    expect(refused.body['errors']).toMatchObject([
      { code: 'INVALID', field: 'items.0.unit_cost.amount' },
    ]);
  });

  it('restocks a returned line with a return_restock movement (AC-F10-13)', async () => {
    const b = await warehouse();
    const v = await variant();
    await setStock(v, b.id, 1);
    const returned = encodePublicId('ret', randomUUID());
    const restocked = ok<{ movements: { reason: string; on_hand_delta: number }[] }>(
      await post('/inventory/restock', {
        items: [
          {
            variant_id: v,
            warehouse_id: b.id,
            quantity: 1,
            reason: 'return_restock',
            reference: { type: 'return', id: returned, number: 'R-1' },
            unit_cost: { amount: '10.00', currency: 'BAM' },
          },
        ],
      }),
    );
    expect(restocked.movements).toEqual([
      expect.objectContaining({ reason: 'return_restock', on_hand_delta: 1 }),
    ]);
    expect(await rowOf(v, b.id)).toMatchObject({ on_hand: 2 });
    const movement = await query<{ reference_type: string; reference_id: string }>(sql`
      select reference_type, reference_id from stock_movement
      where variant_id = ${decodePublicId('var', v)}::uuid and reason = 'return_restock'`);
    expect(movement.rows).toEqual([
      { reference_type: 'return', reference_id: decodePublicId('ret', returned) },
    ]);
  });
});
