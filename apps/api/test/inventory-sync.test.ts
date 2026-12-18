import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InventoryConnections, SyncConnection } from '../src/inventory/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.14 external sync: AC-F10-32 (absolute sync compensates platform fulfillments since `as_of`),
 * AC-F10-33 (stale snapshots are skipped), per-item idempotency, delta mode and the guard on
 * warehouses mastered by a connection.
 */

const CONNECTION = randomUUID();
let mastered = '';

class FakeConnections implements InventoryConnections {
  find(id: string): Promise<SyncConnection | null> {
    return Promise.resolve(
      id === CONNECTION
        ? { id, active: true, settings: { erp_handles_platform_orders: true } }
        : null,
    );
  }
  blockingAdjustments(warehouseId: string): Promise<string[]> {
    return Promise.resolve(warehouseId === mastered ? [CONNECTION] : []);
  }
}

let app: CatalogApp;
let admin: string;
let connector: string;
let typeId: string;
let wh: string;

const post = (url: string, body: Json = {}, token = admin) => app.call(token, 'POST', url, body);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

const warehouse = async () =>
  ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Sync WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
    }),
    201,
  ).id;

const variant = async () => {
  const sku = `SY-${randomUUID().slice(0, 8)}`;
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku }],
  });
  return { id: ok<{ variants: { id: string }[] }>(made, 201).variants[0]?.id ?? '', sku };
};

const flt = (value: Json) => encodeURIComponent(JSON.stringify(value));
const stockOf = async (variantId: string, warehouseId: string) =>
  ok<{ items: { id: string; quantity_on_hand: number }[] }>(
    await app.call(
      admin,
      'GET',
      `/stock?filter=${flt({ and: [{ variant_id: { eq: variantId } }, { warehouse_id: { eq: warehouseId } }] })}`,
    ),
  ).items[0];

type SyncBody = {
  applied: number;
  skipped: number;
  items: { status: string; delta: number | null; code: string | null }[];
};
const sync = (body: Json) =>
  post(
    '/inventory/sync-levels',
    { connection_id: encodePublicId('con', CONNECTION), ...body },
    connector,
  );

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'inventory-sync',
    inventory: { connections: new FakeConnections() },
  });
  admin = await app.seedKey([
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
  connector = await app.seedKey(['inventory:sync']);
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
  wh = await warehouse();
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('external stock sync (F10.14)', () => {
  it('compensates platform fulfillments and skips stale snapshots (AC-F10-32, 33)', async () => {
    const v = await variant();
    ok(
      await post('/inventory/adjust', {
        items: [{ variant_id: v.id, warehouse_id: wh, delta: 50, reason_code: 'found' }],
      }),
    );
    const asOf = new Date(Date.now() - 60 * 60 * 1000);
    // 4 units fulfilled on the platform after the ERP's snapshot.
    const stock = await stockOf(v.id, wh);
    await app.inEnvironment(async () => {
      await db.insert(schema.stockMovement).values({
        id: newId(),
        environment_id: app.env.id,
        stock_id: stock?.id ? (decodePublicId('stk', stock.id) ?? '') : '',
        variant_id: decodePublicId('var', v.id) ?? '',
        warehouse_id: decodePublicId('wh', wh) ?? '',
        reason: 'fulfillment',
        on_hand_delta: -4,
        allocated_delta: 0,
        incoming_delta: 0,
        on_hand_after: 46,
        allocated_after: 0,
        actor_type: 'system',
      });
      await db
        .update(schema.stock)
        .set({ quantity_on_hand: 46 })
        .where(sql`${schema.stock.id} = ${decodePublicId('stk', stock?.id ?? '') ?? ''}`);
    });

    const first = ok<SyncBody>(
      await sync({
        items: [
          {
            sku: v.sku,
            warehouse: wh,
            quantity: 100,
            as_of: asOf.toISOString(),
            external_event_id: 'erp-1',
          },
        ],
      }),
    );
    expect(first.items[0]).toMatchObject({ status: 'applied', delta: 50 });
    expect((await stockOf(v.id, wh))?.quantity_on_hand).toBe(96);

    const again = ok<SyncBody>(
      await sync({
        items: [
          {
            sku: v.sku,
            warehouse: wh,
            quantity: 100,
            as_of: asOf.toISOString(),
            external_event_id: 'erp-1',
          },
        ],
      }),
    );
    expect(again.items[0]?.status).toBe('duplicate');

    const stale = ok<SyncBody>(
      await sync({
        items: [
          {
            sku: v.sku,
            warehouse: wh,
            quantity: 10,
            as_of: new Date(asOf.getTime() - 60_000).toISOString(),
          },
        ],
      }),
    );
    expect(stale.items[0]).toMatchObject({ status: 'skipped', code: 'STALE_SNAPSHOT' });
    expect((await stockOf(v.id, wh))?.quantity_on_hand).toBe(96);

    const delta = ok<SyncBody>(
      await sync({
        mode: 'delta',
        items: [
          { sku: v.sku, warehouse: wh, quantity: 5 },
          { sku: 'NOPE-404', warehouse: wh, quantity: 1 },
        ],
      }),
    );
    expect(delta.items.map((item) => item.status)).toEqual(['applied', 'error']);
    expect(delta.items[1]?.code).toBe('UNKNOWN_SKU');
    expect((await stockOf(v.id, wh))?.quantity_on_hand).toBe(101);
    expect((await app.eventsOf('inventory.synced')).length).toBeGreaterThanOrEqual(4);
  });

  it('blocks manual adjustments in a mastered warehouse', async () => {
    const erpWarehouse = await warehouse();
    mastered = decodePublicId('wh', erpWarehouse) ?? '';
    const v = await variant();
    const refused = await post('/inventory/adjust', {
      items: [{ variant_id: v.id, warehouse_id: erpWarehouse, delta: 3, reason_code: 'found' }],
    });
    expect(errorOf(refused)?.code).toBe('WAREHOUSE_EXTERNALLY_MANAGED');
    const synced = ok<SyncBody>(
      await sync({
        mode: 'delta',
        items: [{ variant_id: v.id, warehouse: erpWarehouse, quantity: 3 }],
      }),
    );
    expect(synced.applied).toBe(1);
  });
});
