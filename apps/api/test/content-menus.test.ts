import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { checkMenuUrl } from '../src/content/menus.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/** F21.7 menus (MVP part): tree writes, BR-F21-30/31/32, Storefront menu.get (AC-F21-18, 19). */

type Item = Json & { id: string; name: string; children: Item[]; url: string | null };

let app: CatalogApp;
let editor: string;
let reader: string;
let pk: string;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let shoes: { id: string; slug: string };
let hidden: { id: string };
let product: string;
let page: { id: string; slug: string };

const hour = 3_600_000;
const at = (offset: number) => new Date(Date.now() + offset).toISOString();
const post = (url: string, body: Json) => app.call(editor, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'content-menus' });
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'EUR');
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
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} in (${pl.uuid}, ${de.uuid})`);
    await db
      .insert(schema.environmentLocale)
      .values([{ locale: 'sr', sort_order: 1 }])
      .onConflictDoNothing();
    for (const channel of [pl.uuid, de.uuid]) {
      for (const locale of ['en', 'sr']) {
        await db
          .insert(schema.channelLocale)
          .values({ environment_id: app.env.id, channel_id: channel, locale })
          .onConflictDoNothing();
      }
    }
  });
  editor = await app.seedKey([
    'menus:read',
    'menus:write',
    'menus:delete',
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
  ]);
  reader = await app.seedKey(['menus:read']);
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

  shoes = (await post('/category', { name: 'Shoes', slug: 'shoes' })).body as typeof shoes;
  hidden = (await post('/category', { name: 'Hidden', slug: 'hidden', is_visible: false }))
    .body as typeof hidden;
  const type = (await post('/product-type', { name: uniqueName('Type'), has_variants: true })).body[
    'id'
  ] as string;
  const made = await post('/product', {
    product_type: type,
    name: 'Runner',
    slug: 'runner',
    status: 'active',
    primary_category: shoes.id,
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
        sku: `MN-${String(Math.random()).slice(2, 10)}`,
        channel_listings: [{ channel: pl.id, price: '10.00' }],
      },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  product = made.body['id'] as string;
  const info = (await post('/page-type', { name: 'Info', url_prefix: '' })).body['id'] as string;
  page = (
    await post('/page', {
      page_type_id: info,
      title: 'About us',
      slug: 'about-us',
      status: 'published',
    })
  ).body as typeof page;
}, 120_000);
afterAll(() => app.stop());

describe('menu urls (BR-F21-31)', () => {
  it('takes http(s), mailto, tel and paths, refuses script schemes', () => {
    for (const url of ['https://olymp.ba/x', 'mailto:info@olymp.ba', 'tel:+38733123456', '/sale']) {
      expect(() => {
        checkMenuUrl(url, 'url');
      }).not.toThrow();
    }
    expect(() => {
      checkMenuUrl('javascript:alert(1)', 'url');
    }).toThrow(
      expect.objectContaining({
        items: [expect.objectContaining({ code: 'URL_SCHEME_FORBIDDEN' })],
      }) as Error,
    );
    expect(() => {
      checkMenuUrl('//evil.example', 'url');
    }).toThrow();
  });
});

describe('menus (F21 §9.3)', () => {
  it('creates a header with a tree and resolves it for the Storefront (AC-F21-18, 19)', async () => {
    const made = await post('/menu', {
      name: 'Main navigation',
      slug: 'header',
      placement: 'header',
      items: [
        {
          name: 'Shop',
          link_type: 'category',
          target_id: shoes.id,
          use_target_name: true,
          children: [{ name: 'Runner', link_type: 'product', target_id: product, badge: 'New' }],
        },
        { name: 'About', link_type: 'page', target_id: page.id },
        { name: 'Secret', link_type: 'category', target_id: hidden.id },
        {
          name: 'Empty heading',
          link_type: 'none',
          children: [{ name: 'Off', link_type: 'url', url: '/off', is_visible: false }],
        },
        { name: 'Black Friday', link_type: 'url', url: '/black-friday', visible_from: at(hour) },
        {
          name: 'Germany only',
          link_type: 'url',
          url: '/de',
          channel_visibility: 'selected',
          channel_ids: [de.id],
        },
        { name: 'Contact', link_type: 'url', url: 'mailto:info@olymp.ba', open_in_new_tab: true },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ slug: 'header', item_count: 9 });
    expect((made.body['items'] as Item[])[0]?.children[0]).toMatchObject({
      name: 'Runner',
      depth: 1,
      target: { type: 'product', id: product },
    });
    expect((await app.eventsOf('menu.created')).length).toBe(1);

    const shown = await store(`/menu?slug=header&channel=${pl.id}`);
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    const items = shown.body['items'] as Item[];
    expect(items.map((item) => item.name)).toEqual(['Shoes', 'About', 'Contact']);
    expect(items[0]).toMatchObject({ url: '/c/shoes', target: { slug: 'shoes' } });
    expect(items[0]?.children[0]).toMatchObject({
      name: 'Runner',
      url: '/products/runner',
      badge: { text: 'New', style: null },
    });
    expect(items[1]).toMatchObject({ url: '/about-us' });
    expect(items[2]).toMatchObject({ url: 'mailto:info@olymp.ba', open_in_new_tab: true });

    // The product is not listed in DE: the item drops there; the DE-only link shows.
    const german = await store(`/menu?slug=header&channel=${de.id}`);
    const names = (german.body['items'] as Item[]).map((item) => ({
      name: item.name,
      children: item.children.map((child) => child.name),
    }));
    expect(names).toEqual([
      { name: 'Shoes', children: [] },
      { name: 'About', children: [] },
      { name: 'Germany only', children: [] },
      { name: 'Contact', children: [] },
    ]);
    expect((await store(`/menu?slug=nope&channel=${pl.id}`)).status).toBe(404);
  });

  it('keeps unavailable targets as plain labels when the menu does not hide them', async () => {
    const made = await post('/menu', {
      name: uniqueName('Footer'),
      hide_unavailable_targets: false,
      items: [{ name: 'Secret', link_type: 'category', target_id: hidden.id }],
    });
    const shown = await store(`/menu?slug=${made.body['slug'] as string}&channel=${pl.id}`);
    expect((shown.body['items'] as Item[])[0]).toMatchObject({
      name: 'Secret',
      url: null,
      target: null,
    });
  });

  it('refuses items deeper than max_depth, script URLs and missing targets', async () => {
    const deep = await post('/menu', {
      name: uniqueName('Flat'),
      max_depth: 1,
      items: [
        { name: 'A', link_type: 'none', children: [{ name: 'B', link_type: 'url', url: '/b' }] },
      ],
    });
    expect(deep.status).toBe(422);
    expect(errorOf(deep)).toMatchObject({
      code: 'MENU_DEPTH_EXCEEDED',
      field: 'items[0].children[0]',
    });
    const script = await post('/menu', {
      name: uniqueName('Bad'),
      items: [{ name: 'X', link_type: 'url', url: 'javascript:alert(1)' }],
    });
    expect(errorOf(script)).toMatchObject({ code: 'URL_SCHEME_FORBIDDEN', field: 'items[0].url' });
    const missing = await post('/menu', {
      name: uniqueName('Gone'),
      items: [{ name: 'X', link_type: 'category', target_id: 'cat_2KqX7mQ2nWc9RtYb1KzLpE' }],
    });
    expect(missing.status).toBe(404);
    const noTarget = await post('/menu', {
      name: uniqueName('No target'),
      items: [{ name: 'X', link_type: 'brand' }],
    });
    expect(errorOf(noTarget)).toMatchObject({ code: 'REQUIRED', field: 'items[0].target_id' });
    expect((await app.call(reader, 'POST', '/menu', { name: uniqueName('Nope') })).status).toBe(
      403,
    );
  });

  it('replaces the tree: keeps ids, moves kept children of removed items, deletes the rest', async () => {
    const made = await post('/menu', {
      name: uniqueName('Sidebar'),
      items: [
        {
          name: 'Old parent',
          link_type: 'none',
          children: [{ name: 'Keep', link_type: 'url', url: '/keep' }],
        },
        { name: 'Drop', link_type: 'url', url: '/drop' },
      ],
    });
    const menuId = made.body['id'] as string;
    const keep = ((made.body['items'] as Item[])[0]?.children[0] as Item).id;
    const replaced = await post(`/menu/${menuId}/replace-tree`, {
      expected_version: made.body['version'],
      items: [
        { id: keep, name: 'Kept', link_type: 'url', url: '/kept' },
        { name: 'New', link_type: 'url', url: '/new' },
      ],
    });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    const items = replaced.body['items'] as Item[];
    expect(items.map((item) => [item.id === keep, item.name, item.url])).toEqual([
      [true, 'Kept', '/kept'],
      [false, 'New', '/new'],
    ]);
    expect(replaced.body['item_count']).toBe(2);
    const stale = await post(`/menu/${menuId}/replace-tree`, {
      expected_version: made.body['version'],
      items: [],
    });
    expect(stale.status).toBe(409);
    const foreign = await post(`/menu/${menuId}/replace-tree`, {
      items: [{ id: 'mni_2KqX7mQ2nWc9RtYb1KzLpE', name: 'X', link_type: 'url', url: '/x' }],
    });
    expect(errorOf(foreign)).toMatchObject({ code: 'NOT_FOUND', field: 'items[0].id' });
  });

  it('refuses to lower max_depth below an existing item', async () => {
    const made = await post('/menu', {
      name: uniqueName('Deep'),
      items: [
        { name: 'A', link_type: 'none', children: [{ name: 'B', link_type: 'url', url: '/b' }] },
      ],
    });
    const lowered = await app.call(editor, 'PATCH', `/menu/${made.body['id'] as string}`, {
      max_depth: 1,
    });
    expect(errorOf(lowered)).toMatchObject({ code: 'MENU_DEPTH_EXCEEDED', field: 'max_depth' });
  });

  it('translates labels and URLs; the Storefront shows them in the locale', async () => {
    const made = await post('/menu', {
      name: uniqueName('Translated'),
      items: [
        { name: 'Sale', link_type: 'url', url: '/sale' },
        { name: 'Shop', link_type: 'category', target_id: shoes.id },
      ],
    });
    const [sale, shop] = made.body['items'] as Item[];
    const translated = await post(`/menu-item/${sale?.id ?? ''}/translate`, {
      locale: 'sr',
      name: 'Akcija',
      url: '/akcija',
    });
    expect(translated.status, JSON.stringify(translated.body)).toBe(200);
    await post(`/menu-item/${shop?.id ?? ''}/translate`, { locale: 'sr', name: 'Prodavnica' });
    const badUrl = await post(`/menu-item/${shop?.id ?? ''}/translate`, {
      locale: 'sr',
      url: '/x',
    });
    expect(errorOf(badUrl)).toMatchObject({ field: 'url' });
    const shown = await store(
      `/menu?slug=${made.body['slug'] as string}&channel=${pl.id}&locale=sr`,
    );
    expect(shown.body).toMatchObject({ locale: 'sr' });
    expect((shown.body['items'] as Item[]).map((item) => [item.name, item.url])).toEqual([
      ['Akcija', '/akcija'],
      ['Prodavnica', '/sr/c/shoes'],
    ]);
  });

  it('lists and deletes menus', async () => {
    const listed = await app.call(
      reader,
      'GET',
      `/menu?filter=${encodeURIComponent(JSON.stringify({ placement: { eq: 'header' } }))}`,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const header = (listed.body['items'] as Json[]).find((item) => item['slug'] === 'header');
    expect(header).toMatchObject({ item_count: 9 });
    const deleted = await app.call(editor, 'DELETE', `/menu/${header?.['id'] as string}`, {});
    expect(deleted.status).toBe(200);
    expect((await store(`/menu?slug=header&channel=${pl.id}`)).status).toBe(404);
    expect((await app.eventsOf('menu.deleted')).length).toBe(1);
  });
});
