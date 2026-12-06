import { decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CategoryReference,
  CategoryReferences,
  RedirectRequest,
  RedirectService,
} from '../src/categories/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F08.1 category core and F08.2 tree operations over the API: the tree invariants (AC-F08-01, 02,
 * 03, 04, 05, 06), delete with strategies, dependencies and dry runs (AC-F08-07, 08, 09), the
 * slugs, translations and effective values (AC-F08-19 data), permissions and events.
 */

class FakeRedirects implements RedirectService {
  readonly created: RedirectRequest[] = [];
  create(redirects: readonly RedirectRequest[]): Promise<void> {
    this.created.push(...redirects);
    return Promise.resolve();
  }
}

class FakeReferences implements CategoryReferences {
  readonly references = new Map<string, CategoryReference[]>();
  readonly removed: string[][] = [];
  find(ids: readonly string[]): Promise<CategoryReference[]> {
    return Promise.resolve(ids.flatMap((id) => this.references.get(id) ?? []));
  }
  remove(ids: readonly string[]): Promise<void> {
    this.removed.push([...ids]);
    return Promise.resolve();
  }
}

const redirects = new FakeRedirects();
const references = new FakeReferences();
let app: CatalogApp;
let token: string;
let reader: string;
let discounts: string;

const post = (url: string, body: Json) => app.call(token, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(token, 'PATCH', url, body);
const get = (url: string) => app.call(token, 'GET', url);
const del = (url: string, body: Json = {}) => app.call(token, 'DELETE', url, body);

type CategoryBody = {
  id: string;
  name: string;
  slug: string;
  slug_path: string;
  depth: number;
  sort_order: number;
  parent: { id: string; name: string } | null;
  ancestors: { id: string; slug: string }[];
  children_count: number;
  is_visible: boolean;
  effective_visibility: boolean;
  default_sort: string | null;
  effective_default_sort: string;
  version: number;
  translations: { locale: string; slug: string | null; slug_path: string | null }[];
};

async function make(body: Json): Promise<CategoryBody> {
  const made = await post('/category', { name: uniqueName('Cat'), ...body });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as CategoryBody;
}
async function read(id: string): Promise<CategoryBody> {
  const found = await get(`/category/${id}`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body as unknown as CategoryBody;
}
const children = async (parent: string | null): Promise<string[]> => {
  const listed = await app.call(
    token,
    'GET',
    `/category?filter=${encodeURIComponent(
      JSON.stringify(
        parent === null ? { parent_id: { is_null: true } } : { parent_id: { eq: parent } },
      ),
    )}&sort=${encodeURIComponent(JSON.stringify([{ field: 'sort_order' }]))}`,
  );
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  return (listed.body['items'] as { name: string }[]).map((item) => item.name);
};

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'categories',
    categories: { redirects, references },
  });
  await app.inEnvironment(async () => {
    await db.insert(schema.environmentLocale).values([
      { locale: 'en', is_default: true, sort_order: 0 },
      { locale: 'de', sort_order: 1 },
      { locale: 'pl', sort_order: 2 },
    ]);
  });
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
  reader = await app.seedKey(['categories:read']);
  discounts = await app.seedKey([
    'categories:read',
    'categories:write',
    'categories:delete',
    'discounts:write',
  ]);
}, 120_000);
afterAll(() => app.stop());

describe('create and read (F08.1)', () => {
  it('builds depth, path and slug path from the parent (AC-F08-01)', async () => {
    const men = await make({ name: 'Men Wear' });
    const shoes = await make({ name: 'Shoes Wear', parent_id: men.id });
    expect(men).toMatchObject({ depth: 0, parent: null, slug_path: 'men-wear' });
    expect(shoes.depth).toBe(1);
    expect(shoes.slug_path).toBe('men-wear/shoes-wear');
    expect(shoes.parent).toMatchObject({ id: men.id, name: 'Men Wear' });
    expect(shoes.ancestors.map((a) => a.slug)).toEqual(['men-wear']);
    const raw = await app.inEnvironment(() =>
      db
        .select({ path: schema.category.path })
        .from(schema.category)
        .where(sql`${schema.category.id} = ${decodePublicId('cat', shoes.id)}`),
    );
    expect(raw[0]?.path).toBe(
      `/${decodePublicId('cat', men.id)}/${decodePublicId('cat', shoes.id)}/`,
    );
    expect((await read(men.id)).children_count).toBe(1);
    const created = (await app.eventsOf('category.created')).filter((event) =>
      [men.id, shoes.id].includes((event.data as { id: string }).id),
    );
    expect(created).toHaveLength(2);
  });

  it('refuses the eleventh level with CATEGORY_MAX_DEPTH (AC-F08-02)', async () => {
    let parent: string | null = null;
    for (let level = 0; level < 10; level += 1) {
      parent = (await make(parent === null ? {} : { parent_id: parent })).id;
    }
    const refused = await post('/category', { name: 'Too deep', parent_id: parent });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: 'CATEGORY_MAX_DEPTH',
      details: { max_depth: 10 },
      message_key: 'errors.CATEGORY_MAX_DEPTH',
    });
  });

  it('derives the slug from the name, numbers duplicates and refuses a duplicate explicit slug', async () => {
    const first = await make({ name: 'Garden Tools' });
    const second = await make({ name: 'Garden Tools' });
    expect(first.slug).toBe('garden-tools');
    expect(second.slug).toBe('garden-tools-2');
    const taken = await post('/category', { name: 'Other', slug: 'garden-tools' });
    expect(taken.status).toBe(409);
    expect(errorOf(taken)).toMatchObject({ code: 'UNIQUE', field: 'slug' });
    const bad = await post('/category', { name: 'Other', slug: 'Not A Slug' });
    expect(errorOf(bad)).toMatchObject({ code: 'INVALID', field: 'slug' });
  });

  it('appends siblings and places a new one at a position', async () => {
    const root = await make({ name: 'Order root' });
    await make({ name: 'First', parent_id: root.id });
    await make({ name: 'Second', parent_id: root.id });
    await make({ name: 'Inserted', parent_id: root.id, position: 1 });
    expect(await children(root.id)).toEqual(['First', 'Inserted', 'Second']);
  });

  it('resolves slug: and ext: references and keeps external references unique', async () => {
    const made = await make({ name: 'Referenced', external_reference: 'ERP-1033' });
    expect((await get('/category/slug:referenced')).body['id']).toBe(made.id);
    expect((await get('/category/ext:ERP-1033')).body['id']).toBe(made.id);
    const dup = await post('/category', { name: 'Again', external_reference: 'ERP-1033' });
    expect(errorOf(dup)).toMatchObject({ code: 'UNIQUE', field: 'external_reference' });
    expect((await get('/category/slug:nothing-here')).status).toBe(404);
  });

  it('computes effective visibility and the inherited default sort (BR-F08-06, 15)', async () => {
    const top = await make({ name: 'Visible top', default_sort: 'newest' });
    const mid = await make({ name: 'Visible mid', parent_id: top.id });
    const leaf = await make({ name: 'Visible leaf', parent_id: mid.id });
    expect(leaf.effective_default_sort).toBe('newest');
    expect(
      (await make({ name: 'Own sort', parent_id: top.id, default_sort: 'price_asc' }))
        .effective_default_sort,
    ).toBe('price_asc');
    expect((await make({ name: 'Plain root' })).effective_default_sort).toBe('best_selling');
    await patch(`/category/${mid.id}`, { is_visible: false });
    const hidden = await read(leaf.id);
    expect(hidden.is_visible).toBe(true);
    expect(hidden.effective_visibility).toBe(false);
    expect((await read(mid.id)).effective_visibility).toBe(false);
    expect((await read(top.id)).effective_visibility).toBe(true);
  });

  it('checks fields: manual sort, facet config, layout key, canonical url, assets', async () => {
    const manual = await post('/category', { name: 'x', default_sort: 'manual' });
    expect(manual.status).toBe(422);
    const facets = await post('/category', {
      name: 'x',
      facet_config: {
        mode: 'inherit',
        facets: [{ type: 'price', display: 'range_slider' }],
        hidden: [],
      },
    });
    expect(errorOf(facets)).toMatchObject({ code: 'INVALID', field: 'facet_config.facets' });
    const hiddenOnReplace = await post('/category', {
      name: 'x',
      facet_config: { mode: 'replace', facets: [], hidden: ['atr_1'] },
    });
    expect(errorOf(hiddenOnReplace)).toMatchObject({ field: 'facet_config.hidden' });
    expect(errorOf(await post('/category', { name: 'x', layout_key: 'Not Valid' }))).toMatchObject({
      code: 'INVALID',
      field: 'layout_key',
    });
    expect(
      errorOf(await post('/category', { name: 'x', canonical_url: 'http://example.com/a' })),
    ).toMatchObject({ code: 'INVALID', field: 'canonical_url' });
    const noAsset = await post('/category', {
      name: 'x',
      background_asset_id: 'ast_2KpX7mQ2nWc9RtYb1KzLpE',
    });
    expect(errorOf(noAsset)).toMatchObject({ code: 'NOT_FOUND', field: 'background_asset_id' });
    const ok = await make({
      name: 'Rich',
      description: {
        time: 1,
        version: '2.31.0',
        blocks: [{ type: 'paragraph', data: { text: 'Everyday sneakers' } }],
      },
      facet_config: {
        mode: 'extend',
        facets: [{ type: 'price', display: 'range_slider' }],
        hidden: [],
      },
      seo_keywords: ['shoes'],
    });
    expect(ok.slug).toBe('rich');
  });

  it('updates with optimistic locking and reports the changed fields', async () => {
    const made = await make({ name: 'Locked' });
    const renamed = await patch(`/category/${made.id}`, {
      name: 'Locked renamed',
      expected_version: 1,
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body['version']).toBe(2);
    const stale = await patch(`/category/${made.id}`, { name: 'Again', expected_version: 1 });
    expect(stale.status).toBe(409);
    expect(errorOf(stale)).toMatchObject({ code: 'CONFLICT', details: { current_version: 2 } });
    const events = (await app.eventsOf('category.updated')).filter(
      (event) => (event.data as { id: string }).id === made.id,
    );
    expect(events.at(-1)?.changes).toMatchObject({ name: ['Locked', 'Locked renamed'] });
  });

  it('follows a slug change down the subtree and redirects visible categories (BR-F08-04, 12)', async () => {
    const root = await make({ name: 'Slug root' });
    const mid = await make({ name: 'Slug mid', parent_id: root.id });
    const leaf = await make({ name: 'Slug leaf', parent_id: mid.id });
    redirects.created.length = 0;
    const changed = await patch(`/category/${root.id}`, { slug: 'renamed-root' });
    expect(changed.status).toBe(200);
    expect((await read(leaf.id)).slug_path).toBe('renamed-root/slug-mid/slug-leaf');
    expect(redirects.created.map((r) => [r.from, r.to])).toEqual(
      expect.arrayContaining([
        ['/c/slug-root', '/c/renamed-root'],
        ['/c/slug-root/slug-mid/slug-leaf', '/c/renamed-root/slug-mid/slug-leaf'],
      ]),
    );
    redirects.created.length = 0;
    await patch(`/category/${root.id}`, { slug: 'quiet-root', create_redirects: false });
    expect(redirects.created).toHaveLength(0);
  });

  it('stores translations and computes localized slug paths for the subtree (§5.2)', async () => {
    const men = await make({ name: 'Herren src' });
    const shoes = await make({ name: 'Schuhe src', parent_id: men.id });
    const sneakers = await make({ name: 'Sneakers src', parent_id: shoes.id });
    const de = await patch(`/category/${men.id}`, {
      translations: [{ locale: 'de', name: 'Herren', slug: 'herren' }],
    });
    expect(de.status, JSON.stringify(de.body)).toBe(200);
    const withShoes = await patch(`/category/${shoes.id}`, {
      translations: [{ locale: 'de', name: 'Schuhe', slug: 'schuhe' }],
    });
    expect(withShoes.status).toBe(200);
    // A node without translated content still gets its localized path (a row nobody sees).
    const stored = await app.inEnvironment(() =>
      db
        .select({ slug_path: schema.categoryTranslation.slug_path })
        .from(schema.categoryTranslation)
        .where(
          sql`${schema.categoryTranslation.category_id} = ${decodePublicId('cat', sneakers.id)}
            and ${schema.categoryTranslation.locale} = 'de'`,
        ),
    );
    expect(stored[0]?.slug_path).toBe('herren/schuhe/sneakers-src');
    expect((await read(sneakers.id)).translations).toEqual([]);
    expect((await read(shoes.id)).translations.find((t) => t.locale === 'de')?.slug_path).toBe(
      'herren/schuhe',
    );
    const clash = await patch(`/category/${sneakers.id}`, {
      translations: [{ locale: 'de', slug: 'schuhe' }],
    });
    expect(clash.status).toBe(409);
    const unknown = await patch(`/category/${sneakers.id}`, {
      translations: [{ locale: 'fr', name: 'Baskets' }],
    });
    expect(errorOf(unknown)).toMatchObject({ code: 'INVALID' });
    const asDefault = await patch(`/category/${sneakers.id}`, {
      translations: [{ locale: 'en', name: 'Sneakers' }],
    });
    expect(errorOf(asDefault)).toMatchObject({ code: 'INVALID' });
  });

  it('lists, filters, searches and returns the tree', async () => {
    const root = await make({ name: 'Listing root' });
    const a = await make({ name: 'Alpha listing', parent_id: root.id });
    await make({ name: 'Beta listing', parent_id: a.id });
    const roots = await app.call(
      token,
      'GET',
      `/category?filter=${encodeURIComponent(JSON.stringify({ parent_id: { is_null: true } }))}&first=100`,
    );
    expect((roots.body['items'] as { id: string }[]).map((i) => i.id)).toContain(root.id);
    const found = await app.call(token, 'GET', '/category?search=beta%20listing');
    expect((found.body['items'] as { name: string }[]).map((i) => i.name)).toEqual([
      'Beta listing',
    ]);
    const tree = await app.call(token, 'POST', '/category/tree', { root_id: root.id });
    const nodes = tree.body['items'] as {
      name: string;
      children: { name: string; children: unknown[] }[];
    }[];
    expect(nodes[0]?.name).toBe('Listing root');
    expect(nodes[0]?.children[0]?.name).toBe('Alpha listing');
    expect(nodes[0]?.children[0]?.children).toHaveLength(1);
    const cut = await app.call(token, 'POST', '/category/tree', { root_id: root.id, max_depth: 2 });
    expect(
      (cut.body['items'] as { children: { children: unknown[] }[] }[])[0]?.children[0]?.children,
    ).toHaveLength(0);
  });

  it('needs the permissions', async () => {
    expect((await app.call(reader, 'POST', '/category', { name: 'Nope' })).status).toBe(403);
    expect((await app.call(reader, 'GET', '/category')).status).toBe(200);
    expect((await app.call(undefined, 'GET', '/category')).status).toBe(401);
    const noDelete = await app.seedKey(['categories:read', 'categories:write']);
    const made = await make({ name: 'Protected' });
    expect((await app.call(noDelete, 'DELETE', `/category/${made.id}`, {})).status).toBe(403);
  });
});

describe('move and reorder (F08.2)', () => {
  it('refuses a move under a descendant and changes nothing (AC-F08-03)', async () => {
    const men = await make({ name: 'Cycle men' });
    const shoes = await make({ name: 'Cycle shoes', parent_id: men.id });
    const sneakers = await make({ name: 'Cycle sneakers', parent_id: shoes.id });
    const refused = await post(`/category/${men.id}/move`, { parent_id: sneakers.id });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({ code: 'CATEGORY_CYCLE' });
    expect((await post(`/category/${men.id}/move`, { parent_id: men.id })).status).toBe(422);
    expect((await read(men.id)).depth).toBe(0);
    expect((await read(sneakers.id)).slug_path).toBe('cycle-men/cycle-shoes/cycle-sneakers');
  });

  it('recomputes the subtree, creates redirects and one moved event (AC-F08-04)', async () => {
    const men = await make({ name: 'Mv men' });
    const shoes = await make({ name: 'Mv shoes', parent_id: men.id });
    const sneakers = await make({ name: 'Mv sneakers', parent_id: shoes.id });
    const footwear = await make({ name: 'Mv footwear' });
    redirects.created.length = 0;
    const moved = await post(`/category/${shoes.id}/move`, { parent_id: footwear.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body['subtree_size']).toBe(2);
    const after = await read(sneakers.id);
    expect(after).toMatchObject({ depth: 2, slug_path: 'mv-footwear/mv-shoes/mv-sneakers' });
    expect(after.ancestors.map((a) => a.slug)).toEqual(['mv-footwear', 'mv-shoes']);
    expect(redirects.created.map((r) => [r.from, r.to])).toEqual(
      expect.arrayContaining([
        ['/c/mv-men/mv-shoes', '/c/mv-footwear/mv-shoes'],
        ['/c/mv-men/mv-shoes/mv-sneakers', '/c/mv-footwear/mv-shoes/mv-sneakers'],
      ]),
    );
    const events = (await app.eventsOf('category.moved')).filter(
      (event) => (event.data as { category: { id: string } }).category.id === shoes.id,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      old_parent_id: men.id,
      new_parent_id: footwear.id,
      old_slug_path: 'mv-men/mv-shoes',
      new_slug_path: 'mv-footwear/mv-shoes',
      subtree_size: 2,
      descendant_ids: [sneakers.id],
      truncated: false,
    });
    expect((await read(men.id)).children_count).toBe(0);
    expect((await read(footwear.id)).children_count).toBe(1);
    const toRoot = await post(`/category/${shoes.id}/move`, { parent_id: null });
    expect(toRoot.status).toBe(200);
    expect((await read(sneakers.id)).slug_path).toBe('mv-shoes/mv-sneakers');
  });

  it('refuses a move that would exceed ten levels (AC-F08-05)', async () => {
    let target: string | null = null;
    for (let level = 0; level < 7; level += 1) {
      target = (await make(target === null ? {} : { parent_id: target })).id;
    }
    const top = await make({ name: 'Deep top' });
    const b = await make({ name: 'Deep b', parent_id: top.id });
    const c = await make({ name: 'Deep c', parent_id: b.id });
    await make({ name: 'Deep d', parent_id: c.id });
    const deepest = await read(target as string);
    expect(deepest.depth).toBe(6);
    const refused = await post(`/category/${top.id}/move`, { parent_id: target });
    expect(errorOf(refused)).toMatchObject({ code: 'CATEGORY_MAX_DEPTH' });
    expect(errorOf(refused)?.details).toMatchObject({ max_depth: 10, required_depth: 11 });
    expect((await read(top.id)).depth).toBe(0);
    const fits = await post(`/category/${top.id}/move`, { parent_id: deepest.parent?.id });
    expect(fits.status).toBe(200);
  });

  it('places a category between siblings (AC-F08-06)', async () => {
    const root = await make({ name: 'Sib root' });
    const a = await make({ name: 'A', parent_id: root.id });
    const b = await make({ name: 'B', parent_id: root.id });
    const c = await make({ name: 'C', parent_id: root.id });
    const reordered = await post('/category/reorder', { id: c.id, position: 1 });
    expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);
    expect(await children(root.id)).toEqual(['A', 'C', 'B']);
    const full = await post('/category/reorder', {
      parent_id: root.id,
      ordered_ids: [b.id, a.id, c.id],
    });
    expect(full.status).toBe(200);
    expect(await children(root.id)).toEqual(['B', 'A', 'C']);
    const partial = await post('/category/reorder', { parent_id: root.id, ordered_ids: [a.id] });
    expect(errorOf(partial)).toMatchObject({ code: 'INVALID', field: 'ordered_ids' });
    const stranger = await make({ name: 'Stranger' });
    const mixed = await post('/category/reorder', {
      parent_id: root.id,
      ordered_ids: [a.id, b.id, stranger.id],
    });
    expect(errorOf(mixed)).toMatchObject({ code: 'INVALID' });
  });

  it('renumbers siblings when the gap between them is used up', async () => {
    const root = await make({ name: 'Gap root' });
    const first = await make({ name: 'Gap 0', parent_id: root.id });
    await make({ name: 'Gap last', parent_id: root.id });
    for (let index = 1; index <= 12; index += 1) {
      const moved = await post('/category/reorder', {
        id: (await make({ name: `Gap ${String(index)}`, parent_id: root.id })).id,
        position: 1,
      });
      expect(moved.status).toBe(200);
    }
    const names = await children(root.id);
    expect(names[0]).toBe('Gap 0');
    expect(names.at(-1)).toBe('Gap last');
    expect(names).toHaveLength(14);
    expect(first.id).toBeDefined();
  });

  it('moves several categories, ignoring those under another listed one', async () => {
    const dest = await make({ name: 'Bulk dest' });
    const a = await make({ name: 'Bulk a' });
    const aChild = await make({ name: 'Bulk a child', parent_id: a.id });
    const b = await make({ name: 'Bulk b' });
    const result = await post('/category/bulk-move', {
      ids: [a.id, aChild.id, b.id, 'cat_2KpX7mQ2nWc9RtYb1KzLpE'],
      parent_id: dest.id,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect((result.body['moved'] as { id: string }[]).map((m) => m.id).sort()).toEqual(
      [a.id, b.id].sort(),
    );
    expect(result.body['ignored']).toEqual([aChild.id]);
    expect((result.body['errors'] as { index: number }[]).map((e) => e.index)).toEqual([3]);
    expect((await read(aChild.id)).slug_path).toBe('bulk-dest/bulk-a/bulk-a-child');
  });
});

describe('delete (F08.2)', () => {
  type Made = { id: string };
  async function typeId(): Promise<string> {
    const made = await post('/product-type', { name: uniqueName('Type'), has_variants: false });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body['id'] as string;
  }
  async function productIn(category: string, type: string): Promise<Made> {
    const made = await post('/product', {
      name: uniqueName('Item'),
      product_type: type,
      primary_category: category,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body as unknown as Made;
  }
  const primaryOf = async (productId: string) =>
    ((await get(`/product/${productId}`)).body['primary_category'] as string | null) ?? null;

  it('moves the children up and gives the products to the parent (AC-F08-07)', async () => {
    const men = await make({ name: 'Del men' });
    const shoes = await make({ name: 'Del shoes', parent_id: men.id });
    const boots = await make({ name: 'Del boots', parent_id: shoes.id });
    const clogs = await make({ name: 'Del clogs', parent_id: shoes.id });
    const type = await typeId();
    const products: Made[] = [];
    for (let index = 0; index < 30; index += 1) products.push(await productIn(shoes.id, type));
    const removed = await del(`/category/${shoes.id}`, {});
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body).toMatchObject({
      categories_deleted: 1,
      children_moved: 2,
      products_primary_reassigned: 30,
      dry_run: false,
    });
    expect((await get(`/category/${shoes.id}`)).status).toBe(404);
    expect((await read(boots.id)).parent?.id).toBe(men.id);
    expect((await read(clogs.id)).slug_path).toBe('del-men/del-clogs');
    expect((await read(men.id)).children_count).toBe(2);
    expect(await primaryOf(products[0]?.id as string)).toBe(men.id);
    expect(await primaryOf(products[29]?.id as string)).toBe(men.id);
    const events = (await app.eventsOf('category.deleted')).filter(
      (event) => (event.data as { id: string }).id === shoes.id,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      products_reassigned: 30,
      children_strategy: 'move_to_parent',
      products_strategy: 'reassign_to_parent',
      target_category_id: men.id,
    });
  }, 120_000);

  it('reassigns to a chosen category, or clears the primary category', async () => {
    const type = await typeId();
    const doomed = await make({ name: 'Doomed' });
    const target = await make({ name: 'Target' });
    const kept = await productIn(doomed.id, type);
    expect((await del(`/category/${doomed.id}`, { products_strategy: 'reassign_to' })).status).toBe(
      422,
    );
    const sameTree = await del(`/category/${doomed.id}`, {
      products_strategy: 'reassign_to',
      reassign_to_id: doomed.id,
    });
    expect(errorOf(sameTree)).toMatchObject({ code: 'INVALID', field: 'reassign_to_id' });
    const done = await del(`/category/${doomed.id}`, {
      products_strategy: 'reassign_to',
      reassign_to_id: target.id,
    });
    expect(done.status).toBe(200);
    expect(await primaryOf(kept.id)).toBe(target.id);

    const other = await make({ name: 'Other doomed' });
    const cleared = await productIn(other.id, type);
    expect((await del(`/category/${other.id}`, { products_strategy: 'clear' })).status).toBe(200);
    expect(await primaryOf(cleared.id)).toBeNull();
  }, 120_000);

  it('deletes the subtree and redirects visible categories to the target', async () => {
    const parent = await make({ name: 'Tree parent' });
    const mid = await make({ name: 'Tree mid', parent_id: parent.id });
    const leaf = await make({ name: 'Tree leaf', parent_id: mid.id });
    redirects.created.length = 0;
    const removed = await del(`/category/${mid.id}`, { children_strategy: 'delete_subtree' });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body['categories_deleted']).toBe(2);
    expect((await get(`/category/${leaf.id}`)).status).toBe(404);
    expect((await read(parent.id)).children_count).toBe(0);
    expect(redirects.created.map((r) => [r.from, r.to])).toEqual(
      expect.arrayContaining([
        ['/c/tree-parent/tree-mid', '/c/tree-parent'],
        ['/c/tree-parent/tree-mid/tree-leaf', '/c/tree-parent'],
      ]),
    );
    expect(removed.body['deleted_ids']).toEqual([mid.id, leaf.id]);
  });

  it('reports the impact without changing anything on a dry run (AC-F08-09)', async () => {
    const type = await typeId();
    const parent = await make({ name: 'Dry parent' });
    const child = await make({ name: 'Dry child', parent_id: parent.id });
    await productIn(parent.id, type);
    await productIn(parent.id, type);
    const dry = await del(`/category/${parent.id}`, { dry_run: true });
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({
      dry_run: true,
      categories_deleted: 1,
      children_moved: 1,
      products_primary_reassigned: 2,
    });
    expect((await get(`/category/${parent.id}`)).status).toBe(200);
    expect((await read(child.id)).parent?.id).toBe(parent.id);
    expect(
      await app
        .eventsOf('category.deleted')
        .then((rows) => rows.filter((row) => (row.data as { id: string }).id === parent.id)),
    ).toHaveLength(0);
  }, 120_000);

  it('is blocked by active promotions unless forced by someone who may (AC-F08-08)', async () => {
    const promoted = await make({ name: 'Promoted' });
    references.references.set(decodePublicId('cat', promoted.id) as string, [
      {
        module: 'F13',
        entityType: 'promotion',
        id: 'prm_2KpX7mQ2nWc9RtYb1KzLpE',
        name: 'Summer sale',
        status: 'active',
        blocking: true,
      },
      {
        module: 'F21',
        entityType: 'menu_item',
        id: 'mni_2KpX7mQ2nWc9RtYb1KzLpE',
        name: 'Main menu',
        status: null,
        blocking: false,
      },
    ]);
    const blocked = await del(`/category/${promoted.id}`, {});
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked)).toMatchObject({ code: 'DEPENDENCY' });
    const listed = (errorOf(blocked)?.details as { references: { id: string }[] }).references;
    expect(listed.map((r) => r.id)).toEqual(['prm_2KpX7mQ2nWc9RtYb1KzLpE']);
    const noPermission = await del(`/category/${promoted.id}`, { force: true });
    expect(noPermission.status).toBe(403);
    expect(errorOf(noPermission)).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect((await get(`/category/${promoted.id}`)).status).toBe(200);
    const forced = await app.call(discounts, 'DELETE', `/category/${promoted.id}`, { force: true });
    expect(forced.status, JSON.stringify(forced.body)).toBe(200);
    expect(references.removed.flat()).toContain(decodePublicId('cat', promoted.id));
  });

  it('deletes several and reports failures per category', async () => {
    const a = await make({ name: 'Bd a' });
    const b = await make({ name: 'Bd b' });
    const result = await post('/category/bulk-delete', {
      ids: [a.id, 'cat_2KpX7mQ2nWc9RtYb1KzLpE', b.id],
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const results = result.body['results'] as {
      index: number;
      errors: unknown[];
      impact?: unknown;
    }[];
    expect(results.map((r) => r.errors.length)).toEqual([0, 1, 0]);
    expect((await get(`/category/${a.id}`)).status).toBe(404);
    expect((await get(`/category/${b.id}`)).status).toBe(404);
  });
});
