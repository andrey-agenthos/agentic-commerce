import { registry } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateTools } from '../src/mcp/tools.js';
import { PostgresSearchEngine } from '../src/search/engine/postgres-engine.js';
import { searchIndexBuilder } from '../src/search/index-builder.js';
import { availabilityOf, quantityBucket } from '../src/search/projection.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F22.3 document projection and blue/green rebuilds (§5.1.1, §5.1.6, §7.1, §8.1, §8.9, §9.2.3):
 * the first index of every channel × locale, rebuilds that keep the live version serving, the
 * alias swap, rollback within 24 h (AC-F22-18), cancellation and the cleanup of old versions.
 */

type Result = { status: number; body: Json };
type Product = { id: string; variants: { id: string }[] };
type IndexVersion = {
  id: string;
  alias: string;
  index_version: number;
  status: string;
  reason: string;
  document_count: number;
  expected_document_count: number | null;
  rollback_until: string | null;
  error: { code: string } | null;
};
type AliasEntry = {
  alias: string;
  locale: string;
  live: IndexVersion | null;
  building: IndexVersion | null;
  rollback: IndexVersion | null;
  health: string;
};

let app: CatalogApp;
let admin: string;
let channel: { uuid: string; id: string };
let locale: string;
let bench: Product;
let shirt: Product;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) => errorOf(result)?.code;
const HOUR = 3_600_000;

const aliases = async () => ok<{ items: AliasEntry[] }>(await get('/search-index')).items;
const aliasOfLocale = async (locale: string) => {
  const found = (await aliases()).find((entry) => entry.locale === locale);
  if (!found) throw new Error(`no index for ${locale}`);
  return found;
};
const eventsOf = (type: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${type}`),
  );
const engine = new PostgresSearchEngine();
const search = (alias: string, text: string) =>
  app.inEnvironment(() =>
    engine.query(alias, {
      tokens: text.split(' ').map((token) => ({ text: token })),
      offset: 0,
      limit: 20,
    }),
  );

/** Runs the worker's tick until nothing is in progress. */
async function settle(options: { now?: () => Date } = {}) {
  const builder = searchIndexBuilder(options.now ? { now: options.now } : {});
  for (let round = 0; round < 20; round += 1) {
    await builder.tick();
    const busy = await app.inEnvironment(() =>
      db.execute(
        sql`select 1 from search_index where status in ('building', 'catching_up', 'validating')`,
      ),
    );
    if (busy.rows.length === 0) return;
  }
  throw new Error('builds did not settle');
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'f22-search-index' });
  channel = await app.seedChannel('BA', 'BAM');
  locale = await app.inEnvironment(async () => {
    const [row] = await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`)
      .returning({ locale: schema.channel.default_locale });
    return row?.locale ?? 'en';
  });
  admin = await app.seedKey([
    'channels:read',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'search_settings:read',
    'search_settings:write',
    'search_settings:reindex',
  ]);
  const single = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Gym'), has_variants: false }),
    201,
  );
  const sized = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Wear'), has_variants: true }),
    201,
  );
  const parent = ok<{ id: string }>(await post('/category', { name: uniqueName('Teretana') }), 201);
  const child = ok<{ id: string }>(
    await post('/category', { name: uniqueName('Klupe'), parent_id: parent.id }),
    201,
  );
  const make = async (
    name: string,
    options: { published?: boolean; prices?: string[]; type?: string; category?: string } = {},
  ) =>
    ok<Product>(
      await post('/product', {
        product_type: options.type ?? single.id,
        name,
        status: 'active',
        primary_category: options.category ?? parent.id,
        channel_listings: [
          {
            channel: channel.id,
            is_published: options.published ?? true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
        variants: (options.prices ?? ['100.00']).map((price, index) => ({
          sku: `${name.slice(0, 3).toUpperCase()}-${String(index)}-${String(Math.random()).slice(2, 8)}`,
          channel_listings: [{ channel: channel.id, price }],
        })),
      }),
      201,
    );
  bench = await make('Klupa za bench press', { prices: ['200.00'], category: child.id });
  await make('Stalak za šipku', { prices: ['500.00'] });
  shirt = await make('Majica Olymp', { prices: ['30.00', '25.50'], type: sized.id });
  await make('Skriveni proizvod', { published: false });
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('F22.3 projection helpers (§8.1)', () => {
  it('maps the shopper availability and buckets quantities', () => {
    const base = {
      stock_status: 'in_stock' as const,
      is_available: true,
      quantity_available: 3,
      is_low_stock: false,
      max_quantity_per_checkout: null,
      preorder: null,
      backorder: false,
    };
    expect(availabilityOf(undefined)).toBe('in_stock');
    expect(availabilityOf(base)).toBe('in_stock');
    expect(availabilityOf({ ...base, is_low_stock: true })).toBe('low_stock');
    expect(availabilityOf({ ...base, stock_status: 'out_of_stock', is_available: false })).toBe(
      'out_of_stock',
    );
    expect(
      availabilityOf({
        ...base,
        stock_status: 'out_of_stock',
        is_available: true,
        backorder: true,
      }),
    ).toBe('backorder');
    expect(availabilityOf({ ...base, preorder: { end_at: null, remaining: null } })).toBe(
      'preorder',
    );
    expect([0, 1, 4, 15, 99, null].map(quantityBucket)).toEqual([
      '0',
      '1',
      '2-5',
      '6-20',
      '>20',
      null,
    ]);
  });
});

describe('F22.3 index builds (§7.1, §8.9)', () => {
  it('builds the first index of every channel locale and promotes it (BR-F22-003, -004)', async () => {
    await searchIndexBuilder().tick({ ensure: true });
    await settle();
    const entry = await aliasOfLocale(locale);
    expect(entry.alias).toMatch(/^e[0-9a-f]{8}_c[0-9a-f]{8}_[a-z0-9_]+_products$/);
    expect(entry.live).toMatchObject({
      index_version: 1,
      status: 'live',
      reason: 'initial',
      document_count: 3,
      expected_document_count: 3,
    });
    expect(entry.building).toBeNull();
    expect(entry.health).toBe('ok');
    const started = await eventsOf('search.index.build_started');
    expect(started.length).toBeGreaterThanOrEqual(1);
    const promoted = await eventsOf('search.index.promoted');
    expect(promoted.at(-1)?.data).toMatchObject({
      version: 1,
      previous_version: null,
      rollback: false,
    });

    // The unpublished product is not indexed (BR-F22-001); folded search finds the rest.
    const found = await search(entry.alias, 'sipku');
    expect(found.total).toBe(1);
    const byName = await search(entry.alias, 'klupa');
    expect(byName.hits.map((hit) => hit.id)).toEqual([bench.id]);
    expect((await search(entry.alias, 'skriveni')).total).toBe(0);
  });

  it('projects the §5.1.1 document', async () => {
    const entry = await aliasOfLocale(locale);
    const shown = ok<{ index_version: number; document: Json }>(
      await post('/search-index/document', { alias: entry.alias, product: shirt.id }),
    );
    expect(shown.index_version).toBe(1);
    const document = shown.document as {
      id: string;
      name: string;
      currency: string;
      price_min: number;
      price_max: number;
      discounted_price_min: number;
      on_sale: boolean;
      availability: string;
      in_stock: boolean;
      variants: {
        id: string;
        sku: string;
        price: number;
        quantity_available_bucket: string | null;
      }[];
      categories: { id: string; path_ids: string[] }[];
      popularity: number;
    };
    expect(document).toMatchObject({
      id: shirt.id,
      name: 'Majica Olymp',
      currency: 'BAM',
      price_min: 2550,
      price_max: 3000,
      discounted_price_min: 2550,
      on_sale: false,
      // Tracked variants without stock in any warehouse of the channel (F10).
      availability: 'out_of_stock',
      in_stock: false,
      popularity: 0,
    });
    expect(document.variants.map((variant) => variant.price).sort()).toEqual([2550, 3000]);
    // BR-F22-002: never exact quantities, never cost prices.
    expect(JSON.stringify(document)).not.toContain('cost');
    expect(Object.keys(document.variants[0] ?? {})).not.toContain('quantity_available');
    const benchDoc = ok<{ document: { categories: { id: string; path_ids: string[] }[] } }>(
      await post('/search-index/document', { alias: entry.alias, product: bench.id }),
    ).document;
    // Hierarchical: the child category carries its parent in `path_ids`.
    expect(benchDoc.categories[0]?.path_ids).toHaveLength(2);
    expect(benchDoc.categories[0]?.path_ids[1]).toBe(benchDoc.categories[0]?.id);
    expect(
      code(await post('/search-index/document', { alias: entry.alias, product: 'prd_unknown' })),
    ).toBe('NOT_FOUND');
  });

  it('rebuilds while the live version serves, then rolls back within 24 h (AC-F22-18)', async () => {
    const before = await aliasOfLocale(locale);
    const started = ok<{ data: IndexVersion[] }>(
      await post('/search-index/reindex', { scope: 'all' }),
    ).data;
    expect(started.map((row) => [row.index_version, row.status, row.reason])).toContainEqual([
      2,
      'building',
      'manual',
    ]);
    const during = await aliasOfLocale(locale);
    expect(during.live?.index_version).toBe(1);
    expect(during.building?.index_version).toBe(2);
    expect((await search(before.alias, 'klupa')).total).toBe(1);

    await settle();
    const after = await aliasOfLocale(locale);
    expect(after.live?.index_version).toBe(2);
    expect(after.rollback).toMatchObject({ index_version: 1, status: 'retired' });
    expect(after.rollback?.rollback_until).not.toBeNull();
    expect((await search(after.alias, 'klupa')).total).toBe(1);

    const rolled = ok<IndexVersion>(await post('/search-index/rollback', { alias: after.alias }));
    expect(rolled).toMatchObject({ index_version: 1, status: 'live' });
    const promoted = await eventsOf('search.index.promoted');
    expect(promoted.at(-1)?.data).toMatchObject({
      version: 1,
      previous_version: 2,
      rollback: true,
    });
    expect((await aliasOfLocale(locale)).rollback?.index_version).toBe(2);
    // Forward again: version 2 was retired a moment ago.
    ok(await post('/search-index/rollback', { alias: after.alias }));
    expect((await aliasOfLocale(locale)).live?.index_version).toBe(2);
  });

  it('cancels builds, refuses what the state machine does not allow and cleans up (§7.1)', async () => {
    const [building] = ok<{ data: IndexVersion[] }>(
      await post('/search-index/reindex', { scope: 'channel', channel: channel.id, locale }),
    ).data;
    if (!building) throw new Error('no build');
    // A build further than 80 % is not superseded by a manual request.
    await app.inEnvironment(() =>
      db.execute(sql`update search_index set progress_pct = 90 where alias = ${building.alias}
        and status = 'building'`),
    );
    expect(
      code(await post('/search-index/reindex', { scope: 'alias', alias: building.alias })),
    ).toBe('SEARCH_REINDEX_IN_PROGRESS');
    const cancelled = ok<IndexVersion>(await post(`/search-index/${building.id}/cancel-build`, {}));
    expect(cancelled).toMatchObject({ status: 'failed', error: { code: 'SUPERSEDED' } });
    expect((await eventsOf('search.index.build_failed')).length).toBeGreaterThanOrEqual(1);
    expect(code(await post(`/search-index/${building.id}/cancel-build`, {}))).toBe(
      'STATE_TRANSITION',
    );

    // 25 h later the retired version is deleted with its physical index; rollback is gone.
    const entry = await aliasOfLocale(locale);
    const retired = entry.rollback;
    expect(retired).not.toBeNull();
    await searchIndexBuilder({ now: () => new Date(Date.now() + 25 * HOUR) }).tick();
    const swept = ok<IndexVersion>(await get(`/search-index/${retired?.id ?? ''}`));
    expect(swept.status).toBe('deleted');
    expect(code(await post('/search-index/rollback', { alias: entry.alias }))).toBe(
      'SEARCH_ROLLBACK_UNAVAILABLE',
    );
    // Live search is untouched.
    expect((await search(entry.alias, 'majica')).total).toBe(1);
  });

  it('starts a settings_change build 10 minutes after an index-affecting change (BR-F22-006)', async () => {
    const updated = ok<{ reindex_required: boolean }>(
      await app.call(admin, 'PATCH', '/search-settings', {
        analyzer_overrides: { [locale]: 'standard_folding' },
      }),
    );
    expect(updated.reindex_required).toBe(true);
    await searchIndexBuilder().tick();
    expect((await aliasOfLocale(locale)).building).toBeNull();
    const later = () => new Date(Date.now() + 11 * 60_000);
    await searchIndexBuilder({ now: later }).tick({ budgetMs: 0 });
    const building = (await aliasOfLocale(locale)).building;
    expect(building).toMatchObject({ reason: 'settings_change' });
    const settings = ok<{ reindex_required: boolean }>(await get('/search-settings'));
    expect(settings.reindex_required).toBe(false);
    await settle({ now: later });
    expect((await aliasOfLocale(locale)).live?.reason).toBe('settings_change');
  });

  it('lists every index operation as an MCP tool', () => {
    const names = new Set(generateTools(registry).map((tool) => tool.operation.name));
    for (const name of [
      'search_index.list',
      'search_index.get',
      'search_index.reindex',
      'search_index.cancel_build',
      'search_index.rollback',
      'search_index.document',
    ]) {
      expect(names.has(name), name).toBe(true);
    }
  });
});
