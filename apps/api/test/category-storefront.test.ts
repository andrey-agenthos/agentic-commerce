import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { generateToken } from '../src/api-keys/token.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { effectiveFacets } from '../src/categories/storefront.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F08.5 storefront categories: AC-F08-15, 16, 17, 19 and the pinned listing (AC-F08-13); the
 * primary category and brand of the storefront product summary.
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let type: string;

const post = (url: string, body: Json) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');

async function category(name: string, extra: Json = {}): Promise<{ id: string; slug: string }> {
  const made = await post('/category', { name: uniqueName(name), ...extra });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as { id: string; slug: string };
}
async function product(primary: string, name: string, extra: Json = {}): Promise<string> {
  const made = await post('/product', {
    product_type: type,
    name,
    status: 'active',
    primary_category: primary,
    ...extra,
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        published_at: new Date(Date.now() - 300_000).toISOString(),
        available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
      },
    ],
    variants: [
      {
        sku: `SF-${String(Math.random()).slice(2, 10)}`,
        channel_listings: [{ channel: pl.id, price: '10.00' }],
      },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'category-storefront' });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
    await db
      .insert(schema.environmentLocale)
      .values([
        { locale: 'de', sort_order: 1 },
        { locale: 'pl', sort_order: 2 },
      ])
      .onConflictDoNothing();
    for (const locale of ['en', 'de', 'pl']) {
      await db
        .insert(schema.channelLocale)
        .values({ environment_id: app.env.id, channel_id: pl.uuid, locale })
        .onConflictDoNothing();
    }
  });
  admin = await app.seedKey([
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
    'brands:read',
    'brands:write',
  ]);
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  pk = generated.token;
  const made = await post('/product-type', { name: uniqueName('Type'), has_variants: true });
  type = made.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

describe('storefront categories (F08.5)', () => {
  it('hides hidden categories and their subtree (AC-F08-15)', async () => {
    const men = await category('Sf men', { slug: 'sf-men' });
    const shoes = await category('Sf shoes', { slug: 'sf-shoes', parent_id: men.id });
    expect((await store(`/category?slug_path=sf-men/sf-shoes`)).status).toBe(200);
    await patch(`/category/${men.id}`, { is_visible: false });
    const hidden = await store(`/category?slug_path=sf-men/sf-shoes`);
    expect(hidden.status).toBe(404);
    expect(errorOf(hidden)?.code).toBe('NOT_FOUND');
    const byId = await store(`/category?id=${shoes.id}`);
    expect(byId.status).toBe(404);
    const tree = await store('/category/tree?max_depth=5');
    const names = JSON.stringify(tree.body);
    expect(names).not.toContain(men.id);
    expect(names).not.toContain(shoes.id);
  });

  it('resolves localized slug paths and names the canonical one (AC-F08-16)', async () => {
    const men = await category('Sf herren', {
      slug: 'sf-m',
      translations: [{ locale: 'de', name: 'Herren', slug: 'sf-herren' }],
    });
    const shoes = await category('Sf schuhe', {
      slug: 'sf-s',
      parent_id: men.id,
      translations: [{ locale: 'de', name: 'Schuhe', slug: 'sf-schuhe' }],
    });
    const localized = await store(`/category?slug_path=sf-herren/sf-schuhe&locale=de`);
    expect(localized.status, JSON.stringify(localized.body)).toBe(200);
    expect(localized.body).toMatchObject({ id: shoes.id, name: 'Schuhe' });
    const viaDefault = await store(`/category?slug_path=sf-m/sf-s&locale=de`);
    expect(viaDefault.body).toMatchObject({
      id: shoes.id,
      canonical_url_path: '/c/sf-herren/sf-schuhe',
    });
    expect((viaDefault.body['structured_data'] as { '@type': string })['@type']).toBe(
      'BreadcrumbList',
    );
  });

  it('gives breadcrumbs in the locale, falling back to the default names (AC-F08-19)', async () => {
    const men = await category('Sf bc men', { slug: 'sf-bc-men' });
    const shoes = await category('Sf bc shoes', {
      slug: 'sf-bc-shoes',
      parent_id: men.id,
      translations: [{ locale: 'pl', name: 'Buty', slug: 'sf-bc-buty' }],
    });
    const crumbs = await store(`/category/breadcrumbs?id=${shoes.id}&locale=pl`);
    expect(crumbs.status, JSON.stringify(crumbs.body)).toBe(200);
    const items = crumbs.body['items'] as { name: string }[];
    expect(items.map((item) => item.name)).toEqual([expect.stringContaining('Sf bc men'), 'Buty']);
  });

  it('merges facet configs down the tree (AC-F08-17)', () => {
    const config = (
      mode: 'inherit' | 'extend' | 'replace',
      facets: string[],
      hidden: string[] = [],
    ) => ({
      facet_config: { mode, facets: facets.map((attribute) => ({ attribute })), hidden },
    });
    expect(
      effectiveFacets([config('replace', ['size', 'price']), config('extend', ['drop'])]).facets,
    ).toEqual([{ attribute: 'size' }, { attribute: 'price' }, { attribute: 'drop' }]);
    expect(
      effectiveFacets([config('replace', ['size', 'price']), config('inherit', [], ['price'])])
        .facets,
    ).toEqual([{ attribute: 'size' }]);
  });

  it('lists the products of a category with the pins first (AC-F08-13)', async () => {
    const c = await category('Sf pinned', { slug: 'sf-pinned' });
    const a = await product(c.id, 'Aardvark');
    const b = await product(c.id, 'Badger');
    const d = await product(c.id, 'Cheetah');
    const pinned = await post(`/category/${c.id}/pin-products`, {
      items: [{ product_id: d, position: 1 }],
    });
    expect(pinned.status, JSON.stringify(pinned.body)).toBe(200);
    const listed = await store(`/category/${c.id}/products?channel=pl&sort=default`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const ids = (listed.body['items'] as { id: string }[]).map((item) => item.id);
    expect(ids[0]).toBe(d);
    expect(new Set(ids)).toEqual(new Set([a, b, d]));
    const byName = await store(`/category/${c.id}/products?channel=pl&sort=name_asc`);
    expect((byName.body['items'] as { id: string }[]).map((item) => item.id)).toEqual([a, b, d]);
  });

  it('accepts only storefront-filterable attributes as facets (AC-F08-18)', async () => {
    const plain = await post('/attribute', { name: uniqueName('Plain'), input_type: 'dropdown' });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    const filterable = await post('/attribute', {
      name: uniqueName('Filterable'),
      input_type: 'dropdown',
      visible_in_storefront: true,
      filterable_in_storefront: true,
    });
    expect(filterable.status, JSON.stringify(filterable.body)).toBe(201);
    const c = await category('Sf facets');
    const refused = await patch(`/category/${c.id}`, {
      facet_config: {
        mode: 'replace',
        facets: [{ type: 'attribute', attribute: plain.body['slug'] }],
        hidden: [],
      },
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: 'INVALID',
      field: 'facet_config.facets[0].attribute',
    });
    const accepted = await patch(`/category/${c.id}`, {
      facet_config: {
        mode: 'replace',
        facets: [{ type: 'attribute', attribute: filterable.body['slug'] }],
        hidden: [],
      },
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  });

  it('names attribute facets by slug and leaves out ones the storefront cannot filter (B1A.3)', async () => {
    const make = async (label: string) => {
      const made = await post('/attribute', {
        name: uniqueName(label),
        input_type: 'dropdown',
        visible_in_storefront: true,
        filterable_in_storefront: true,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body as { id: string; slug: string };
    };
    const flavour = await make('Flavour');
    const weight = await make('Weight');
    const c = await category('Sf slug facets', { slug: 'sf-slug-facets' });
    const saved = await patch(`/category/${c.id}`, {
      facet_config: {
        mode: 'replace',
        facets: [
          { type: 'price', display: 'range_slider' },
          { type: 'attribute', attribute: flavour.slug, display: 'checkbox' },
          { type: 'attribute', attribute: weight.id, display: 'checkbox' },
        ],
        hidden: [],
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const read = async () =>
      ((await store(`/category?id=${c.id}`)).body['facets'] as { facets: Json[] }).facets;
    expect(await read()).toEqual([
      expect.objectContaining({ type: 'price' }),
      expect.objectContaining({ attribute: flavour.slug, attribute_slug: flavour.slug }),
      expect.objectContaining({ attribute: weight.id, attribute_slug: weight.slug }),
    ]);

    const listed = await store(
      `/attribute?filter=${encodeURIComponent(JSON.stringify({ ids: [weight.id] }))}`,
    );
    expect((listed.body['items'] as Json[]).map((item) => [item['id'], item['slug']])).toEqual([
      [weight.id, weight.slug],
    ]);

    const off = await patch(`/attribute/${weight.id}`, { filterable_in_storefront: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    const facets = await read();
    expect(facets.map((facet) => facet['attribute_slug'] ?? facet['type'])).toEqual([
      'price',
      flavour.slug,
    ]);
  });
});

describe('category and brand of the storefront product summary', () => {
  type Summary = {
    id: string;
    category: { id: string; name: string; slug: string; url_path: string } | null;
    brand: { id: string; name: string; slug: string } | null;
  };
  const summary = async (id: string, locale?: string): Promise<Summary> => {
    const filter = encodeURIComponent(JSON.stringify({ ids: [id] }));
    const listed = await store(
      `/product?channel=pl&filter=${filter}${locale ? `&locale=${locale}` : ''}`,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const items = listed.body['items'] as Summary[];
    expect(items).toHaveLength(1);
    return items[0] as Summary;
  };
  async function brand(name: string, extra: Json = {}): Promise<{ id: string; slug: string }> {
    const made = await post('/brand', { name: uniqueName(name), ...extra });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body as unknown as { id: string; slug: string };
  }

  it('returns the primary category and brand in the locale, default texts otherwise', async () => {
    const parent = await category('Sum parent', { slug: 'sum-parent' });
    const child = await category('Sum child', {
      slug: 'sum-child',
      parent_id: parent.id,
      translations: [{ locale: 'pl', name: 'Dziecko', slug: 'sum-dziecko' }],
    });
    const acme = await brand('Sum acme', {
      slug: 'sum-acme',
      translations: [{ locale: 'pl', name: 'Akme', slug: 'sum-akme' }],
    });
    const id = await product(child.id, 'Summary tee', { brand: acme.id });
    const crumbs = await store(`/category/breadcrumbs?id=${child.id}&locale=pl`);
    const last = (crumbs.body['items'] as { url_path: string }[]).at(-1);

    const pl = await summary(id, 'pl');
    expect(pl.category).toEqual({
      id: child.id,
      name: 'Dziecko',
      slug: 'sum-dziecko',
      url_path: last?.url_path,
    });
    expect(pl.brand).toEqual({ id: acme.id, name: 'Akme', slug: 'sum-akme' });

    const plain = await summary(id);
    expect(plain.category).toEqual({
      id: child.id,
      name: expect.stringContaining('Sum child') as string,
      slug: 'sum-child',
      url_path: '/c/sum-parent/sum-child',
    });
    expect(plain.brand).toMatchObject({ id: acme.id, slug: 'sum-acme' });

    // The product page, the category listing and the brand listing carry the same summary.
    const page = await store(`/product/${id}?channel=pl&locale=pl`);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body).toMatchObject({ category: pl.category, brand: pl.brand });
    const inCategory = await store(`/category/${child.id}/products?channel=pl&locale=pl`);
    expect(inCategory.body['items']).toEqual([
      expect.objectContaining({ id, category: pl.category, brand: pl.brand }),
    ]);
    const inBrand = await store(`/brand/${acme.id}/products?channel=pl&locale=pl`);
    expect(inBrand.body['items']).toEqual([
      expect.objectContaining({ id, category: pl.category, brand: pl.brand }),
    ]);
  });

  it('is null without a brand, and for a hidden brand or category', async () => {
    const parent = await category('Sum hidden parent');
    const child = await category('Sum hidden child', { parent_id: parent.id });
    const visible = await category('Sum shown');
    const hiddenBrand = await brand('Sum hidden brand');
    const noBrand = await product(visible.id, 'No brand');
    expect(await summary(noBrand)).toMatchObject({
      category: { id: visible.id },
      brand: null,
    });
    const id = await product(child.id, 'Hidden refs', { brand: hiddenBrand.id });
    expect(await summary(id)).toMatchObject({
      category: { id: child.id },
      brand: { id: hiddenBrand.id },
    });
    expect((await patch(`/brand/${hiddenBrand.id}`, { is_visible: false })).status).toBe(200);
    expect((await patch(`/category/${parent.id}`, { is_visible: false })).status).toBe(200);
    expect(await summary(id)).toMatchObject({ category: null, brand: null });
    const page = await store(`/product/${id}?channel=pl`);
    expect(page.body).toMatchObject({ category: null, brand: null });
    expect((await patch(`/category/${parent.id}`, { is_visible: true })).status).toBe(200);
    expect((await patch(`/category/${child.id}`, { is_visible: false })).status).toBe(200);
    expect((await summary(id)).category).toBeNull();
  });
});
