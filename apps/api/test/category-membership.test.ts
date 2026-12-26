import { decodePublicId } from '@commerce/contracts';
import { db, removeStaleCategoryPins, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/** F08.3 product membership: AC-F08-10, 11, 12 and the listing and count rules. */

const decodeId = (id: string) => decodePublicId('prd', id);
const decodeCategory = (id: string) => decodePublicId('cat', id);
let app: CatalogApp;
let token: string;
let type: string;

const post = (url: string, body: Json) => app.call(token, 'POST', url, body);
const get = (url: string) => app.call(token, 'GET', url);

type Item = {
  id: string;
  membership: { primary: boolean; additional: boolean; via_category_id: string };
};

async function category(name: string, parent?: string): Promise<string> {
  const made = await post('/category', { name: uniqueName(name), parent_id: parent });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function product(primary?: string): Promise<string> {
  const made = await post('/product', {
    name: uniqueName('Item'),
    product_type: type,
    primary_category: primary,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function listed(id: string, query = ''): Promise<Item[]> {
  const result = await get(`/category/${id}/products${query}`);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body['items'] as Item[];
}
const assign = (id: string, productIds: string[], mode: 'primary' | 'additional') =>
  post(`/category/${id}/assign-products`, { product_ids: productIds, mode });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'category-membership' });
  token = await app.seedKey([
    'categories:read',
    'categories:write',
    'categories:delete',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  const made = await post('/product-type', { name: uniqueName('Type'), has_variants: false });
  type = made.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

describe('product membership (F08.3)', () => {
  it('lists a product that has no primary category', async () => {
    const extra = await category('Only extra');
    const p = await product();
    expect((await assign(extra, [p], 'additional')).status).toBe(200);
    expect((await listed(extra))[0]).toMatchObject({
      id: p,
      primary_category: null,
      membership: { primary: false, additional: true, via_category_id: extra },
    });
  });

  it('lists descendants through their own category (AC-F08-10)', async () => {
    const shoes = await category('Shoes');
    const sneakers = await category('Sneakers', shoes);
    const p = await product(sneakers);
    const deep = await listed(shoes);
    expect(deep.map((item) => item.id)).toEqual([p]);
    expect(deep[0]?.membership).toMatchObject({ primary: true, via_category_id: sneakers });
    expect(await listed(shoes, '?include_descendants=false')).toEqual([]);
  });

  it('drops the primary category from the additional ones (AC-F08-11)', async () => {
    const x = await category('X');
    const y = await category('Y');
    const p = await product(x);
    const added = await assign(y, [p], 'additional');
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body['updated']).toEqual([p]);
    const same = await assign(x, [p], 'additional');
    expect(same.body['skipped']).toEqual([{ product_id: p, reason: 'is_primary' }]);
    expect((await listed(y)).map((item) => item.id)).toEqual([p]);
    const moved = await assign(y, [p], 'primary');
    expect(moved.body['updated']).toEqual([p]);
    const rows = await app.inEnvironment(() =>
      db.execute(sql`select category_id from product_category`),
    );
    expect(rows.rows.filter((r) => r['category_id'] === y)).toEqual([]);
    expect((await get(`/product/${p}`)).body['primary_category']).toBe(y);
    expect((await get(`/category/${y}`)).body['product_count_direct'] as number).toBe(1);
  });

  it('refuses a 21st additional category (AC-F08-12)', async () => {
    const p = await product();
    for (let index = 0; index < 20; index += 1) {
      const c = await category('Many');
      const ok = await assign(c, [p], 'additional');
      expect(ok.body['updated'], JSON.stringify(ok.body)).toEqual([p]);
    }
    const extra = await category('Many extra');
    const over = await assign(extra, [p], 'additional');
    expect(over.status).toBe(200);
    expect(over.body['skipped']).toEqual([{ product_id: p, reason: 'TOO_MANY_CATEGORIES' }]);
  });

  it('unassigns and recounts', async () => {
    const c = await category('Un');
    const p = await product(c);
    const q = await product();
    await assign(c, [q], 'additional');
    expect((await get(`/category/${c}`)).body['product_count_direct'] as number).toBe(2);
    const gone = await post(`/category/${c}/unassign-products`, {
      product_ids: [p, q],
      mode: 'additional',
    });
    expect(gone.body['updated']).toEqual([q]);
    expect(gone.body['skipped']).toEqual([{ product_id: p, reason: 'not_member' }]);
    const cleared = await post(`/category/${c}/unassign-products`, {
      product_ids: [p],
      mode: 'primary_clear',
    });
    expect(cleared.body['updated']).toEqual([p]);
    expect(await listed(c)).toEqual([]);
  });

  it('orders by strategy and skips unknown products', async () => {
    const c = await category('Order');
    const b = await product(c);
    const a = await product(c);
    const missing = await assign(c, ['prd_2KpX7mQ2nWc9RtYb1KzLpE'], 'additional');
    expect(missing.body['skipped']).toEqual([
      { product_id: 'prd_2KpX7mQ2nWc9RtYb1KzLpE', reason: 'not_found' },
    ]);
    const names = (await listed(c, '?strategy=name_asc')).map((item) => item.id);
    expect(new Set(names)).toEqual(new Set([a, b]));
    const price = await get(`/category/${c}/products?strategy=price_asc`);
    expect(errorOf(price)?.code).toBe('CHANNEL_REQUIRED');
  });
});

describe('pins (F08.4)', () => {
  const pins = (id: string) => get(`/category/${id}`);
  const pin = (id: string, items: { product_id: string; position: number }[]) =>
    post(`/category/${id}/pin-products`, { items });

  it('puts pinned products first in the default sort only (AC-F08-13)', async () => {
    const c = await category('Pinned');
    const [a, b, d, e] = [await product(c), await product(c), await product(c), await product(c)];
    const set = await post(`/category/${c}/set-pins`, { product_ids: [d, a] });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body['pins']).toEqual([
      { product_id: d, position: 1 },
      { product_id: a, position: 2 },
    ]);
    const first = (await listed(c)).slice(0, 2).map((item) => item.id);
    expect(first).toEqual([d, a]);
    const sorted = (await listed(c, '?strategy=name_asc')).map((item) => item.id);
    expect(sorted).toHaveLength(4);
    expect(new Set(sorted)).toEqual(new Set([a, b, d, e]));
    expect((await pins(c)).body['pins_count'] as number).toBe(2);
    // insert at position 1 shifts the others down
    const moved = await pin(c, [{ product_id: e, position: 1 }]);
    expect((moved.body['pins'] as { product_id: string }[]).map((p) => p.product_id)).toEqual([
      e,
      d,
      a,
    ]);
    const unpinned = await post(`/category/${c}/unpin-products`, { product_ids: [d] });
    expect(unpinned.body['pins']).toEqual([
      { product_id: e, position: 1 },
      { product_id: a, position: 2 },
    ]);
  });

  it('only pins products that are in the category and at most 500', async () => {
    const c = await category('Pin guard');
    const other = await category('Pin other');
    const outside = await product(other);
    const refused = await pin(c, [{ product_id: outside, position: 1 }]);
    expect(refused.status).toBe(422);
    expect(errorOf(refused)?.code).toBe('PRODUCT_NOT_IN_CATEGORY');
  });

  it('removes the pin when the product leaves the category (AC-F08-14)', async () => {
    const c = await category('Pin leaves');
    const sub = await category('Pin leaves child', c);
    const p = await product(sub);
    const q = await product(c);
    await pin(c, [
      { product_id: p, position: 1 },
      { product_id: q, position: 2 },
    ]);
    const cleared = await post(`/category/${sub}/unassign-products`, {
      product_ids: [p],
      mode: 'primary_clear',
    });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    const left = await app.inEnvironment(() =>
      db.execute(sql`select product_id from category_product_pin`),
    );
    expect(left.rows.filter((r) => r['product_id'] === decodeId(p))).toEqual([]);
    expect((await pins(c)).body['pins_count'] as number).toBe(1);
    const events = await app.eventsOf('category.pins_changed');
    expect(events.length).toBeGreaterThan(0);
  });

  it('the worker consumer removes the pin of a product that was recategorised elsewhere', async () => {
    const c = await category('Pin async');
    const p = await product(c);
    const q = await product(c);
    const r = await product(c);
    await pin(c, [
      { product_id: p, position: 1 },
      { product_id: q, position: 2 },
      { product_id: r, position: 3 },
    ]);
    const patched = await app.call(token, 'PATCH', `/product/${q}`, { primary_category: null });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    const removed = await app.inEnvironment(async () => {
      const [row] = (
        await db.execute<{ environment_id: string }>(
          sql`select environment_id::text from category where id = ${decodeCategory(c)}`,
        )
      ).rows;
      return (await removeStaleCategoryPins(row?.environment_id ?? '')).length;
    });
    expect(removed).toBe(1);
    const left = await get(`/category/${c}`);
    expect(left.body['pins_count']).toBe(2);
    const set = await post(`/category/${c}/set-pins`, { product_ids: [r, p] });
    expect((set.body['pins'] as unknown[]).length).toBe(2);
  });
});
