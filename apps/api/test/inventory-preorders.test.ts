import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { preorderConverter } from '../src/inventory/preorders.js';
import { resolveInventoryDependencies } from '../src/inventory/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.8 preorder conversion (§8.11): AC-F10-17 (30 preorder units, 20 on hand → 20 stock
 * allocations FIFO by order, 10 backordered, `stock.preorder_shortage`), PREORDER_ACTIVE while the
 * variant is still in preorder, and the scheduled job converting a variant whose end date passed.
 */

let app: CatalogApp;
let admin: string;
let typeId: string;
let sequence = 0;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const query = <T extends Record<string, unknown>>(text: ReturnType<typeof sql>) =>
  app.inEnvironment(() => db.execute<T>(text));

const warehouse = async () =>
  ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Pre WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
    }),
    201,
  ).id;

const variant = async () => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `PO-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
  });
  return (ok<{ variants: { id: string }[] }>(made, 201).variants[0] as { id: string }).id;
};

async function setup() {
  const wh = await warehouse();
  const channel = await app.seedChannel(`PO${String((sequence += 1))}`, 'BAM');
  ok(await post('/channel-warehouse/assign', { channel_id: channel.id, warehouse_ids: [wh] }));
  const v = await variant();
  const raw = decodePublicId('var', v) ?? '';
  await query(sql`update product_variant set is_preorder = true where id = ${raw}`);
  const lines: { order: string; line: string; quantity: number }[] = [];
  for (const quantity of [10, 12, 8]) {
    const order = encodePublicId('ord', randomUUID());
    const line = encodePublicId('orl', randomUUID());
    const outcome = ok<{ allocations: { kind: string }[] }>(
      await post('/inventory/allocate-order', {
        order: {
          id: order,
          number: `#P${String((sequence += 1))}`,
          channel_id: channel.id,
          origin: 'checkout',
          lines: [{ id: line, variant_id: v, quantity }],
        },
      }),
    );
    expect(outcome.allocations.map((a) => a.kind)).toEqual(['preorder']);
    lines.push({ order, line, quantity });
  }
  // BR-F10-50: goods may arrive before the preorder ends.
  ok(
    await post('/inventory/adjust', {
      items: [{ variant_id: v, warehouse_id: wh, delta: 20, reason_code: 'found' }],
    }),
  );
  return { wh, v, raw, lines };
}

const allocationsOf = async (raw: string) =>
  (
    await query<{
      order_line_id: string;
      kind: string;
      quantity: number;
      quantity_backordered: number;
      source: string;
    }>(sql`select order_line_id, kind, quantity, quantity_backordered, source
      from stock_allocation where variant_id = ${raw}`)
  ).rows;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-preorders' });
  admin = await app.seedKey([
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'channels:read',
    'channels:write',
    'orders:read',
    'orders:write',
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

describe('preorder conversion (F10.8)', () => {
  it('converts FIFO and backorders the shortage (AC-F10-17)', async () => {
    const { v, raw, lines } = await setup();
    const active = await post('/inventory/convert-preorders', { variant_id: v });
    expect(errorOf(active)?.code).toBe('PREORDER_ACTIVE');

    await query(
      sql`update product_variant set preorder_end_at = now() - interval '1 minute' where id = ${raw}`,
    );
    const result = ok<{ orders: number; units: number; shortage_units: number; remaining: number }>(
      await post('/inventory/convert-preorders', { variant_id: v }),
    );
    expect(result).toMatchObject({ orders: 3, units: 30, shortage_units: 10, remaining: 0 });

    const rows = await allocationsOf(raw);
    expect(rows.every((row) => row.kind === 'stock' && row.source === 'preorder_conversion')).toBe(
      true,
    );
    const byLine = new Map(rows.map((row) => [row.order_line_id, row]));
    const [first, second, third] = lines.map((l) =>
      byLine.get(decodePublicId('orl', l.line) ?? ''),
    );
    expect([first?.quantity, first?.quantity_backordered]).toEqual([10, 0]);
    expect([second?.quantity, second?.quantity_backordered]).toEqual([12, 2]);
    expect([third?.quantity, third?.quantity_backordered]).toEqual([8, 8]);

    const shortages = (await app.eventsOf('stock.preorder_shortage')).filter(
      (event) => (event.data as { variant_id: string }).variant_id === v,
    );
    expect(shortages.map((event) => (event.data as { quantity: number }).quantity).sort()).toEqual(
      [2, 8].sort(),
    );
    const converted = (await app.eventsOf('inventory.preorder.converted')).filter(
      (event) => (event.data as { variant_id: string }).variant_id === v,
    );
    expect(converted).toHaveLength(1);
  });

  it('the scheduled job converts a variant whose preorder was switched off', async () => {
    const { raw } = await setup();
    await query(sql`update product_variant set is_preorder = false where id = ${raw}`);
    await preorderConverter(resolveInventoryDependencies()).tick();
    const rows = await allocationsOf(raw);
    expect(rows.some((row) => row.kind === 'preorder')).toBe(false);
    expect(rows.reduce((sum, row) => sum + row.quantity, 0)).toBe(30);
    expect(rows.reduce((sum, row) => sum + row.quantity_backordered, 0)).toBe(10);
  });
});
