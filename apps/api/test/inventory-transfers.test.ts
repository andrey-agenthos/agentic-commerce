import { randomUUID } from 'node:crypto';
import { encodePublicId } from '@commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.9 stock transfers: AC-F10-21 (ship, partial receipt with damage, close), AC-F10-22 (no cancel
 * once received), cancel of a shipped transfer, insufficient stock and same-warehouse checks.
 */

let app: CatalogApp;
let admin: string;
let typeId: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Line = {
  id: string;
  quantity_received: number;
  quantity_damaged: number;
  quantity_lost: number;
  quantity_remaining: number;
};
type Transfer = { id: string; number: string; status: string; total_lost: number; lines: Line[] };
type StockBody = { quantity_on_hand: number; quantity_incoming: number };

const warehouse = async () =>
  ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Transfer WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
    }),
    201,
  ).id;

const variant = async (onHand: number, at: string) => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `TR-${randomUUID().slice(0, 8)}` }],
  });
  const id = ok<{ variants: { id: string }[] }>(made, 201).variants[0]?.id ?? '';
  ok(
    await post('/inventory/adjust', {
      items: [{ variant_id: id, warehouse_id: at, delta: onHand, reason_code: 'found' }],
    }),
  );
  return id;
};

const flt = (value: Json) => encodeURIComponent(JSON.stringify(value));
const stockOf = async (variantId: string, warehouseId: string) => {
  const listed = ok<{ items: StockBody[] }>(
    await get(
      `/stock?filter=${flt({ and: [{ variant_id: { eq: variantId } }, { warehouse_id: { eq: warehouseId } }] })}`,
    ),
  );
  return listed.items[0] ?? { quantity_on_hand: 0, quantity_incoming: 0 };
};

let a: string;
let b: string;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-transfers' });
  admin = await app.seedKey([
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:transfer',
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
  a = await warehouse();
  b = await warehouse();
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('stock transfers (F10.9)', () => {
  it('ships, receives with damage and closes (AC-F10-21, AC-F10-22)', async () => {
    const v = await variant(20, a);
    const created = ok<Transfer>(
      await post('/stock-transfer', {
        source_warehouse_id: a,
        destination_warehouse_id: b,
        lines: [{ variant_id: v, quantity: 10 }],
      }),
      201,
    );
    expect(created.number).toMatch(/^TR-\d{5}$/);
    expect(created.status).toBe('draft');

    ok(await post(`/stock-transfer/${created.id}/ship`, { carrier: 'BH Pošta' }));
    expect((await stockOf(v, a)).quantity_on_hand).toBe(10);
    expect((await stockOf(v, b)).quantity_incoming).toBe(10);

    const lineId = created.lines[0]?.id ?? '';
    const partial = ok<Transfer>(
      await post(`/stock-transfer/${created.id}/receive`, {
        items: [{ line_id: lineId, received: 7, damaged: 1 }],
      }),
    );
    expect(partial.status).toBe('partially_received');
    expect(await stockOf(v, b)).toMatchObject({ quantity_on_hand: 7, quantity_incoming: 2 });

    const over = await post(`/stock-transfer/${created.id}/receive`, {
      items: [{ line_id: lineId, received: 3 }],
    });
    expect(errorOf(over)?.code).toBe('RECEIVE_EXCEEDS_REMAINING');

    const cancel = await post(`/stock-transfer/${created.id}/cancel`, {});
    expect(cancel.status).toBe(409);
    expect(errorOf(cancel)?.code).toBe('TRANSFER_PARTIALLY_RECEIVED');

    const closed = ok<Transfer>(await post(`/stock-transfer/${created.id}/close`, {}));
    expect(closed.status).toBe('received');
    expect(closed.lines[0]).toMatchObject({ quantity_lost: 2, quantity_remaining: 0 });
    expect((await stockOf(v, b)).quantity_incoming).toBe(0);

    const events = (await app.eventsOf('inventory.transfer.received')).map(
      (event) => event.data as Json,
    );
    expect(events.some((data) => data['id'] === created.id && data['is_complete'] === false)).toBe(
      true,
    );
    expect(
      (await app.eventsOf('inventory.transfer.closed')).some(
        (event) => (event.data as Json)['id'] === created.id,
      ),
    ).toBe(true);
  });

  it('cancels a shipped transfer back to the source and refuses short stock', async () => {
    const v = await variant(5, a);
    const shipped = ok<Transfer>(
      await post('/stock-transfer', {
        source_warehouse_id: a,
        destination_warehouse_id: b,
        lines: [{ variant_id: v, quantity: 4 }],
        ship_now: true,
      }),
      201,
    );
    expect(shipped.status).toBe('in_transit');
    expect((await stockOf(v, a)).quantity_on_hand).toBe(1);
    const cancelled = ok<Transfer>(await post(`/stock-transfer/${shipped.id}/cancel`, {}));
    expect(cancelled.status).toBe('cancelled');
    expect((await stockOf(v, a)).quantity_on_hand).toBe(5);
    expect((await stockOf(v, b)).quantity_incoming).toBe(0);

    const tooMany = ok<Transfer>(
      await post('/stock-transfer', {
        source_warehouse_id: a,
        destination_warehouse_id: b,
        lines: [{ variant_id: v, quantity: 6 }],
      }),
      201,
    );
    const short = await post(`/stock-transfer/${tooMany.id}/ship`, {});
    expect(short.status).toBe(409);
    expect(errorOf(short)?.code).toBe('TRANSFER_INSUFFICIENT_STOCK');

    const same = await post('/stock-transfer', {
      source_warehouse_id: a,
      destination_warehouse_id: a,
      lines: [{ variant_id: v, quantity: 1 }],
    });
    expect(errorOf(same)?.code).toBe('SAME_WAREHOUSE');

    const received = ok<Transfer>(
      await post('/stock-transfer', {
        source_warehouse_id: a,
        destination_warehouse_id: b,
        lines: [{ variant_id: v, quantity: 2 }],
        ship_now: true,
      }),
      201,
    );
    const done = ok<Transfer>(await post(`/stock-transfer/${received.id}/receive-all`, {}));
    expect(done.status).toBe('received');
    expect((await stockOf(v, b)).quantity_on_hand).toBe(2);
    const listed = ok<{ items: Transfer[] }>(
      await get(`/stock-transfer?status=received&variant_id=${v}`),
    );
    expect(listed.items.map((item) => item.id)).toEqual([received.id]);
  });

  it('lists by several statuses, overdue arrival, SKU and total, and names the lines', async () => {
    const v = await variant(9, a);
    const make = async (body: Json) =>
      ok<Transfer>(
        await post('/stock-transfer', {
          source_warehouse_id: a,
          destination_warehouse_id: b,
          lines: [{ variant_id: v, quantity: 1 }],
          ...body,
        }),
        201,
      );
    const late = await make({ ship_now: true, expected_arrival_on: '2020-01-02' });
    const draft = await make({ expected_arrival_on: '2020-01-02' });
    const onTime = await make({ ship_now: true, expected_arrival_on: '2999-01-02' });
    const sku = (late.lines[0] as unknown as { sku: string }).sku;
    expect((late.lines[0] as unknown as { name: string }).name).toMatch(/^Item/);

    type Listed = { items: Transfer[]; total_count: number };
    const list = async (filter: Json) =>
      ok<Listed>(
        await get(`/stock-transfer?include_total=true&search=${sku}&filter=${flt(filter)}`),
      );
    const open = await list({ status: { in: ['draft', 'in_transit'] } });
    expect(open.items.map((item) => item.id)).toEqual([onTime.id, draft.id, late.id]);
    expect(open.total_count).toBe(3);
    const overdue = await list({ is_overdue: { eq: true } });
    expect(overdue.items.map((item) => item.id)).toEqual([late.id]);
    expect((await list({ source_warehouse_id: { in: [b] } })).total_count).toBe(0);
  });
});
