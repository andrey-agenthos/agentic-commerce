import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/** F08.13: the operations behind the MCP composites (AC-F08-51 rides on the generic F04 confirmation flow). */

let app: CatalogApp;
let admin: string;
let pl: { uuid: string; id: string };
let type: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'catalog-composites' });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
  });
  admin = await app.seedKey([
    'categories:read',
    'categories:write',
    'categories:delete',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
  ]);
  type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 180_000);
afterAll(() => app.stop());

describe('category composites (F08.13)', () => {
  it('imports a nested tree, reusing nodes that exist', async () => {
    const tree = [
      {
        name: 'Shoes',
        slug: 'cmp-shoes',
        children: [
          { name: 'Sneakers', slug: 'cmp-sneakers' },
          { name: 'Boots', slug: 'cmp-boots' },
        ],
      },
    ];
    const first = ok<{ created: number; existing: number; ids: { path: string; id: string }[] }>(
      await post('/category/tree_import', { nodes: tree }),
    );
    expect(first.created).toBe(3);
    expect(first.ids.map((i) => i.path)).toEqual([
      'cmp-shoes',
      'cmp-shoes/cmp-sneakers',
      'cmp-shoes/cmp-boots',
    ]);
    const second = ok<{ created: number; existing: number }>(
      await post('/category/tree_import', { nodes: tree }),
    );
    expect(second).toMatchObject({ created: 0, existing: 3 });
  });

  it('lists uncategorized products and suggests categories by name', async () => {
    const made = ok<{ id: string }>(
      await post('/product', {
        product_type: type,
        name: uniqueName('Leather Boots'),
        status: 'draft',
        variants: [{ sku: `CMP-${String(Math.random()).slice(2, 10)}` }],
      }),
      201,
    );
    const listed = ok<{ items: { id: string }[] }>(await post('/catalog/find_uncategorized', {}));
    expect(listed.items.map((i) => i.id)).toContain(made.id);
    const suggested = ok<{
      items: { product_id: string; suggestions: { slug_path: string }[] }[];
    }>(await post('/category/suggest_for_products', { product_ids: [made.id] }));
    expect(suggested.items[0]?.suggestions[0]?.slug_path).toBe('cmp-shoes/cmp-boots');
  });
});
