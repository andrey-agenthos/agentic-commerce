import { randomUUID } from 'node:crypto';
import { encodePublicId } from '@commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F10.15 valuation and reports: the valuation summary matches Σ on_hand × WAC, the low-stock
 * report, and the MCP composites `inventory.set_by_sku` (dry run and apply) and `inventory.move`.
 */

let app: CatalogApp;
let admin: string;
let typeId: string;
let wh: string;
let other: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

const warehouse = async () =>
  ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Report WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
    }),
    201,
  ).id;

const variant = async () => {
  const sku = `RP-${randomUUID().slice(0, 8)}`;
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku }],
  });
  return { id: ok<{ variants: { id: string }[] }>(made, 201).variants[0]?.id ?? '', sku };
};

const receive = async (variantId: string, at: string, delta: number, cost: string) =>
  ok(
    await post('/inventory/adjust', {
      items: [
        {
          variant_id: variantId,
          warehouse_id: at,
          delta,
          reason_code: 'received',
          unit_cost: { amount: cost, currency: 'PLN' },
        },
      ],
    }),
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-reports' });
  admin = await app.seedKey([
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:transfer',
    'products:read',
    'products:write',
    'products:read_cost',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
  wh = await warehouse();
  other = await warehouse();
}, 240_000);

afterAll(async () => {
  await app.stop();
});

type Valuation = {
  items: {
    warehouse_id: string;
    units: number;
    value: { amount: string } | null;
    missing_cost_count: number;
  }[];
};

describe('inventory reports (F10.15)', () => {
  it('values stock as Σ on_hand × weighted-average cost', async () => {
    const a = await variant();
    const b = await variant();
    await receive(a.id, wh, 10, '2.50');
    await receive(b.id, wh, 4, '10.00');
    await receive(b.id, wh, 4, '20.00');
    const summary = ok<Valuation>(
      await post('/inventory/valuation-summary', { warehouse_ids: [wh] }),
    );
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({
      warehouse_id: wh,
      units: 18,
      value: { amount: '145.0000' },
      missing_cost_count: 0,
    });
  });

  it('reports rows at their reorder point and sets levels by SKU', async () => {
    const low = await variant();
    await receive(low.id, other, 3, '1.00');
    const stock = ok<{ items: { id: string }[] }>(
      await app.call(
        admin,
        'GET',
        `/stock?filter=${encodeURIComponent(JSON.stringify({ variant_id: { eq: low.id } }))}`,
      ),
    ).items[0];
    ok(await app.call(admin, 'PATCH', `/stock/${stock?.id ?? ''}`, { reorder_point: 5 }));
    const report = ok<{ items: { variant_id: string; sellable: number }[] }>(
      await post('/inventory/low-stock-report', { warehouse_ids: [other] }),
    );
    expect(report.items).toEqual([expect.objectContaining({ variant_id: low.id, sellable: 3 })]);

    const dry = ok<{ dry_run: boolean; rows: { delta: number }[]; unknown_skus: string[] }>(
      await post('/inventory/set-by-sku', {
        warehouse_id: other,
        items: [
          { sku: low.sku, quantity: 12 },
          { sku: 'NOPE-404', quantity: 1 },
        ],
      }),
    );
    expect(dry).toMatchObject({ dry_run: true, unknown_skus: ['NOPE-404'] });
    expect(dry.rows[0]?.delta).toBe(9);
    const applied = ok<{ applied: number }>(
      await post('/inventory/set-by-sku', {
        warehouse_id: other,
        items: [{ sku: low.sku, quantity: 12 }],
      }),
    );
    expect(applied.applied).toBe(1);
    const after = ok<{ items: unknown[] }>(
      await post('/inventory/low-stock-report', { warehouse_ids: [other] }),
    );
    expect(after.items).toEqual([]);

    const moved = ok<{ status: string; number: string }>(
      await post('/inventory/move', {
        sku: low.sku,
        from_warehouse_id: other,
        to_warehouse_id: wh,
        quantity: 2,
      }),
    );
    expect(moved.status).toBe('in_transit');
    expect(moved.number).toMatch(/^TR-/);
  });
});
