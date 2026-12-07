import { randomUUID } from 'node:crypto';
import { encodePublicId, type GridOutput } from '@commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.4 inventory grid: variants × warehouses, empty cells, filters, the row drawer data of
 * `stock.get`, and the acceptance slice "batch edit of 100 cells round-trips".
 */

let app: CatalogApp;
let admin: string;
let noCost: string;
let reader: string;
let typeId: string;
let channelA: { uuid: string; id: string };
let sequence = 0;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string, token = admin) => app.call(token, 'GET', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const flt = (value: unknown) => encodeURIComponent(JSON.stringify(value));

const HOURS = { regular: { mon: [{ open: '09:00', close: '17:00' }] } };
const warehouse = async (name: string, extra: Json = {}) =>
  ok<{ id: string; name: string }>(
    await post('/warehouse', {
      name: uniqueName(name),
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
const product = async (name: string, skus: number) => {
  const made = await post('/product', {
    product_type: typeId,
    name,
    primary_category: encodePublicId('cat', randomUUID()),
    variants: Array.from({ length: skus }, () => ({
      sku: `GRD-${String((sequence += 1))}-${randomUUID().slice(0, 6)}`,
    })),
  });
  return ok<{ id: string; variants: { id: string; sku: string }[] }>(made, 201);
};
const grid = async (query: string, token = admin) =>
  ok<GridOutput>(await get(`/stock/grid?${query}`, token));

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-grid' });
  channelA = await app.seedChannel('GRA', 'PLN');
  const base = [
    'warehouses:read',
    'warehouses:write',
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
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('inventory grid (§12.4 A)', () => {
  it('lays variants out against the chosen warehouses and leaves a cell empty without a stock row', async () => {
    const north = await warehouse('Grid North');
    const south = await warehouse('Grid South');
    const shirtName = uniqueName('Grid Shirt');
    const shirt = await product(shirtName, 2);
    const [small, large] = shirt.variants as [
      { id: string; sku: string },
      { id: string; sku: string },
    ];
    ok(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: small.id,
            warehouse_id: north.id,
            set_quantity: 7,
            reason_code: 'count_correction',
          },
          {
            variant_id: small.id,
            warehouse_id: south.id,
            set_quantity: 3,
            reason_code: 'count_correction',
          },
          {
            variant_id: large.id,
            warehouse_id: north.id,
            set_quantity: 5,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
    const result = await grid(
      `warehouse_ids=${flt([north.id, south.id])}&filter=${flt({ product_id: { eq: shirt.id } })}&sort=${flt([{ field: 'sku' }])}`,
    );
    expect(result.warehouses.map((w) => w.id)).toEqual([north.id, south.id]);
    expect(result.warehouses[0]?.city).toBe('Banja Luka');
    expect(result.items).toHaveLength(2);
    const rowOf = (sku: string) => result.items.find((row) => row.variant.sku === sku);
    const smallRow = rowOf(small.sku);
    expect(smallRow?.cells.map((cell) => cell?.quantity_on_hand)).toEqual([7, 3]);
    expect(smallRow).toMatchObject({ total_on_hand: 10, total_available: 10, total_incoming: 0 });
    expect(smallRow?.variant.product_name).toBe(shirtName);
    const largeRow = rowOf(large.sku);
    expect(largeRow?.cells[0]).toMatchObject({
      quantity_on_hand: 5,
      quantity_sellable: 5,
      has_backordered: false,
    });
    expect(largeRow?.cells[1]).toBeNull();
    expect(largeRow?.total_on_hand).toBe(5);
  });

  it('defaults to the active warehouses, or the warehouses of a channel in priority order', async () => {
    const first = await warehouse('Grid Chan A');
    const second = await warehouse('Grid Chan B');
    ok(
      await post('/channel-warehouse/assign', {
        channel_id: channelA.id,
        warehouse_ids: [second.id, first.id],
      }),
    );
    const byChannel = await grid(`channel_id=${channelA.id}&first=1`);
    expect(byChannel.warehouses.map((w) => w.id)).toEqual([second.id, first.id]);
    const all = await grid('first=1');
    expect(all.warehouses.length).toBeGreaterThanOrEqual(2);
  });

  it('filters by search, only stocked and stock status, and pages with a cursor', async () => {
    const w = await warehouse('Grid Filter');
    const name = uniqueName('Grid Lamp');
    const lamps = await product(name, 3);
    const [a, b, c] = lamps.variants as [
      { id: string; sku: string },
      { id: string; sku: string },
      { id: string; sku: string },
    ];
    ok(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: a.id,
            warehouse_id: w.id,
            set_quantity: 4,
            reason_code: 'count_correction',
          },
          {
            variant_id: b.id,
            warehouse_id: w.id,
            set_quantity: 0,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
    const base = `warehouse_ids=${flt([w.id])}&search=${encodeURIComponent(name)}`;
    expect((await grid(base)).items).toHaveLength(3);
    const stocked = await grid(`${base}&only_stocked=true`);
    expect(stocked.items.map((row) => row.variant.sku).sort()).toEqual([a.sku, b.sku].sort());
    const inStock = await grid(`${base}&stock_status=in_stock`);
    expect(inStock.items.map((row) => row.variant.sku)).toEqual([a.sku]);
    const out = await grid(`${base}&stock_status=out`);
    expect(out.items.map((row) => row.variant.sku)).toEqual([b.sku]);
    const firstPage = await grid(
      `${base}&first=2&include_total=true&sort=${flt([{ field: 'sku' }])}`,
    );
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.page_info.has_next_page).toBe(true);
    expect(firstPage.total_count).toBe(3);
    const second = await grid(
      `${base}&first=2&sort=${flt([{ field: 'sku' }])}&after=${encodeURIComponent(firstPage.page_info.end_cursor ?? '')}`,
    );
    expect(second.items).toHaveLength(1);
    expect([...firstPage.items, ...second.items].map((row) => row.variant.sku).sort()).toEqual(
      [a.sku, b.sku, c.sku].sort(),
    );
  });

  it('needs inventory:read and a known warehouse', async () => {
    const denied = await app.call(await app.seedKey(['products:read']), 'GET', '/stock/grid');
    expect(denied.status).toBe(403);
    const missing = await get(
      `/stock/grid?warehouse_ids=${flt([encodePublicId('wh', randomUUID())])}`,
    );
    expect(missing.status).toBe(404);
    expect(errorOf(missing)?.code).toBe('NOT_FOUND');
    expect((await get('/stock/grid?first=1', reader)).status).toBe(200);
    expect((await get('/stock/grid?first=1', noCost)).status).toBe(200);
  });
});

describe('batch edit (§12.4 A, slice F10.4)', () => {
  it('round-trips 100 cells through inventory.adjust and shows them in the grid', async () => {
    const warehouses = await Promise.all(
      Array.from({ length: 5 }, (_, index) => warehouse(`Batch WH ${String(index)}`)),
    );
    const family = uniqueName('Batch Family');
    const products = await Promise.all(
      Array.from({ length: 4 }, (_, index) => product(`${family} ${String(index)}`, 5)),
    );
    const variants = products.flatMap((p) => p.variants);
    expect(variants).toHaveLength(20);
    const query = `warehouse_ids=${flt(warehouses.map((w) => w.id))}&search=${encodeURIComponent(family)}&first=100&sort=${flt([{ field: 'sku' }])}`;
    const before = await grid(query);
    expect(before.items).toHaveLength(20);
    expect(before.items.every((row) => row.cells.every((cell) => cell === null))).toBe(true);

    const items = variants.flatMap((variant, v) =>
      warehouses.map((w, index) => ({
        variant_id: variant.id,
        warehouse_id: w.id,
        set_quantity: v * 10 + index + 1,
        reason_code: 'count_correction',
      })),
    );
    expect(items).toHaveLength(100);
    const saved = ok<{
      batch_id: string;
      results: { index: number; error?: unknown; movement_id?: string }[];
    }>(await post('/inventory/adjust', { items }));
    expect(saved.results).toHaveLength(100);
    expect(saved.results.filter((r) => r.error !== undefined)).toHaveLength(0);
    expect(saved.results.every((r) => r.movement_id !== undefined)).toBe(true);

    const after = await grid(query);
    const bySku = new Map(after.items.map((row) => [row.variant.sku, row]));
    for (const [v, variant] of variants.entries()) {
      const row = bySku.get(variant.sku);
      expect(row?.cells.map((cell) => cell?.quantity_on_hand)).toEqual(
        warehouses.map((_, index) => v * 10 + index + 1),
      );
    }
    // A second edit of the same cells changes the values and the versions (the grid sends them back).
    const again = ok<{ results: { error?: unknown }[] }>(
      await post('/inventory/adjust', {
        items: items.map((item) => ({ ...item, set_quantity: item.set_quantity + 1 })),
      }),
    );
    expect(again.results.filter((r) => r.error !== undefined)).toHaveLength(0);
    const last = await grid(query);
    const firstVariant = variants[0] as { sku: string };
    expect(
      last.items.find((row) => row.variant.sku === firstVariant.sku)?.cells[0]?.quantity_on_hand,
    ).toBe(2);
    expect(
      last.items.find((row) => row.variant.sku === firstVariant.sku)?.cells[0]?.version,
    ).toBeGreaterThan(
      before.items.find((row) => row.variant.sku === firstVariant.sku)?.cells[0]?.version ?? 0,
    );
  }, 120_000);

  it('refuses more than 100 cells in one request', async () => {
    const w = await warehouse('Batch Over');
    const p = await product(uniqueName('Over'), 1);
    const variant = p.variants[0] as { id: string };
    const items = Array.from({ length: 101 }, () => ({
      variant_id: variant.id,
      warehouse_id: w.id,
      set_quantity: 1,
      reason_code: 'count_correction',
    }));
    const result = await post('/inventory/adjust', { items });
    expect(result.status).toBe(422);
  });
});

describe('row drawer (stock.get)', () => {
  it('returns the allocation and reservation summary of the row', async () => {
    const w = await warehouse('Drawer');
    const p = await product(uniqueName('Drawer Item'), 1);
    const variant = p.variants[0] as { id: string };
    const made = ok<{ results: { stock: { id: string } }[] }>(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: variant.id,
            warehouse_id: w.id,
            set_quantity: 9,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
    const id = (made.results[0] as { stock: { id: string } }).stock.id;
    const detail = ok<{
      quantity_on_hand: number;
      allocations: { count: number; quantity: number; quantity_backordered: number };
      reservations: { count: number; quantity: number };
    }>(await get(`/stock/${id}`));
    expect(detail.quantity_on_hand).toBe(9);
    expect(detail.allocations).toEqual({ count: 0, quantity: 0, quantity_backordered: 0 });
    expect(detail.reservations).toEqual({ count: 0, quantity: 0 });
  });
});
