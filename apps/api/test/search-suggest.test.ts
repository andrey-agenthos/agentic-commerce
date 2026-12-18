import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { fold, matchesPrefix } from '../src/search/suggest.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * B1A.10 (F22 §8.8 / §9.1.4, database fallback): `search.suggest` answers categories, brands and
 * products for a typed prefix, ignoring case and accents.
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let type: string;
const run = String(Date.now()).slice(-6);

const post = (url: string, body: Json) => app.call(admin, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
const query = (params: Record<string, unknown>) =>
  Object.entries(params)
    .map(
      ([key, value]) =>
        `${key}=${encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value))}`,
    )
    .join('&');

type Suggest = {
  q: string;
  queries: unknown[];
  categories: { name: string; path: string[]; product_count: number }[];
  brands: { name: string }[];
  products: { name: string }[];
  links: unknown[];
  partial: boolean;
};
async function suggest(params: Record<string, unknown>): Promise<Suggest> {
  const result = await store(`/search/suggest?${query({ channel: 'pl', ...params })}`);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as Suggest;
}

async function made(url: string, body: Json): Promise<{ id: string }> {
  const result = await post(url, body);
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body as unknown as { id: string };
}

async function product(name: string, extra: Json = {}): Promise<string> {
  const result = await made('/product', {
    product_type: type,
    name,
    status: 'active',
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
        sku: `SG-${String(Math.random()).slice(2, 10)}`,
        channel_listings: [{ channel: pl.id, price: '10.00' }],
      },
    ],
    ...extra,
  });
  return result.id;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'search-suggest' });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`),
  );
  admin = await app.seedKey([
    'categories:read',
    'categories:write',
    'brands:read',
    'brands:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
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
  type = (await made('/product-type', { name: `Type ${run}`, has_variants: true })).id;

  const food = await made('/category', { name: `Hrana ${run}`, slug: `hrana-${run}` });
  const chocolate = await made('/category', {
    name: `Čokolade ${run}`,
    slug: `cokolade-${run}`,
    parent_id: food.id,
  });
  const proteins = await made('/category', { name: `Proteini ${run}`, slug: `proteini-${run}` });
  const brand = await made('/brand', { name: `Čoko Brend ${run}` });
  await product(`Čokoladni protein ${run}`, { primary_category: chocolate.id, brand: brand.id });
  await product(`Tamna čokolada ${run}`, { primary_category: chocolate.id });
  await product(`Kreatin ${run}`, { primary_category: proteins.id });
}, 180_000);

afterAll(() => app.stop());

describe('search.suggest (B1A.10)', () => {
  it('folds accents and case', () => {
    expect(fold('Čokolada Đak')).toBe('cokolada dak');
    expect(matchesPrefix('Tamna čokolada', 'COKO')).toBe(true);
    expect(matchesPrefix('Kreatin', 'coko')).toBe(false);
  });

  it('suggests categories with their path, brands and products for a prefix', async () => {
    const result = await suggest({ q: 'coko' });
    expect(result.q).toBe('coko');
    expect(result.categories).toEqual([
      expect.objectContaining({
        name: `Čokolade ${run}`,
        path: [`Hrana ${run}`, `Čokolade ${run}`],
        product_count: expect.any(Number) as unknown,
      }),
    ]);
    expect(result.brands.map((brand) => brand.name)).toEqual([`Čoko Brend ${run}`]);
    expect(result.products.map((item) => item.name).sort()).toEqual(
      [`Čokoladni protein ${run}`, `Tamna čokolada ${run}`].sort(),
    );
    expect(result).toMatchObject({ queries: [], links: [], partial: false });
  });

  it('honours sections and limits, as lists or query text', async () => {
    const only = await suggest({ q: 'čoko', sections: 'products', limits: { products: 1 } });
    expect(only.products).toHaveLength(1);
    expect(only.categories).toEqual([]);
    expect(only.brands).toEqual([]);
    // B1A.21: the SDK sends a list in a GET query as JSON text.
    const json = await suggest({ q: 'čoko', sections: '["products"]' });
    expect(json.products.length).toBeGreaterThan(0);
    expect(json.categories).toEqual([]);
    const none = await suggest({ q: 'zzzz-nothing' });
    expect(none.categories.length + none.brands.length + none.products.length).toBe(0);
    const bad = await store(
      `/search/suggest?${query({ channel: 'pl', q: 'x', limits: '{"products":99}' })}`,
    );
    expect(errorOf(bad)?.code).toBe('INVALID');
  });
});
