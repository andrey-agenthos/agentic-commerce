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
 * F10.10 stocktakes: AC-F10-23 (movements between snapshot and count are no variance), AC-F10-24
 * (a real shortfall posts a `stocktake` movement), AC-F10-25 (overlapping open stocktakes), blind
 * counts and the pending-lines guard.
 */

let app: CatalogApp;
let admin: string;
let counter: string;
let typeId: string;
let wh: string;

const post = (url: string, body: Json = {}, token = admin) => app.call(token, 'POST', url, body);
const get = (url: string, token = admin) => app.call(token, 'GET', url);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Line = {
  id: string;
  variant_id: string;
  expected_quantity: number | null;
  adjustment_quantity: number | null;
  status: string;
};
type Take = {
  id: string;
  number: string;
  status: string;
  lines: Line[];
  variance_units_net: number;
};

const variant = async (onHand: number) => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `ST-${randomUUID().slice(0, 8)}` }],
  });
  const id = ok<{ variants: { id: string }[] }>(made, 201).variants[0]?.id ?? '';
  await adjust(id, onHand, 'found');
  return id;
};
const adjust = async (variantId: string, delta: number, reason: string) =>
  ok(
    await post('/inventory/adjust', {
      items: [{ variant_id: variantId, warehouse_id: wh, delta, reason_code: reason }],
    }),
  );
const flt = (value: Json) => encodeURIComponent(JSON.stringify(value));
const stockOf = async (variantId: string) =>
  ok<{ items: { id: string; quantity_on_hand: number }[] }>(
    await get(
      `/stock?filter=${flt({ and: [{ variant_id: { eq: variantId } }, { warehouse_id: { eq: wh } }] })}`,
    ),
  ).items[0];

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-stocktakes' });
  const base = [
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:stocktake',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ];
  admin = await app.seedKey([...base, 'inventory:stocktake_approve']);
  counter = await app.seedKey(['inventory:read', 'inventory:stocktake']);
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
  wh = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Count WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
    }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('stocktakes (F10.10)', () => {
  it('posts only real variances and guards overlapping scopes (AC-F10-23, 24, 25)', async () => {
    const exact = await variant(50);
    const short = await variant(50);
    const created = ok<{ id: string; estimated_line_count: number }>(
      await post('/stocktake', {
        warehouse_id: wh,
        name: 'Aisle A',
        scope: { type: 'partial', variant_ids: [exact, short] },
      }),
      201,
    );
    expect(created.estimated_line_count).toBe(2);
    ok(await post(`/stocktake/${created.id}/start`));

    // AC-F10-25: a second stocktake over one of the same rows cannot start.
    const other = ok<{ id: string }>(
      await post('/stocktake', {
        warehouse_id: wh,
        name: 'Overlap',
        scope: { type: 'partial', variant_ids: [exact] },
      }),
      201,
    );
    const conflict = await post(`/stocktake/${other.id}/start`);
    expect(conflict.status).toBe(409);
    expect(errorOf(conflict)?.code).toBe('STOCKTAKE_SCOPE_CONFLICT');

    // 3 units of each leave after the snapshot, before the shelf is counted.
    await adjust(exact, -3, 'damaged');
    await adjust(short, -3, 'damaged');

    // Blind count: the counter does not see the expected quantities.
    const blind = ok<Take>(await get(`/stocktake/${created.id}`, counter));
    expect(blind.lines.every((line) => line.expected_quantity === null)).toBe(true);

    ok(
      await post(
        `/stocktake/${created.id}/record-counts`,
        {
          counts: [
            { variant_id: exact, counted_quantity: 47 },
            { variant_id: short, counted_quantity: 45 },
          ],
        },
        counter,
      ),
    );
    ok(await post(`/stocktake/${created.id}/submit`, {}, counter));
    const done = ok<Take & { batch_id: string }>(await post(`/stocktake/${created.id}/complete`));
    expect(done.status).toBe('completed');
    const byVariant = new Map(done.lines.map((line) => [line.variant_id, line]));
    expect(byVariant.get(exact)?.adjustment_quantity).toBe(0);
    expect(byVariant.get(short)?.adjustment_quantity).toBe(-2);
    expect(done.variance_units_net).toBe(-2);
    expect((await stockOf(exact))?.quantity_on_hand).toBe(47);
    expect((await stockOf(short))?.quantity_on_hand).toBe(45);

    const shortStock = await stockOf(short);
    const moves = ok<{ items: { reason: string; on_hand_delta: number }[] }>(
      await get(`/stock-movement?filter=${flt({ stock_id: { eq: shortStock?.id ?? '' } })}`),
    ).items;
    expect(moves.filter((move) => move.reason === 'stocktake')).toEqual([
      expect.objectContaining({ on_hand_delta: -2 }),
    ]);
    const exactStock = await stockOf(exact);
    const exactMoves = ok<{ items: { reason: string }[] }>(
      await get(`/stock-movement?filter=${flt({ stock_id: { eq: exactStock?.id ?? '' } })}`),
    ).items;
    expect(exactMoves.some((move) => move.reason === 'stocktake')).toBe(false);
  });

  it('needs a policy for uncounted lines', async () => {
    const counted = await variant(5);
    const skipped = await variant(7);
    const take = ok<{ id: string }>(
      await post('/stocktake', {
        warehouse_id: wh,
        name: 'Partial',
        scope: { type: 'partial', variant_ids: [counted, skipped] },
      }),
      201,
    );
    expect(errorOf(await post(`/stocktake/${take.id}/submit`))?.code).toBe('STATE_TRANSITION');
    ok(await post(`/stocktake/${take.id}/start`));
    expect(errorOf(await post(`/stocktake/${take.id}/submit`))?.code).toBe('NOTHING_COUNTED');
    ok(
      await post(`/stocktake/${take.id}/record-counts`, {
        counts: [{ variant_id: counted, counted_quantity: 6 }],
      }),
    );
    ok(await post(`/stocktake/${take.id}/submit`));
    const pending = await post(`/stocktake/${take.id}/complete`);
    expect(errorOf(pending)?.code).toBe('PENDING_LINES');
    const done = ok<Take>(
      await post(`/stocktake/${take.id}/complete`, { uncounted_policy: 'skip' }),
    );
    expect(done.lines.find((line) => line.variant_id === skipped)?.status).toBe('skipped');
    expect((await stockOf(counted))?.quantity_on_hand).toBe(6);
    expect((await stockOf(skipped))?.quantity_on_hand).toBe(7);
  });

  it('lists by status and name with the total, and returns public ids in the scope', async () => {
    const v = await variant(3);
    const name = uniqueName('Shelf 100%');
    const take = ok<{ id: string; scope: Json }>(
      await post('/stocktake', {
        warehouse_id: wh,
        name,
        scope: { type: 'partial', variant_ids: [v], product_type_ids: [typeId] },
      }),
      201,
    );
    expect(take.scope).toEqual({ type: 'partial', variant_ids: [v], product_type_ids: [typeId] });
    const list = async (filter: Json) =>
      ok<{ items: { id: string }[]; total_count: number }>(
        await get(
          `/stocktake?include_total=true&search=${encodeURIComponent(name)}&filter=${flt(filter)}`,
        ),
      );
    const drafts = await list({ status: { in: ['draft', 'counting'] } });
    expect(drafts.items.map((item) => item.id)).toEqual([take.id]);
    expect(drafts.total_count).toBe(1);
    expect((await list({ status: { in: ['completed'] } })).items).toEqual([]);
    // The scope as returned can be sent back.
    ok(await app.call(admin, 'PATCH', `/stocktake/${take.id}`, { scope: take.scope }));
  });
});
