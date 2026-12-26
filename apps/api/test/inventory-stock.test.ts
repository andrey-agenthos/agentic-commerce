import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { weightedAverage } from '../src/inventory/ledger.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.2 channel assignment and settings, F10.3 stock rows, ledger and adjustments:
 * AC-F10-26 (direction mismatch), AC-F10-29 (stock.low), AC-F10-34 (unit cost visibility),
 * AC-F10-37 (warehouse delete blocked by stock), the append-only ledger and the weighted average.
 */

let app: CatalogApp;
let admin: string;
let noCost: string;
let reader: string;
let typeId: string;
let channelA: { uuid: string; id: string };
let channelB: { uuid: string; id: string };

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const del = (url: string) => app.call(admin, 'DELETE', url, {});

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type StockBody = {
  id: string;
  quantity_on_hand: number;
  quantity_allocated: number;
  quantity_available: number;
  quantity_sellable: number;
  low_stock_alert_state: string;
  unit_cost?: { amount: string; currency: string } | null;
  warehouse: { id: string };
  variant: { id: string; sku: string | null };
  version: number;
};
type AdjustBody = {
  batch_id: string;
  results: { index: number; stock?: StockBody; error?: { code: string }; movement_id?: string }[];
};
type Entry = { warehouse: { id: string }; sort: number };
type AssignBody = { items: Entry[]; warnings: { code: string; warehouse_id: string }[] };
type MovementBody = {
  items: {
    id: string;
    reason: string;
    on_hand_delta: number;
    on_hand_after: number;
    unit_cost?: unknown;
    note: string | null;
    batch_id: string | null;
  }[];
};

let sequence = 0;
const warehouse = async (extra: Json = {}) =>
  ok<{ id: string; name: string }>(
    await post('/warehouse', {
      name: uniqueName('Stock WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
      ...extra,
    }),
    201,
  );
const variant = async () => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `STK-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
  });
  const body = ok<{ variants: { id: string; sku: string }[] }>(made, 201);
  return body.variants[0] as { id: string; sku: string };
};
const flt = (value: Json) => encodeURIComponent(JSON.stringify(value));
const adjust = (items: Json[], extra: Json = {}) => post('/inventory/adjust', { items, ...extra });
const stockOf = async (variantId: string, warehouseId: string, token = admin) => {
  const listed = ok<{ items: StockBody[] }>(
    await app.call(
      token,
      'GET',
      `/stock?filter=${flt({ and: [{ variant_id: { eq: variantId } }, { warehouse_id: { eq: warehouseId } }] })}`,
    ),
  );
  return listed.items[0];
};
const movements = async (stockId: string) =>
  ok<MovementBody>(await get(`/stock-movement?filter=${flt({ stock_id: { eq: stockId } })}`)).items;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-stock' });
  channelA = await app.seedChannel('PLA', 'PLN');
  channelB = await app.seedChannel('PLB', 'PLN');
  const base = [
    'warehouses:read',
    'warehouses:write',
    'warehouses:delete',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
    'channels:read',
    'channels:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ];
  admin = await app.seedKey([...base, 'products:read_cost']);
  noCost = await app.seedKey(base);
  reader = await app.seedKey(['inventory:read']);
  const made = await post('/product-type', { name: uniqueName('Type'), has_variants: true });
  typeId = ok<{ id: string }>(made, 201).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('weighted average (§8.16)', () => {
  it('blends cost by quantity', () => {
    expect(weightedAverage(10, '1', 10, '2')).toBe('1.5000');
    expect(weightedAverage(0, null, 5, '1.25')).toBe('1.2500');
  });
});

describe('adjustments and the ledger', () => {
  it('rejects a sign that does not fit the reason (AC-F10-26)', async () => {
    const v = await variant();
    const w = await warehouse();
    const result = await adjust([
      { variant_id: v.id, warehouse_id: w.id, delta: -3, reason_code: 'found' },
    ]);
    expect(result.status).toBe(422);
    expect(errorOf(result)?.code).toBe('REASON_DIRECTION_MISMATCH');
  });

  it('creates the stock row, books a movement and keeps the batch together', async () => {
    const v = await variant();
    const w = await warehouse();
    const made = ok<AdjustBody>(
      await adjust(
        [
          {
            variant_id: v.id,
            warehouse_id: w.id,
            delta: 20,
            reason_code: 'received',
            unit_cost: { amount: '10.00', currency: 'PLN' },
          },
        ],
        { batch_note: 'delivery 7' },
      ),
    );
    const stock = made.results[0]?.stock as StockBody;
    expect(stock.quantity_on_hand).toBe(20);
    expect(stock.quantity_available).toBe(20);
    const rows = await movements(stock.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: 'adjustment', on_hand_delta: 20, on_hand_after: 20 });
    expect(rows[0]?.batch_id).toBe(made.batch_id);
    expect((await app.eventsOf('inventory.adjusted')).length).toBeGreaterThan(0);
  });

  it('requires a note and a unit cost where the reason says so, and a positive-only receipt', async () => {
    const v = await variant();
    const w = await warehouse();
    const reason = ok<{ id: string }>(
      await post('/inventory-adjustment-reason', {
        code: `audit_${randomUUID().slice(0, 6)}`,
        name: 'Audit',
        direction: 'decrease',
        requires_note: true,
      }),
      201,
    );
    expect(reason.id).toMatch(/^iar_/);
    await adjust([{ variant_id: v.id, warehouse_id: w.id, delta: 5, reason_code: 'found' }]);
    const code = (
      ok<{ items: { id: string; code: string }[] }>(
        await get('/inventory-adjustment-reason'),
      ).items.find((r) => r.id === reason.id) as { code: string }
    ).code;
    const noNote = await adjust([
      { variant_id: v.id, warehouse_id: w.id, delta: -1, reason_code: code },
    ]);
    expect(errorOf(noNote)?.code).toBe('NOTE_REQUIRED');
    const noCostGiven = await adjust([
      { variant_id: v.id, warehouse_id: w.id, delta: 2, reason_code: 'received' },
    ]);
    expect(errorOf(noCostGiven)?.code).toBe('UNIT_COST_REQUIRED');
  });

  it('blocks on hand below allocated unless forced, never below zero', async () => {
    const v = await variant();
    const w = await warehouse();
    await adjust([{ variant_id: v.id, warehouse_id: w.id, delta: 5, reason_code: 'found' }]);
    const stock = (await stockOf(v.id, w.id)) as StockBody;
    await app.inEnvironment(() =>
      db.execute(
        sql`update stock set quantity_allocated = 4 where id = ${decodePublicId('stk', stock.id) ?? ''}::uuid`,
      ),
    );
    const blocked = await adjust([{ stock_id: stock.id, delta: -3, reason_code: 'damaged' }]);
    expect(errorOf(blocked)?.code).toBe('BELOW_ALLOCATED');
    ok(await adjust([{ stock_id: stock.id, delta: -3, reason_code: 'damaged' }], { force: true }));
    const negative = await adjust([{ stock_id: stock.id, delta: -50, reason_code: 'damaged' }], {
      force: true,
    });
    expect(negative.status).toBeGreaterThanOrEqual(400);
  });

  it('applies valid rows and reports the others with reject_failed_rows', async () => {
    const v = await variant();
    const w = await warehouse();
    const result = ok<AdjustBody>(
      await adjust(
        [
          { variant_id: v.id, warehouse_id: w.id, delta: 4, reason_code: 'found' },
          { variant_id: v.id, warehouse_id: w.id, delta: 4, reason_code: 'damaged' },
        ],
        { on_error: 'reject_failed_rows' },
      ),
    );
    expect(result.results[0]?.stock?.quantity_on_hand).toBe(4);
    expect(result.results[1]?.error?.code).toBe('REASON_DIRECTION_MISMATCH');
  });

  it('bulk_set books the difference and fails an unknown SKU', async () => {
    const v = await variant();
    const w = await warehouse();
    const set = ok<AdjustBody>(
      await post('/inventory/bulk-set', {
        items: [{ sku: v.sku, warehouse_id: w.id, quantity: 9 }],
      }),
    );
    expect(set.results[0]?.stock?.quantity_on_hand).toBe(9);
    const again = ok<AdjustBody>(
      await post('/inventory/bulk-set', {
        items: [{ sku: v.sku, warehouse_id: w.id, quantity: 6 }],
      }),
    );
    const rows = await movements((again.results[0]?.stock as StockBody).id);
    expect(rows.map((r) => r.on_hand_delta).sort((a, b) => a - b)).toEqual([-3, 9]);
    const unknown = await post('/inventory/bulk-set', {
      items: [{ sku: 'NO-SUCH-SKU', warehouse_id: w.id, quantity: 1 }],
    });
    expect(errorOf(unknown)?.code).toBe('UNKNOWN_SKU');
  });

  it('keeps the ledger append-only for the application role', async () => {
    const v = await variant();
    const w = await warehouse();
    await adjust([{ variant_id: v.id, warehouse_id: w.id, delta: 1, reason_code: 'found' }]);
    await expect(
      app.inEnvironment(() => db.execute(sql`update stock_movement set note = 'x'`)),
    ).rejects.toThrow();
    await expect(
      app.inEnvironment(() => db.execute(sql`delete from stock_movement`)),
    ).rejects.toThrow();
  });
});

describe('unit cost visibility (AC-F10-34, BR-F10-21)', () => {
  it('hides unit cost without products:read_cost', async () => {
    const v = await variant();
    const w = await warehouse();
    ok(
      await adjust([
        {
          variant_id: v.id,
          warehouse_id: w.id,
          delta: 10,
          reason_code: 'received',
          unit_cost: { amount: '4.50', currency: 'PLN' },
        },
      ]),
    );
    const withCost = (await stockOf(v.id, w.id)) as StockBody;
    expect(withCost.unit_cost?.amount).toBe('4.5000');
    const without = (await stockOf(v.id, w.id, noCost)) as StockBody;
    expect(without).not.toHaveProperty('unit_cost');
    const rows = ok<MovementBody>(
      await app.call(
        noCost,
        'GET',
        `/stock-movement?filter=${flt({ stock_id: { eq: withCost.id } })}`,
      ),
    ).items;
    expect(rows[0]).not.toHaveProperty('unit_cost');
  });

  it('refuses callers without inventory:read', async () => {
    const denied = await app.call(await app.seedKey(['products:read']), 'GET', '/stock');
    expect(denied.status).toBe(403);
    expect((await app.call(reader, 'GET', '/stock')).status).toBe(200);
  });
});

describe('stock rows', () => {
  it('creates with an initial movement, updates settings and deletes an empty row', async () => {
    const v = await variant();
    const w = await warehouse();
    const made = ok<StockBody>(
      await post('/stock', {
        variant_id: v.id,
        warehouse_id: w.id,
        quantity_on_hand: 7,
        bin_location: 'A-01',
      }),
      201,
    );
    expect(made.quantity_on_hand).toBe(7);
    expect((await movements(made.id))[0]?.reason).toBe('initial_stock');
    const dup = await post('/stock', { variant_id: v.id, warehouse_id: w.id });
    expect(dup.status).toBe(409);
    const updated = ok<StockBody>(
      await patch(`/stock/${made.id}`, { safety_stock: 2, reorder_point: 3 }),
    );
    expect(updated.quantity_sellable).toBe(5);
    expect((await del(`/stock/${made.id}`)).status).toBe(409);
    ok(await adjust([{ stock_id: made.id, delta: -7, reason_code: 'damaged' }]));
    expect((await del(`/stock/${made.id}`)).status).toBe(200);
  });

  it('emits stock.low once per crossing (AC-F10-29)', async () => {
    const v = await variant();
    const w = await warehouse();
    const made = ok<StockBody>(
      await post('/stock', {
        variant_id: v.id,
        warehouse_id: w.id,
        quantity_on_hand: 12,
        reorder_point: 10,
      }),
      201,
    );
    for (const delta of [-3, -1, 3, -2]) {
      ok(
        await adjust([{ stock_id: made.id, delta, reason_code: delta > 0 ? 'found' : 'damaged' }]),
      );
    }
    const lows = (await app.eventsOf('stock.low')).filter((e) =>
      JSON.stringify(e.data).includes(made.id),
    );
    expect(lows).toHaveLength(2);
    const updatedEvents = (await app.eventsOf('stock.updated')).filter((e) =>
      JSON.stringify(e.data).includes(made.id),
    );
    expect(updatedEvents.length).toBe(5);
  });

  it('filters by status and channel and summarises stock on the warehouse list', async () => {
    const v = await variant();
    const w = await warehouse();
    ok(await adjust([{ variant_id: v.id, warehouse_id: w.id, delta: 3, reason_code: 'found' }]));
    ok(await post('/channel-warehouse/assign', { channel_id: channelA.id, warehouse_ids: [w.id] }));
    const inChannel = ok<{ items: StockBody[] }>(
      await get(`/stock?channel_id=${channelA.id}&filter=${flt({ variant_id: { eq: v.id } })}`),
    );
    expect(inChannel.items).toHaveLength(1);
    const otherChannel = ok<{ items: StockBody[] }>(
      await get(`/stock?channel_id=${channelB.id}&filter=${flt({ variant_id: { eq: v.id } })}`),
    );
    expect(otherChannel.items).toHaveLength(0);
    const out = ok<{ items: StockBody[] }>(
      await get(`/stock?stock_status=out&filter=${flt({ variant_id: { eq: v.id } })}`),
    );
    expect(out.items).toHaveLength(0);
    const outOrIn = ok<{ items: StockBody[] }>(
      await get(`/stock?stock_status=out,in_stock&filter=${flt({ variant_id: { eq: v.id } })}`),
    );
    expect(outOrIn.items).toHaveLength(1);
    const listed = ok<{
      items: { id: string; stock_summary: { units_on_hand: number }; channels: { id: string }[] }[];
    }>(await get(`/warehouse?channel_id=${channelA.id}&has_stock_of_variant_id=${v.id}`));
    const found = listed.items.find((item) => item.id === w.id);
    expect(found?.stock_summary.units_on_hand).toBe(3);
    expect(found?.channels[0]?.id).toBe(channelA.id);
  });
});

describe('warehouse delete blocked by stock (AC-F10-37)', () => {
  it('lists the stock blocker, then deletes once the stock is gone', async () => {
    const v = await variant();
    const w = await warehouse();
    ok(await adjust([{ variant_id: v.id, warehouse_id: w.id, delta: 2, reason_code: 'found' }]));
    const blocked = await del(`/warehouse/${w.id}`);
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked)?.code).toBe('DEPENDENCY');
    expect(JSON.stringify(errorOf(blocked)?.details)).toContain('stock');
    const stock = (await stockOf(v.id, w.id)) as StockBody;
    ok(await adjust([{ stock_id: stock.id, delta: -2, reason_code: 'damaged' }]));
    expect((await del(`/warehouse/${w.id}`)).status).toBe(200);
  });
});

describe('adjustment reasons', () => {
  it('seeds the built-in reasons and protects them', async () => {
    const listed = ok<{ items: { id: string; code: string; is_system: boolean }[] }>(
      await get('/inventory-adjustment-reason'),
    ).items;
    expect(listed.filter((r) => r.is_system).length).toBeGreaterThanOrEqual(10);
    const damaged = listed.find((r) => r.code === 'damaged') as { id: string };
    expect((await del(`/inventory-adjustment-reason/${damaged.id}`)).status).toBe(409);
    expect(
      errorOf(await patch(`/inventory-adjustment-reason/${damaged.id}`, { direction: 'both' }))
        ?.code,
    ).toBe('SYSTEM_REASON_IMMUTABLE');
    ok(await patch(`/inventory-adjustment-reason/${damaged.id}`, { name: 'Damaged goods' }));
  });

  it('deletes an unused custom reason but not a used one', async () => {
    const unused = ok<{ id: string }>(
      await post('/inventory-adjustment-reason', { code: 'tmp_unused', name: 'Unused' }),
      201,
    );
    expect((await del(`/inventory-adjustment-reason/${unused.id}`)).status).toBe(200);
    const used = ok<{ id: string }>(
      await post('/inventory-adjustment-reason', {
        code: 'tmp_used',
        name: 'Used',
        direction: 'increase',
      }),
      201,
    );
    const v = await variant();
    const w = await warehouse();
    ok(await adjust([{ variant_id: v.id, warehouse_id: w.id, delta: 1, reason_code: 'tmp_used' }]));
    expect((await del(`/inventory-adjustment-reason/${used.id}`)).status).toBe(409);
  });
});

describe('channel warehouse assignment (F10.2)', () => {
  it('assigns, orders, reorders and unassigns with contiguous sort', async () => {
    const [a, b, c] = [await warehouse(), await warehouse(), await warehouse()] as [
      { id: string },
      { id: string },
      { id: string },
    ];
    const first = ok<AssignBody>(
      await post('/channel-warehouse/assign', {
        channel_id: channelB.id,
        warehouse_ids: [a.id, b.id],
      }),
    );
    expect(first.items.map((i) => i.sort)).toEqual([0, 1]);
    const inserted = ok<AssignBody>(
      await post('/channel-warehouse/assign', {
        channel_id: channelB.id,
        warehouse_ids: [c.id],
        position: 0,
      }),
    );
    expect(inserted.items.map((i) => i.warehouse.id)).toEqual([c.id, a.id, b.id]);
    const reordered = ok<AssignBody>(
      await post('/channel-warehouse/reorder', {
        channel_id: channelB.id,
        warehouse_ids: [b.id, c.id, a.id],
      }),
    );
    expect(reordered.items.map((i) => i.warehouse.id)).toEqual([b.id, c.id, a.id]);
    const mismatch = await post('/channel-warehouse/reorder', {
      channel_id: channelB.id,
      warehouse_ids: [b.id, c.id],
    });
    expect(errorOf(mismatch)?.code).toBe('INVALID');
    const removed = ok<AssignBody>(
      await post('/channel-warehouse/unassign', {
        channel_id: channelB.id,
        warehouse_ids: [c.id],
      }),
    );
    expect(removed.items.map((i) => i.sort)).toEqual([0, 1]);
    expect((await app.eventsOf('channel.warehouses_changed')).length).toBeGreaterThanOrEqual(4);
  });

  it('warns about an inactive warehouse and accepts channel_ids on create', async () => {
    const inactive = await warehouse({ is_active: false });
    const assigned = ok<AssignBody>(
      await post('/channel-warehouse/assign', {
        channel_id: channelA.id,
        warehouse_ids: [inactive.id],
      }),
    );
    expect(assigned.warnings.map((w) => w.code)).toContain('INACTIVE_WAREHOUSE');
    const created = await warehouse({ channel_ids: [channelB.id] });
    const listed = ok<{ items: Entry[] }>(
      await get(`/channel-warehouse?channel_id=${channelB.id}`),
    );
    expect(listed.items.some((i) => i.warehouse.id === created.id)).toBe(true);
  });
});

describe('channel inventory settings (F10.2)', () => {
  it('exists for every channel with defaults and validates BR-F10-13', async () => {
    const settings = ok<{ backorder_policy: string; version: number; channel_id: string }>(
      await get(`/channel-inventory-settings/${channelA.id}`),
    );
    expect(settings.channel_id).toBe(channelA.id);
    const invalid = await patch(`/channel-inventory-settings/${channelA.id}`, {
      backorder_policy: 'allow_with_limit',
    });
    expect(invalid.status).toBe(422);
    const updated = ok<{
      backorder_policy: string;
      backorder_limit_default: number;
      version: number;
    }>(
      await patch(`/channel-inventory-settings/${channelA.id}`, {
        backorder_policy: 'allow_with_limit',
        backorder_limit_default: 5,
        low_stock_threshold_default: 4,
      }),
    );
    expect(updated.backorder_limit_default).toBe(5);
    expect(updated.version).toBe(settings.version + 1);
    expect((await app.eventsOf('channel.inventory_settings_updated')).length).toBeGreaterThan(0);
  });

  it('requires inventory:settings', async () => {
    const denied = await app.call(reader, 'PATCH', `/channel-inventory-settings/${channelA.id}`, {
      stock_display_mode: 'exact',
    });
    expect(denied.status).toBe(403);
  });
});
