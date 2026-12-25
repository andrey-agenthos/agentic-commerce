import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  compilePattern,
  isReservedSource,
  matchRule,
  mergeQuery,
  normalizePath,
} from '../src/content/redirects.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/** F21.5 redirects (MVP part): §8.4 engine, BR-F21-40..43, 46, Storefront lookup, F08 port. */

let app: CatalogApp;
let editor: string;
let reader: string;
let deleter: string;
let pk: string;
let pl: { uuid: string; id: string };
let shoes: { id: string; slug: string };
let hidden: { id: string };

const post = (url: string, body: Json) => app.call(editor, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(editor, 'PATCH', url, body);
const lookup = async (path: string) => {
  const found = await app.call(
    pk,
    'GET',
    `/redirect?path=${encodeURIComponent(path)}&channel=${pl.id}`,
    undefined,
    'storefront',
  );
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body['redirect'] as { status: number; location: string | null } | null;
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'content-redirects' });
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
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
    await db
      .insert(schema.environmentLocale)
      .values([{ locale: 'sr', sort_order: 1 }])
      .onConflictDoNothing();
  });
  editor = await app.seedKey([
    'seo:read',
    'seo:write',
    'categories:read',
    'categories:write',
    'pages:read',
  ]);
  reader = await app.seedKey(['seo:read']);
  deleter = await app.seedKey(['categories:read', 'categories:delete']);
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
}, 120_000);
afterAll(() => app.stop());

describe('redirect engine (§8.4.1, §8.4.2)', () => {
  it('normalizes sources', () => {
    expect(normalizePath('Old//Shoes/')).toBe('/old/shoes');
    expect(normalizePath('/A%2Db?x=1#top')).toBe('/a-b');
    expect(normalizePath('/s?b=2&a=1', { matchQuery: true })).toBe('/s?a=1&b=2');
    expect(normalizePath('/Case', { caseSensitive: true })).toBe('/Case');
    expect(() => normalizePath('https://other.example/x')).toThrow();
  });

  it('knows reserved system paths (BR-F21-46)', () => {
    for (const path of [
      '/robots.txt',
      '/sitemap.xml',
      '/sitemap-products-1.xml',
      '/.well-known/x',
    ]) {
      expect(isReservedSource(path)).toBe(true);
    }
    expect(isReservedSource('/sitemap')).toBe(false);
  });

  it('matches patterns and prefixes with captures', () => {
    const pattern = {
      match_type: 'pattern' as const,
      source_path_normalized: '/shop/:category/item-:id',
      case_sensitive: false,
    };
    expect(matchRule(pattern, '/shop/men/item-42')?.named).toEqual({ category: 'men', id: '42' });
    expect(matchRule(pattern, '/shop/men/x/item-42')).toBeNull();
    expect(
      matchRule({ ...pattern, source_path_normalized: '/old-blog/*' }, '/old-blog/a/b')?.positional,
    ).toEqual(['a/b']);
    expect(
      matchRule(
        { match_type: 'prefix', source_path_normalized: '/old', case_sensitive: false },
        '/old/x/y',
      )?.suffix,
    ).toBe('x/y');
    expect(() => compilePattern('/plain')).toThrow();
    expect(() => compilePattern('/*/*/*/*')).toThrow();
    expect(mergeQuery('/new?a=1', 'a=2&b=3')).toBe('/new?a=1&b=3');
  });
});

describe('redirects (F21 §9.4, §9.6)', () => {
  it('creates an exact redirect and the Storefront follows it with the query', async () => {
    const made = await post('/url-redirect', {
      source_path: '/Old-Shoes/',
      target_type: 'path',
      target_path: '/c/shoes',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({
      source_path_normalized: '/old-shoes',
      status_code: 301,
      origin: 'manual',
      rewritten_redirects: 0,
      collapsed_from: null,
    });
    expect((await app.eventsOf('url_redirect.created')).length).toBeGreaterThan(0);
    expect(await lookup('/old-shoes?utm=1')).toMatchObject({
      status: 301,
      location: '/c/shoes?utm=1',
    });
    expect(await lookup('/sr/old-shoes')).toMatchObject({ location: '/sr/c/shoes' });
    expect(await lookup('/nothing-here')).toBeNull();

    const again = await post('/url-redirect', {
      source_path: '/old-shoes',
      target_type: 'path',
      target_path: '/elsewhere',
    });
    expect(errorOf(again)?.code).toBe('UNIQUE');
  });

  it('counts the hits a storefront lookup answers and filters by them (F21.5, US-F21-25)', async () => {
    const made = await post('/url-redirect', {
      source_path: '/counted',
      target_type: 'path',
      target_path: '/c/shoes',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = (made.body as { id: string }).id;
    const read = async () =>
      (await app.call(reader, 'GET', `/url-redirect/${id}`)).body as {
        hit_count: number;
        last_hit_at: string | null;
      };
    expect(await read()).toMatchObject({ hit_count: 0, last_hit_at: null });
    await lookup('/counted');
    await lookup('/sr/counted');
    const after = await read();
    expect(after.hit_count).toBe(2);
    expect(after.last_hit_at).not.toBeNull();
    // A Test URL check from the dashboard is no hit.
    await post('/url-redirect/test', { path: '/counted' });
    expect((await read()).hit_count).toBe(2);

    const filter = encodeURIComponent(JSON.stringify({ hit_count: { gte: 2 } }));
    const listed = await app.call(reader, 'GET', `/url-redirect?filter=${filter}`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const items = listed.body['items'] as { id: string; hit_count: number }[];
    expect(items.map((item) => item.id)).toContain(id);
    expect(items.every((item) => item.hit_count >= 2)).toBe(true);
  });

  it('refuses reserved sources, loops and bad patterns', async () => {
    expect(
      errorOf(
        await post('/url-redirect', {
          source_path: '/robots.txt',
          target_type: 'path',
          target_path: '/',
        }),
      )?.code,
    ).toBe('SOURCE_RESERVED');
    expect(
      errorOf(
        await post('/url-redirect', {
          source_path: '/same',
          target_type: 'path',
          target_path: '/Same',
        }),
      )?.code,
    ).toBe('REDIRECT_LOOP');
    expect(
      errorOf(
        await post('/url-redirect', {
          match_type: 'pattern',
          source_path: '/no-wildcards',
          target_type: 'path',
          target_path: '/x',
        }),
      )?.code,
    ).toBe('PATTERN_INVALID');
    expect(
      errorOf(
        await post('/url-redirect', {
          source_path: '/entity-loop',
          target_type: 'entity',
          target_entity: { type: 'category', id: shoes.id },
          status_code: 301,
        }),
      ),
    ).toBeUndefined();
    expect(
      errorOf(
        await post('/url-redirect', {
          source_path: '/c/shoes',
          target_type: 'entity',
          target_entity: { type: 'category', id: shoes.id },
        }),
      )?.code,
    ).toBe('REDIRECT_LOOP');
  });

  it('collapses chains both ways (BR-F21-42)', async () => {
    const first = await post('/url-redirect', {
      source_path: '/chain-a',
      target_type: 'path',
      target_path: '/chain-b',
    });
    const second = await post('/url-redirect', {
      source_path: '/chain-b',
      target_type: 'path',
      target_path: '/chain-c',
    });
    expect(second.body).toMatchObject({ rewritten_redirects: 1 });
    const rewritten = await app.call(editor, 'GET', `/url-redirect/${first.body['id'] as string}`);
    expect(rewritten.body).toMatchObject({ target_path: '/chain-c', version: 2 });

    const third = await post('/url-redirect', {
      source_path: '/chain-z',
      target_type: 'path',
      target_path: '/chain-a',
    });
    expect(third.body).toMatchObject({ target_path: '/chain-c', collapsed_from: '/chain-a' });
    expect(await lookup('/chain-z')).toMatchObject({ location: '/chain-c' });
  });

  it('follows prefix, pattern, gone and entity rules', async () => {
    await post('/url-redirect', {
      match_type: 'prefix',
      source_path: '/old-blog',
      target_type: 'path',
      target_path: '/blog',
    });
    await post('/url-redirect', {
      match_type: 'pattern',
      source_path: '/shop/:category/item-:id',
      target_type: 'path',
      target_path: '/products/:id',
      status_code: 302,
    });
    await post('/url-redirect', { source_path: '/discontinued', target_type: 'none' });
    await post('/url-redirect', {
      source_path: '/to-shoes',
      target_type: 'entity',
      target_entity: { type: 'category', id: shoes.id },
    });
    await post('/url-redirect', {
      source_path: '/to-hidden',
      target_type: 'entity',
      target_entity: { type: 'category', id: hidden.id },
    });
    await post('/url-redirect', {
      source_path: '/away',
      target_type: 'url',
      target_url: 'https://olymp.ba/akcija',
      preserve_query: false,
    });

    expect(await lookup('/old-blog/2024/post')).toMatchObject({
      status: 301,
      location: '/blog/2024/post',
    });
    expect(await lookup('/shop/men/item-77')).toMatchObject({
      status: 302,
      location: '/products/77',
    });
    expect(await lookup('/discontinued')).toMatchObject({ status: 410, location: null });
    expect(await lookup('/to-shoes')).toMatchObject({ status: 301, location: '/c/shoes' });
    // Not visible in the channel: home, temporarily (§8.4.3).
    expect(await lookup('/to-hidden')).toMatchObject({ status: 302, location: '/' });
    expect(await lookup('/away?x=1')).toMatchObject({ location: 'https://olymp.ba/akcija' });

    const tested = await post('/url-redirect/test', { path: '/old-blog/x', channel_id: pl.id });
    expect(tested.status, JSON.stringify(tested.body)).toBe(200);
    expect(tested.body).toMatchObject({ result: { location: '/blog/x' } });
    expect((tested.body['trace'] as { step: string }[]).map((t) => t.step)).toContain('prefix');
  });

  it('resolves a storefront path to an entity, a redirect, gone or not found (route.resolve)', async () => {
    const route = async (path: string) => {
      const found = await app.call(
        pk,
        'GET',
        `/route?path=${encodeURIComponent(path)}&channel=${pl.id}`,
        undefined,
        'storefront',
      );
      expect(found.status, JSON.stringify(found.body)).toBe(200);
      return found.body;
    };
    expect(await route('/')).toMatchObject({
      type: 'entity',
      status: 200,
      entity: { type: 'home' },
      canonical_path: '/',
    });
    expect(await route('/c/shoes')).toMatchObject({
      type: 'entity',
      entity: { type: 'category', id: shoes.id, slug: 'shoes' },
      canonical_path: '/c/shoes',
    });
    // A hidden category is no entity; nothing redirects there either.
    expect(await route('/c/hidden')).toMatchObject({ type: 'not_found', status: 404 });
    expect(await route('/to-shoes')).toMatchObject({
      type: 'redirect',
      status: 301,
      location: '/c/shoes',
    });
    expect(await route('/discontinued')).toMatchObject({ type: 'gone', status: 410 });
    expect(await route('/nothing-here')).toMatchObject({ type: 'not_found', status: 404 });

    // F21.15 content.route_debug: the redirect steps and the route, from a full URL.
    const debug = await app.call(reader, 'POST', '/content/route-debug', {
      url: 'https://shop.example.test/to-shoes?utm_source=mail',
      channel_id: pl.id,
    });
    expect(debug.status, JSON.stringify(debug.body)).toBe(200);
    expect(debug.body).toMatchObject({
      path: '/to-shoes?utm_source=mail',
      redirect_test: { result: { status: 301 } },
      route: { type: 'redirect', status: 301 },
    });
    expect((debug.body['redirect_test'] as { trace: unknown[] }).trace.length).toBeGreaterThan(0);
    const entityDebug = await app.call(reader, 'POST', '/content/route-debug', {
      url: '/c/shoes',
      channel_id: pl.id,
    });
    expect(entityDebug.body).toMatchObject({
      redirect_test: { result: null },
      route: { type: 'entity', entity: { type: 'category', id: shoes.id } },
    });

    // A forced redirect wins over the live entity (§8.4.3 step 2).
    const forced = await post('/url-redirect', {
      source_path: '/c/shoes',
      target_type: 'path',
      target_path: '/sale',
      is_forced: true,
      status_code: 302,
    });
    expect(await route('/c/shoes')).toMatchObject({
      type: 'redirect',
      status: 302,
      location: '/sale',
    });
    await app.call(editor, 'DELETE', `/url-redirect/${String(forced.body['id'])}`, {});
  });

  it('turns category path changes into entity redirects and reclaims them (BR-F08-12, BR-F21-43)', async () => {
    const boots = (await post('/category', { name: 'Boots', slug: 'boots' })).body as {
      id: string;
    };
    const renamed = await patch(`/category/${boots.id}`, { slug: 'winter-boots' });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(await lookup('/c/boots')).toMatchObject({ status: 301, location: '/c/winter-boots' });
    const auto = await app.call(
      editor,
      'GET',
      `/url-redirect?filter=${encodeURIComponent(JSON.stringify({ origin: { eq: 'auto_slug_change' } }))}`,
    );
    expect(auto.body['items']).toEqual([
      expect.objectContaining({
        source_path_normalized: '/c/boots',
        target_entity: { type: 'category', id: boots.id },
        origin_entity: { type: 'category', id: boots.id },
      }),
    ]);

    // Back to the old slug: the old redirect is reclaimed, the new path redirects instead.
    await patch(`/category/${boots.id}`, { slug: 'boots' });
    expect(await lookup('/c/boots')).toBeNull();
    expect(await lookup('/c/winter-boots')).toMatchObject({ location: '/c/boots' });
    const all = await app.call(
      editor,
      'GET',
      `/url-redirect?search=boots&sort=${encodeURIComponent(JSON.stringify([{ field: 'created_at', direction: 'asc' }]))}`,
    );
    expect(
      (
        all.body['items'] as {
          source_path: string;
          is_enabled: boolean;
          disabled_reason: string | null;
        }[]
      ).map((r) => [r.source_path, r.is_enabled, r.disabled_reason]),
    ).toEqual([
      ['/c/boots', false, 'reclaimed'],
      ['/c/winter-boots', true, null],
    ]);
  });

  it('updates, lists, deletes and checks permissions', async () => {
    const made = await post('/url-redirect', {
      source_path: '/to-disable',
      target_type: 'path',
      target_path: '/somewhere',
    });
    const id = made.body['id'] as string;
    const disabled = await patch(`/url-redirect/${id}`, { is_enabled: false, expected_version: 1 });
    expect(disabled.status, JSON.stringify(disabled.body)).toBe(200);
    expect(disabled.body).toMatchObject({
      is_enabled: false,
      disabled_reason: 'manual',
      version: 2,
    });
    expect(await lookup('/to-disable')).toBeNull();
    const stale = await patch(`/url-redirect/${id}`, { note: 'x', expected_version: 1 });
    expect(stale.status).toBe(409);

    const gone = await app.call(
      editor,
      'GET',
      `/url-redirect?filter=${encodeURIComponent(JSON.stringify({ status_code: { eq: 410 } }))}`,
    );
    expect((gone.body['items'] as { source_path: string }[]).map((r) => r.source_path)).toEqual([
      '/discontinued',
    ]);

    expect(
      (await app.call(reader, 'POST', '/url-redirect', { source_path: '/r', target_type: 'none' }))
        .status,
    ).toBe(403);
    expect((await app.call(reader, 'GET', `/url-redirect/${id}`)).status).toBe(200);

    const deleted = await app.call(editor, 'DELETE', `/url-redirect/${id}`, {});
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect((await app.call(editor, 'GET', `/url-redirect/${id}`)).status).toBe(404);
    const deletions = await app.eventsOf('url_redirect.deleted');
    expect(deletions.filter((event) => JSON.stringify(event).includes(id)).length).toBe(1);
  });

  it('follows deleted_entity_behavior for a deleted category without a chosen one (BR-F21-45)', async () => {
    const make = async (name: string, extra: Json = {}) =>
      (await post('/category', { name, slug: name.toLowerCase(), ...extra })).body as {
        id: string;
        slug_path: string;
      };
    const remove = (id: string, body: Json = {}) =>
      app.call(deleter, 'DELETE', `/category/${id}`, body);
    const behave = async (category: string) => {
      const changed = await patch('/seo-settings', { deleted_entity_behavior: { category } });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    };
    const root = await make('Discontinued');
    expect((await remove(root.id)).status).toBeLessThan(300);
    expect(await lookup('/c/discontinued')).toMatchObject({ status: 301, location: '/' });

    await behave('gone');
    const child = await make('Sale', { parent_id: shoes.id });
    expect((await remove(child.id)).status).toBeLessThan(300);
    expect(await lookup(`/c/${child.slug_path}`)).toMatchObject({ status: 410, location: null });
    // The category picked for its products wins.
    const moved = await make('Outlet');
    const reassign = { products_strategy: 'reassign_to', reassign_to_id: shoes.id };
    expect((await remove(moved.id, reassign)).status).toBeLessThan(300);
    expect(await lookup('/c/outlet')).toMatchObject({ status: 301, location: '/c/shoes' });

    await behave('none');
    const quiet = await make('Quiet');
    expect((await remove(quiet.id)).status).toBeLessThan(300);
    expect(await lookup('/c/quiet')).toBeNull();
    await behave('redirect_parent');
  });

  it('follows the channel URL templates of the shop (/kategorija/…, locale prefixes)', async () => {
    await app.inEnvironment(async () => {
      for (const locale of ['en', 'sr']) {
        await db
          .insert(schema.channelLocale)
          .values({ environment_id: app.env.id, channel_id: pl.uuid, locale })
          .onConflictDoNothing();
      }
      await db
        .update(schema.channel)
        .set({
          storefront_base_url: 'https://olymp.example.ba',
          url_templates: {
            category: '{base_url}/kategorija/{category_path}',
            product: '{base_url}/proizvod/{product_slug}',
          },
        })
        .where(sql`${schema.channel.id} = ${pl.uuid}`);
    });
    await post('/url-redirect', {
      source_path: '/stara-obuca',
      target_type: 'entity',
      target_entity: { type: 'category', id: shoes.id },
    });
    expect(await lookup('/stara-obuca')).toMatchObject({
      status: 301,
      location: '/kategorija/shoes',
    });
    expect(await lookup('/sr/stara-obuca')).toMatchObject({ location: '/sr/kategorija/shoes' });

    // Automatic redirects are stored in the default form and match the shop's own URLs.
    const sandals = (await post('/category', { name: 'Sandals', slug: 'sandals' })).body as {
      id: string;
    };
    await patch(`/category/${sandals.id}`, { slug: 'summer-sandals' });
    expect(await lookup('/kategorija/sandals')).toMatchObject({
      status: 301,
      location: '/kategorija/summer-sandals',
    });
    expect(await lookup('/sr/kategorija/sandals')).toMatchObject({
      location: '/sr/kategorija/summer-sandals',
    });
    // The current URL itself is no redirect.
    expect(await lookup('/kategorija/summer-sandals')).toBeNull();
  });
});

describe('bulk operations (F21.14, dashboard CSV import)', () => {
  type Results = {
    results: {
      index: number;
      status: string;
      redirect_id: string | null;
      error: { code: string; field: string | null } | null;
    }[];
  };

  it('creates each row on its own and reports the refused ones', async () => {
    const response = await post('/url-redirect/bulk-create', {
      origin: 'import',
      items: [
        { source_path: '/wp/proteini', target_type: 'path', target_path: '/c/shoes' },
        {
          source_path: '/wp/stari-blog',
          target_type: 'url',
          target_url: 'https://blog.example.ba',
        },
        { source_path: '/robots.txt', target_type: 'path', target_path: '/c/shoes' },
        { source_path: '/wp/petlja', target_type: 'path', target_path: '/wp/petlja' },
        { source_path: '/wp/ugaseno', target_type: 'none', status_code: 410 },
      ],
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const { results } = response.body as Results;
    expect(results.map((r) => r.status)).toEqual([
      'created',
      'created',
      'failed',
      'failed',
      'created',
    ]);
    expect(results[2]?.error?.code).toBe('SOURCE_RESERVED');
    expect(results[3]?.error).toMatchObject({ code: 'REDIRECT_LOOP', field: 'target_path' });
    const imported = await app.call(editor, 'GET', `/url-redirect/${results[0]?.redirect_id}`);
    expect(imported.body).toMatchObject({ origin: 'import', status_code: 301 });
    expect(await lookup('/wp/proteini')).toMatchObject({ status: 301, location: '/c/shoes' });
    expect(await lookup('/wp/ugaseno')).toMatchObject({ status: 410, location: null });
  });

  it('creates redirects from CSV text and reports the unreadable lines (F21.15)', async () => {
    const csv = [
      'source;target;status;match',
      '/csv/stara;/c/shoes;;',
      '/csv/van;https://olymp.ba/akcija;302;',
      'bez-kose;/c/shoes;;',
      '/csv/ugasena;;;',
      '/csv/robots;/x;999;',
    ].join('\n');
    const dry = await post('/redirects/from-csv-text', { csv, dry_run: true });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body).toMatchObject({
      rows: 3,
      results: [],
      problems: [
        { line: 4, reason: 'source' },
        { line: 6, reason: 'status' },
      ],
    });
    expect(await lookup('/csv/stara')).toBeNull();
    const made = await post('/redirects/from-csv-text', { csv });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(
      (made.body['results'] as { line: number; status: string }[]).map((r) => [r.line, r.status]),
    ).toEqual([
      [2, 'created'],
      [3, 'created'],
      [5, 'created'],
    ]);
    expect(await lookup('/csv/stara')).toMatchObject({ status: 301, location: '/c/shoes' });
    expect(await lookup('/csv/van')).toMatchObject({ status: 302 });
    expect(await lookup('/csv/ugasena')).toMatchObject({ status: 410 });
  });

  it('skips, updates or refuses a source that already has a redirect', async () => {
    const item = { source_path: '/wp/dupli', target_type: 'path', target_path: '/c/shoes' };
    await post('/url-redirect/bulk-create', { items: [item] });
    const moved = { ...item, target_path: '/akcija' };
    const refused = (await post('/url-redirect/bulk-create', { items: [moved] })).body as Results;
    expect(refused.results[0]?.error?.code).toBe('UNIQUE');
    const skipped = (
      await post('/url-redirect/bulk-create', { items: [moved], on_conflict: 'skip' })
    ).body as Results;
    expect(skipped.results[0]?.status).toBe('skipped');
    expect(await lookup('/wp/dupli')).toMatchObject({ location: '/c/shoes' });
    const updated = (
      await post('/url-redirect/bulk-create', { items: [moved], on_conflict: 'update' })
    ).body as Results;
    expect(updated.results[0]).toMatchObject({
      status: 'updated',
      redirect_id: skipped.results[0]?.redirect_id,
    });
    expect(await lookup('/wp/dupli')).toMatchObject({ location: '/akcija' });
  });

  it('deletes the redirects nobody used for a while (purge_unused)', async () => {
    const ids: string[] = [];
    for (const name of ['unused', 'used', 'changed', 'new']) {
      const made = await post('/url-redirect', {
        source_path: `/purge-${name}`,
        target_type: 'path',
        target_path: '/x',
      });
      ids.push(made.body['id'] as string);
    }
    await app.inEnvironment(async () => {
      await db.execute(sql`update url_redirect
        set created_at = now() - interval '200 days',
          updated_at = case when source_path = '/purge-changed' then now()
            else now() - interval '200 days' end,
          last_hit_at = case when source_path = '/purge-used' then now() - interval '10 days' end
        where source_path in ('/purge-unused', '/purge-used', '/purge-changed')`);
    });
    const purge = (body: Json) => post('/url-redirect/purge-unused', body);
    const dry = await purge({ no_hits_days: 180, dry_run: true });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body).toMatchObject({
      count: 1,
      deleted: 0,
      sample: [{ source_path: '/purge-unused' }],
    });
    expect((await purge({ no_hits_days: 180, origin: 'import' })).body).toMatchObject({ count: 0 });
    expect((await purge({ no_hits_days: 180 })).body).toMatchObject({ count: 1, deleted: 1 });
    const left = await Promise.all(ids.map((id) => app.call(editor, 'GET', `/url-redirect/${id}`)));
    expect(left.map(({ status }) => status)).toEqual([404, 200, 200, 200]);
    expect((await purge({ no_hits_days: 30 })).status).toBe(422);
  });

  it('disables, enables and deletes by ids, each id on its own', async () => {
    const created = (
      await post('/url-redirect/bulk-create', {
        items: [
          { source_path: '/wp/a', target_type: 'path', target_path: '/c/shoes' },
          { source_path: '/wp/b', target_type: 'path', target_path: '/c/shoes' },
        ],
      })
    ).body as Results;
    const ids = created.results.map((r) => r.redirect_id as string);
    const missing = 'rdr_2KqX7mQ2nWc9RtYb1KzLpE';
    const disabled = await post('/url-redirect/bulk-disable', { ids: [...ids, missing] });
    expect(disabled.body).toMatchObject({ done: 2, errors: [{ id: missing, code: 'NOT_FOUND' }] });
    expect(await lookup('/wp/a')).toBeNull();
    const row = await app.call(editor, 'GET', `/url-redirect/${ids[0]}`);
    expect(row.body).toMatchObject({ is_enabled: false, disabled_reason: 'manual' });
    expect((await post('/url-redirect/bulk-enable', { ids })).body).toMatchObject({ done: 2 });
    expect(await lookup('/wp/a')).toMatchObject({ location: '/c/shoes' });
    const denied = await app.call(reader, 'POST', '/url-redirect/bulk-delete', { ids });
    expect(denied.status).toBe(403);
    expect((await post('/url-redirect/bulk-delete', { ids })).body).toMatchObject({
      done: 2,
      errors: [],
    });
    expect(await lookup('/wp/b')).toBeNull();
  });
});
