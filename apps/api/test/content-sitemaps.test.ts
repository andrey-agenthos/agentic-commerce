import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { localized } from '../src/content/entity-urls.js';
import { EntityCache, renderRobots } from '../src/content/sitemaps.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/** F21.9 sitemaps and robots.txt (MVP part): §8.6.2, §8.6.3, §8.7, BR-F21-50. */

type File = { type: string; locale: string; page: number; path: string; count: number };
type Entry = { loc: string; path: string; changefreq: string; priority: number };

let app: CatalogApp;
let editor: string;
let pk: string;
let pl: { uuid: string; id: string };

const at = (offset: number) => new Date(Date.now() + offset).toISOString();
const post = (url: string, body: Json) => app.call(editor, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'content-sitemaps' });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    // F05 store settings exist in every provisioned environment (channel.get reads them).
    await db
      .insert(schema.storeSettings)
      .values({
        environment_id: app.env.id,
        store_name: 'Shop',
        default_country: 'PL',
        timezone: 'Europe/Warsaw',
      })
      .onConflictDoNothing();
    await db
      .update(schema.channel)
      .set({ status: 'active', storefront_base_url: 'https://shop.example.com' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
    await db
      .insert(schema.environmentLocale)
      .values([{ locale: 'sr', sort_order: 1 }])
      .onConflictDoNothing();
    for (const locale of ['en', 'sr']) {
      await db
        .insert(schema.channelLocale)
        .values({ environment_id: app.env.id, channel_id: pl.uuid, locale })
        .onConflictDoNothing();
    }
  });
  editor = await app.seedKey([
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'page_types:read',
    'page_types:write',
    'pages:read',
    'pages:write',
    'pages:publish',
    'seo:read',
    'seo:write',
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

  const shoes = (await post('/category', { name: 'Shoes', slug: 'shoes' })).body['id'] as string;
  await post('/category', { name: 'Running', slug: 'running', parent_id: shoes });
  await post('/category', { name: 'Hidden', slug: 'hidden', is_visible: false });
  const type = (await post('/product-type', { name: uniqueName('Type'), has_variants: true })).body[
    'id'
  ] as string;
  const made = await post('/product', {
    product_type: type,
    name: 'Runner',
    slug: 'runner',
    status: 'active',
    primary_category: shoes,
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        published_at: at(-300_000),
        available_for_purchase_at: at(-60_000),
      },
    ],
    variants: [
      {
        sku: `SM-${String(Math.random()).slice(2, 10)}`,
        channel_listings: [{ channel: pl.id, price: '10.00' }],
      },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const info = (await post('/page-type', { name: 'Info', url_prefix: '' })).body['id'] as string;
  await post('/page', { page_type_id: info, title: 'About', slug: 'about', status: 'published' });
  await post('/page', {
    page_type_id: info,
    title: 'Private',
    slug: 'private',
    status: 'published',
    noindex: true,
  });
  await post('/page', { page_type_id: info, title: 'Draft', slug: 'draft' });
}, 120_000);
afterAll(() => app.stop());

describe('sitemap helpers', () => {
  it('renders robots.txt and locale prefixes (§8.7, BR-F21-50)', () => {
    const vars = (url: string) => ({ sitemapIndexUrl: url, storefrontUrl: '' });
    expect(renderRobots(true, vars('https://shop.example.com/sitemap.xml'))).toContain(
      'Sitemap: https://shop.example.com/sitemap.xml',
    );
    expect(renderRobots(true, vars('/sitemap.xml'))).toContain('Disallow: /checkout');
    expect(renderRobots(false, vars('/sitemap.xml'))).toBe('User-agent: *\nDisallow: /\n');
    // Own text: variables substituted, the Sitemap line added unless sitemaps are off.
    const own = { sitemapIndexUrl: '/sitemap.xml', storefrontUrl: 'https://s.example' };
    expect(renderRobots(true, own, { text: 'User-agent: *\nAllow: {storefront_url}/' })).toBe(
      'User-agent: *\nAllow: https://s.example/\n\nSitemap: /sitemap.xml\n',
    );
    expect(renderRobots(true, own, { text: 'User-agent: *', sitemaps: false })).toBe(
      'User-agent: *\n',
    );
    expect(localized('/c/shoes', 'en', 'en')).toBe('/c/shoes');
    expect(localized('/', 'sr', 'en')).toBe('/sr');
    expect(localized('/products/x', 'sr', 'en')).toBe('/sr/products/x');
  });
});

describe('sitemaps (F21 §9.6)', () => {
  it('lists one file family per type and locale', async () => {
    const found = await store(`/sitemap?channel=${pl.id}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    const files = found.body['files'] as File[];
    const en = files.filter((file) => file.locale === 'en');
    expect(en.map((file) => [file.type, file.count])).toEqual([
      ['product', 1],
      ['category', 2],
      ['page', 1],
      ['custom', 1],
    ]);
    expect(en[0]?.path).toBe('/sitemaps/pl/en/product-1.xml');
    expect(files.filter((file) => file.locale === 'sr')).toHaveLength(4);
  });

  it('returns entries with absolute URLs, defaults and locale prefixes', async () => {
    const categories = await store(`/sitemap/entries?channel=${pl.id}&type=category`);
    expect(categories.status, JSON.stringify(categories.body)).toBe(200);
    const entries = categories.body['entries'] as Entry[];
    expect(entries.map((entry) => entry.loc).sort()).toEqual([
      'https://shop.example.com/c/shoes',
      'https://shop.example.com/c/shoes/running',
    ]);
    expect(entries[0]).toMatchObject({ changefreq: 'daily', priority: 0.7 });

    const products = await store(`/sitemap/entries?channel=${pl.id}&type=product&locale=sr`);
    expect((products.body['entries'] as Entry[]).map((entry) => entry.path)).toEqual([
      '/sr/products/runner',
    ]);
    const pages = await store(`/sitemap/entries?channel=${pl.id}&type=page`);
    expect((pages.body['entries'] as Entry[]).map((entry) => entry.path)).toEqual(['/about']);
    const home = await store(`/sitemap/entries?channel=${pl.id}&type=custom`);
    expect(home.body['entries']).toEqual([
      expect.objectContaining({ loc: 'https://shop.example.com/', priority: 1 }),
    ]);
    expect(
      errorOf(await store(`/sitemap/entries?channel=${pl.id}&type=page&locale=de`))?.code,
    ).toBe('LOCALE_NOT_SUPPORTED');
  });

  it('serves robots.txt with the sitemap index URL', async () => {
    const robots = await store(`/robots?channel=${pl.id}`);
    expect(robots.status, JSON.stringify(robots.body)).toBe(200);
    expect(robots.body['text']).toContain('Sitemap: https://shop.example.com/sitemap.xml');
  });
});

describe('entity lists of sitemaps', () => {
  it('reads a list once until it is too old, and drops the oldest over the limit', async () => {
    let now = 0;
    const cache = new EntityCache<number>(100, 3, () => now);
    const load = vi.fn((size: number) => Promise.resolve(Array.from({ length: size }, () => 1)));
    await cache.read('a', () => load(2));
    await cache.read('a', () => load(2));
    expect(load).toHaveBeenCalledTimes(1);
    now = 100;
    await cache.read('a', () => load(2));
    expect(load).toHaveBeenCalledTimes(2);
    await cache.read('b', () => load(2));
    await cache.read('a', () => load(2));
    expect(load).toHaveBeenCalledTimes(4);
    await expect(cache.read('c', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await cache.read('c', () => load(1))).toEqual([1]);
  });
});

describe('sitemap and robots settings (F21.9)', () => {
  const settings = (body: Json) => app.call(editor, 'PATCH', '/seo-settings', body);

  it('applies the sitemap config of the channel and its robots text', async () => {
    const saved = await settings({
      sitemap_config: {
        default: {
          entity_types: {
            category: { priority: 0.9, changefreq: 'weekly' },
            page: { enabled: false },
          },
          custom_urls: [{ path: '/stores', priority: 0.4, changefreq: 'monthly' }],
          exclude_paths: ['/c/shoes/*'],
        },
        channels: { pl: { max_urls_per_file: 1 } },
      },
      robots_txt: {
        default: 'User-agent: *\nDisallow: /tmp',
        pl: 'User-agent: *\nDisallow: /pl-only',
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({
      robots_txt: { pl: 'User-agent: *\nDisallow: /pl-only' },
      auto_redirect_on_slug_change: true,
    });

    const index = await store(`/sitemap?channel=${pl.id}&locale=en`);
    const files = index.body['files'] as File[];
    expect(files.map((file) => [file.type, file.page, file.count])).toEqual([
      ['product', 1, 1],
      ['category', 1, 1],
      ['custom', 1, 1],
      ['custom', 2, 1],
    ]);
    const categories = await store(`/sitemap/entries?channel=${pl.id}&type=category`);
    expect(categories.body['entries']).toEqual([
      expect.objectContaining({ path: '/c/shoes', priority: 0.9, changefreq: 'weekly' }),
    ]);
    const custom = await store(`/sitemap/entries?channel=${pl.id}&type=custom&page=2`);
    expect(custom.body['entries']).toEqual([
      expect.objectContaining({
        loc: 'https://shop.example.com/stores',
        priority: 0.4,
        changefreq: 'monthly',
      }),
    ]);
    const robots = await store(`/robots?channel=${pl.id}`);
    expect(robots.body['text']).toBe(
      'User-agent: *\nDisallow: /pl-only\n\nSitemap: https://shop.example.com/sitemap.xml\n',
    );

    await settings({ sitemap_config: { default: { enabled: false } }, robots_txt: {} });
    expect((await store(`/sitemap?channel=${pl.id}`)).body['files']).toEqual([]);
    const template = await store(`/robots?channel=${pl.id}`);
    expect(template.body['text']).toContain('Disallow: /checkout');
    expect(template.body['text']).not.toContain('Sitemap:');
    await settings({ sitemap_config: {} });
  });

  it('adds languages and pictures, and leaves out sold-out, hidden and other-canonical entities', async () => {
    const entriesOf = async (type: string, locale = 'en') =>
      (await store(`/sitemap/entries?channel=${pl.id}&type=${type}&locale=${locale}`)).body[
        'entries'
      ] as (Entry & {
        alternates: { hreflang: string; href: string }[];
        images: { loc: string }[];
      })[];
    const read = async (level: Json, type: string, locale?: string) => {
      const saved = await settings({ sitemap_config: { default: level } });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      return entriesOf(type, locale);
    };
    const [product] = await read({}, 'product', 'sr');
    const base = 'https://shop.example.com';
    const languages = [
      { hreflang: 'en', href: `${base}/products/runner` },
      { hreflang: 'sr', href: `${base}/sr/products/runner` },
      { hreflang: 'x-default', href: `${base}/products/runner` },
    ];
    expect(
      [...(product?.alternates ?? [])].sort((a, b) => (a.hreflang < b.hreflang ? -1 : 1)),
    ).toEqual(languages);
    expect((await read({ include_alternates: false }, 'product'))[0]?.alternates).toEqual([]);

    // Page types: only the chosen ones, none for an empty list.
    const guide = (await post('/page-type', { name: 'Guide', url_prefix: 'guides' })).body['id'];
    await post('/page', {
      page_type_id: guide,
      title: 'First',
      slug: 'first',
      status: 'published',
    });
    await post('/page', {
      page_type_id: guide,
      title: 'Copy',
      slug: 'copy',
      status: 'published',
      canonical_url: 'https://other.example.com/copy',
    });
    const pagesOf = (ids: unknown) => ({ entity_types: { page: { page_type_ids: ids } } });
    expect((await read(pagesOf([guide]), 'page')).map((entry) => entry.path)).toEqual([
      '/guides/first',
    ]);
    expect(await read(pagesOf([]), 'page')).toEqual([]);

    // The runner has no stock: out while its stock is tracked, in when it is not.
    const count = async (level: Json) => (await read(level, 'product')).length;
    const change = (track: boolean, noindex: boolean) =>
      app.inEnvironment(async () => {
        await db.update(schema.productVariant).set({ track_inventory: track });
        await db.update(schema.product).set({ noindex });
      });
    await change(true, false);
    expect(await count({ exclude_out_of_stock: true })).toBe(0);
    expect(await count({})).toBe(1);
    await change(false, false);
    expect(await count({ exclude_out_of_stock: true })).toBe(1);
    await change(false, true);
    expect(await count({})).toBe(0);
    await change(true, false);
    await settings({ sitemap_config: {} });
  });

  it('refuses robots text over 32 KB and bad sitemap values', async () => {
    const big = await settings({ robots_txt: { default: 'x'.repeat(33 * 1024) } });
    expect(big.status).toBe(422);
    const bad = await settings({ sitemap_config: { default: { max_urls_per_file: 60_000 } } });
    expect(bad.status).toBe(422);
  });
});
