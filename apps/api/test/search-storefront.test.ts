import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { searchIndexBuilder } from '../src/search/index-builder.js';
import { largestDiscount } from '../src/search/projection.js';
import {
  categoryAttributeFacets,
  categoryNameScore,
  categoryTreeValues,
  decimalOf,
  minorOf,
} from '../src/search/storefront-search.js';
import { stopWordsFor } from '../src/search/stop-words.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F22.5 storefront search and browse (§8.3–§8.6, §9.1.1, §9.1.2): accents and stemming
 * (AC-F22-02), typos without identifier typos (AC-F22-03), exact identifiers first (AC-F22-04),
 * the result window (AC-F22-08), redirects (AC-F22-11), out-of-stock ranking (AC-F22-15),
 * synonyms, stop words, facets, filters, pins and the database fallback of browse.
 */

type Result = { status: number; body: Json };
type Hit = {
  id: string;
  name: string;
  position: number;
  match_type: string;
  pinned: boolean;
  availability: string;
  matched_variants: { id: string; sku: string | null }[];
  price: { min: { amount: string; currency: string } | null };
};
type Facet = {
  key: string;
  type: string;
  label?: string | null;
  attribute_slug?: string | null;
  count_true?: number;
  values?: {
    value: string;
    slug?: string | null;
    count: number;
    selected: boolean;
    parent?: string | null;
    depth?: number;
  }[];
  stats?: { min: string | null; max: string | null };
};
type Search = {
  total: number;
  page: number;
  per_page: number;
  next_cursor: string | null;
  index_version: number | null;
  hits: Hit[];
  facets: Facet[];
  redirect: { url: string; target_type: string } | null;
  active_filters: { key: string; values: string[]; label: string }[];
  sort: { applied: string; options: string[] };
  flags: { degraded: boolean; locale_fallback: boolean };
  query?: { normalized: string; query_truncated: boolean; corrected: string | null };
  fallback: { type: string; items: unknown[] } | null;
  context?: { type: string; id: string | null; name: string | null };
};
type Product = { id: string; variants: { id: string }[] };

let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
let other: { uuid: string; id: string };
let category: { id: string };
let bed: Product;
let runner: Product;
let walker: Product;
let shirt: Product;
const run = String(Date.now()).slice(-6);

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json = {}) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorCode = (result: Result) =>
  (result.body as { errors?: { code: string; field?: string }[] }).errors?.[0];
const query = (params: Record<string, unknown>) =>
  Object.entries(params)
    .map(
      ([key, value]) =>
        `${key}=${encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value))}`,
    )
    .join('&');
const searchRaw = (params: Record<string, unknown>, target = channel) =>
  store(`/search/products?${query({ channel: target.id, ...params })}`);
const search = async (params: Record<string, unknown>) => ok<Search>(await searchRaw(params));
const browse = async (params: Record<string, unknown>, target = channel) =>
  ok<Search>(await store(`/search/browse?${query({ channel: target.id, ...params })}`));
const names = (result: Search) => result.hits.map((hit) => hit.name);

let settingsVersion = 0;
async function ranking(outOfStock: 'keep' | 'demote' | 'bottom' | 'hide') {
  const updated = ok<{ version: number }>(
    await patch('/search-settings', {
      ...(settingsVersion > 0 ? { expected_version: settingsVersion } : {}),
      ranking: {
        popularity_weight: 0,
        out_of_stock: outOfStock,
        out_of_stock_factor: 0.5,
        personalization_weight: 0,
        new_arrival_days: 30,
        new_arrival_boost: 0,
        exact_identifier_boost: true,
      },
    }),
  );
  settingsVersion = updated.version;
}

/** Runs the worker's jobs until no build is in progress and no task is due. */
async function settle() {
  const builder = searchIndexBuilder();
  for (let round = 0; round < 30; round += 1) {
    await builder.tasks();
    await builder.tick();
    const busy = await app.inEnvironment(() =>
      db.execute(sql`
        select 1 from search_index where status in ('building', 'catching_up', 'validating')
        union all
        select 1 from search_index_task where not_before <= now()`),
    );
    if (busy.rows.length === 0) return;
  }
  throw new Error('search indexing did not settle');
}

const activate = (target: { uuid: string }) =>
  app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${target.uuid}`),
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'f22-storefront-search' });
  channel = await app.seedChannel('PL', 'PLN');
  await activate(channel);
  // AC-F22-02: a Polish channel (analyzer polish_morfologik).
  await app.inEnvironment(async () => {
    await db
      .insert(schema.environmentLocale)
      .values({ locale: 'pl', sort_order: 1 })
      .onConflictDoNothing();
    await db
      .update(schema.channel)
      .set({ default_locale: 'pl' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`);
  });
  admin = await app.seedKey([
    'attributes:read',
    'attributes:write',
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
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Sklep'), has_variants: false }),
    201,
  );
  category = ok<{ id: string }>(
    await post('/category', { name: `Meble ${run}`, slug: `meble-${run}` }),
    201,
  );
  const shoes = ok<{ id: string }>(
    await post('/category', { name: `Obuwie ${run}`, slug: `obuwie-${run}` }),
    201,
  );
  const make = async (name: string, variant: Json, extra: Json = {}): Promise<Product> =>
    ok<Product>(
      await post('/product', {
        product_type: type.id,
        name,
        status: 'active',
        primary_category: shoes.id,
        channel_listings: [
          {
            channel: channel.id,
            is_published: true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
        variants: [
          {
            sku: `SKU-${String(Math.random()).slice(2, 10)}`,
            track_inventory: false,
            channel_listings: [{ channel: channel.id, price: '100.00' }],
            ...variant,
          },
        ],
        ...extra,
      }),
      201,
    );
  bed = await make('Łóżko drewniane', {}, { primary_category: category.id });
  runner = await make('Sneakers Run', { gtin: '5901234123457' });
  // Tracked without stock: out of stock (F10).
  walker = await make('Sneakers Walk', { track_inventory: true });
  shirt = await make('Koszulka czarna', {
    sku: 'TSH-BLK-M',
    channel_listings: [{ channel: channel.id, price: '49.90' }],
  });
  await searchIndexBuilder().tick({ ensure: true });
  await settle();
  // A channel created after the build has no live index yet.
  other = await app.seedChannel('CZ', 'CZK');
  await activate(other);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('F22.5 helpers', () => {
  it('formats and parses amounts in minor units', () => {
    expect(decimalOf(4990, 2)).toBe('49.90');
    expect(decimalOf(5, 2)).toBe('0.05');
    expect(decimalOf(1200, 0)).toBe('1200');
    expect(minorOf('49.9', 2)).toBe(4990);
    expect(minorOf('49.999', 2)).toBeNull();
    expect(minorOf('abc', 2)).toBeNull();
  });

  it('builds the stop words of a locale (BR-F22-022)', () => {
    expect(stopWordsFor('pl', {}).has('i')).toBe(true);
    const own = stopWordsFor('pl', { pl: { use_default: false, add: ['Dla'], remove: [] } });
    expect([...own]).toEqual(['dla']);
    expect(
      stopWordsFor('bs-BA', { bs: { use_default: true, add: [], remove: ['i'] } }).has('i'),
    ).toBe(false);
  });
});

describe('F22.5 products.search (§9.1.1)', () => {
  it('finds a Polish name without its diacritics (AC-F22-02)', async () => {
    const result = await search({ q: 'lozko' });
    const [index] = await app
      .inEnvironment(() =>
        db.execute<{ locale: string }>(sql`select locale from search_index where status = 'live'`),
      )
      .then((found) => found.rows);
    expect(index?.locale).toBe('pl');
    expect(names(result).slice(0, 3)).toContain('Łóżko drewniane');
    expect(result.query?.normalized).toBe('lozko');
    expect(result.index_version).toBe(1);
    const hit = result.hits.find((entry) => entry.id === bed.id);
    expect(hit?.price.min).toEqual({ amount: '100.00', currency: 'PLN' });
    expect(hit?.match_type).toBe('text');
  });

  it('tolerates a typo but never in identifiers (AC-F22-03)', async () => {
    expect(names(await search({ q: 'sneakrs' }))).toEqual(
      expect.arrayContaining(['Sneakers Run', 'Sneakers Walk']),
    );
    const sku = await search({ q: 'TSH-BLK-N' });
    expect(sku.hits.some((hit) => hit.match_type === 'exact_identifier')).toBe(false);
    const exact = await search({ q: 'tsh-blk-m' });
    expect(exact.hits[0]).toMatchObject({ id: shirt.id, match_type: 'exact_identifier' });
  });

  it('puts the exact GTIN match first with its variant (AC-F22-04)', async () => {
    const result = await search({ q: '5901234123457' });
    expect(result.hits[0]).toMatchObject({
      id: runner.id,
      position: 1,
      match_type: 'exact_identifier',
    });
    expect(result.hits[0]?.matched_variants.map((variant) => variant.id)).toEqual([
      runner.variants[0]?.id,
    ]);
  });

  it('refuses pages beyond the result window (AC-F22-08)', async () => {
    const result = await searchRaw({ q: 'sneakers', page: 42, per_page: 24 });
    expect(result.status).toBe(422);
    expect(errorCode(result)?.code).toBe('SEARCH_RESULT_WINDOW_EXCEEDED');
    const fine = await search({ q: 'sneakers', page: 1, per_page: 1 });
    expect(fine.hits).toHaveLength(1);
    expect(fine.total).toBe(2);
    expect(fine.next_cursor).not.toBeNull();
    const next = await search({ q: 'sneakers', per_page: 1, after: fine.next_cursor });
    expect(next.page).toBe(2);
    expect(next.hits[0]?.id).not.toBe(fine.hits[0]?.id);
  });

  it('answers a redirect without hits and counts it (AC-F22-11)', async () => {
    const created = ok<{ id: string }>(
      await post('/search-redirect', {
        name: uniqueName('Zwroty'),
        queries: [`returns ${run}`],
        target_type: 'url',
        target_url: '/pages/returns-policy',
      }),
      201,
    );
    const result = await search({ q: `Returns ${run} ` });
    expect(result.redirect).toEqual({
      url: '/pages/returns-policy',
      target_type: 'url',
      target_id: null,
    });
    expect(result.total).toBe(0);
    expect(result.hits).toEqual([]);
    const redirect = ok<{ hit_count: number; last_hit_at: string | null }>(
      await get(`/search-redirect/${created.id}`),
    );
    expect(redirect.hit_count).toBe(1);
    expect(redirect.last_hit_at).not.toBeNull();
  });

  it('demotes, sinks or hides out-of-stock products (AC-F22-15)', async () => {
    await ranking('demote');
    const demoted = await search({ q: 'sneakers', facets: 'in_stock' });
    expect(names(demoted)).toEqual(['Sneakers Run', 'Sneakers Walk']);
    expect(demoted.hits[1]).toMatchObject({ id: walker.id, availability: 'out_of_stock' });

    await ranking('bottom');
    expect(names(await search({ q: 'sneakers', sort: 'name_desc' }))).toEqual([
      'Sneakers Run',
      'Sneakers Walk',
    ]);

    await ranking('hide');
    const hidden = await search({ q: 'sneakers', facets: 'in_stock,price' });
    expect(names(hidden)).toEqual(['Sneakers Run']);
    expect(hidden.facets.find((facet) => facet.key === 'in_stock')?.count_true).toBe(1);
    await ranking('demote');
  });

  it('expands synonyms and drops stop words (BR-F22-021, BR-F22-022)', async () => {
    ok(
      await post('/search-synonym', {
        type: 'one_way',
        locale: 'pl',
        input_terms: [`buty${run}`],
        synonyms: ['sneakers'],
      }),
      201,
    );
    expect(names(await search({ q: `buty${run}` }))).toEqual(
      expect.arrayContaining(['Sneakers Run']),
    );
    expect(names(await search({ q: 'łóżko i' }))).toContain('Łóżko drewniane');
    // A set of several words matches as a run of the query's words (Search insights).
    ok(
      await post('/search-synonym', {
        type: 'one_way',
        input_terms: [`obuca i trcanje${run}`],
        synonyms: ['sneakers'],
      }),
      201,
    );
    expect(names(await search({ q: `obuca i trcanje${run}` }))).toEqual(
      expect.arrayContaining(['Sneakers Run', 'Sneakers Walk']),
    );
    expect(names(await search({ q: `obuca i trcanje${run} run` }))).toEqual(['Sneakers Run']);
  });

  it('filters by facets and explains unknown ones (§8.5, E-07)', async () => {
    const cheap = await search({
      q: '',
      filters: { price: { max: '50.00' } },
      facets: ['price', 'category'],
    });
    expect(names(cheap)).toEqual(['Koszulka czarna']);
    expect(cheap.active_filters).toEqual([
      expect.objectContaining({ key: 'price', values: ['50.00'] }),
    ]);
    const inCategory = await search({ filters: { category_ids: [category.id] } });
    expect(names(inCategory)).toEqual(['Łóżko drewniane']);
    const categories = (await search({ facets: 'category' })).facets.find(
      (facet) => facet.key === 'category',
    );
    expect(categories?.values?.find((value) => value.value === category.id)?.count).toBe(1);

    const unknown = await searchRaw({ filters: { colour: ['red'] } });
    expect(errorCode(unknown)).toMatchObject({
      code: 'SEARCH_INVALID_FILTER',
      field: 'filters.colour',
    });
    const reversed = await searchRaw({ filters: { price: { min: '9', max: '1' } } });
    expect(errorCode(reversed)?.code).toBe('SEARCH_INVALID_FILTER');
  });

  it('pins products of a live rule (§8.6)', async () => {
    const rule = ok<{ id: string }>(
      await post('/search-merchandising-rule', {
        name: uniqueName('Pin'),
        trigger_type: 'query',
        query_match: 'exact',
        queries: ['sneakers'],
        actions: { pins: [{ product_id: bed.id, position: 1 }] },
      }),
      201,
    );
    ok(await post(`/search-merchandising-rule/${rule.id}/activate`));
    const result = await search({ q: 'sneakers' });
    expect(result.hits[0]).toMatchObject({ id: bed.id, pinned: true, match_type: 'pinned' });
    expect(result.total).toBe(3);
    // Pins must pass the shopper's filters (BR-F22-017).
    const filtered = await search({ q: 'sneakers', filters: { price: { min: '60' } } });
    expect(filtered.hits.some((hit) => hit.id === bed.id)).toBe(true);
    const excluded = await search({ q: 'sneakers', filters: { ids: [runner.id] } });
    expect(names(excluded)).toEqual(['Sneakers Run']);
    ok(await post(`/search-merchandising-rule/${rule.id}/pause`));
  });

  it('browses with an empty query and answers SEARCH_UNAVAILABLE without an index (E-03)', async () => {
    const all = await search({ q: '' });
    expect(all.total).toBe(4);
    expect(all.sort.applied).toBe('featured');
    expect(all.hits.every((hit) => hit.match_type === 'browse')).toBe(true);
    const none = await searchRaw({ q: 'x' }, other);
    expect(none.status).toBe(503);
    expect(errorCode(none)?.code).toBe('SEARCH_UNAVAILABLE');
  });
});

describe('F22.8 zero results (§8.7)', () => {
  async function typo(enabled: boolean) {
    const updated = ok<{ version: number }>(
      await patch('/search-settings', {
        ...(settingsVersion > 0 ? { expected_version: settingsVersion } : {}),
        typo_tolerance: enabled
          ? null
          : {
              enabled: false,
              min_word_length_one_typo: 4,
              min_word_length_two_typos: 8,
              disable_on_fields: ['sku', 'gtin', 'mpn'],
              disable_on_words: [],
              allow_on_numbers: false,
            },
      }),
    );
    settingsVersion = updated.version;
  }

  it('searches the corrected query when nothing matches (AC-F22-16)', async () => {
    await typo(false);
    try {
      const result = await search({ q: 'sneekers' });
      expect(result.query?.corrected).toBe('sneakers');
      expect(names(result)).toEqual(expect.arrayContaining(['Sneakers Run', 'Sneakers Walk']));
      expect(result.fallback).toBeNull();
    } finally {
      await typo(true);
    }
  });

  it('relaxes to any word before giving up', async () => {
    const result = await search({ q: 'sneakers lozko' });
    expect(names(result)).toEqual(expect.arrayContaining(['Sneakers Run', 'Łóżko drewniane']));
    expect(result.query?.corrected).toBeNull();
  });

  it('answers the popular products when nothing matches at all', async () => {
    const result = await search({ q: 'qqxxzzwv' });
    expect(result.total).toBe(0);
    expect(result.hits).toEqual([]);
    expect(result.fallback?.type).toBe('popular_in_channel');
    expect(result.fallback?.items.length ?? 0).toBeGreaterThan(0);
  });

  it('answers the products of the category closest to the query (suggested_category)', async () => {
    expect(categoryNameScore('muške patika', 'Patike')).toBe(1);
    expect(categoryNameScore('patike', 'Patike i cipele')).toBeCloseTo(0.5);
    expect(categoryNameScore('pas', 'Patike')).toBe(0);
    const zero = async (fallback: string | null) => {
      const updated = ok<{ version: number }>(
        await patch('/search-settings', {
          expected_version: settingsVersion,
          zero_results:
            fallback === null
              ? null
              : {
                  relax_operator: false,
                  did_you_mean: false,
                  max_edit_distance: 2,
                  fallback,
                  fallback_limit: 12,
                },
        }),
      );
      settingsVersion = updated.version;
    };
    await zero('suggested_category');
    try {
      const result = await search({ q: `mebla ${run} qqxxzzwv` });
      expect(result.total).toBe(0);
      expect(result.fallback).toMatchObject({
        type: 'suggested_category',
        category: { id: category.id },
      });
      expect(result.fallback?.items).toHaveLength(1);
      // No category is close: the channel's best sellers.
      expect((await search({ q: 'qqxxzzwv' })).fallback?.type).toBe('popular_in_channel');
    } finally {
      await zero(null);
    }
  });
});

describe('F22.6 products.facets (§9.1.3)', () => {
  type FacetsResult = {
    total: number;
    facets: Search['facets'];
    active_filters: { key: string; values: string[] }[];
    hits?: unknown;
  };
  const facetsOf = async (params: Record<string, unknown>) =>
    ok<FacetsResult>(await store(`/search/facets?${query({ channel: channel.id, ...params })}`));

  it('answers the facets of a search without hits', async () => {
    const result = await facetsOf({ q: 'sneakers', facets: 'category,price' });
    expect(result.hits).toBeUndefined();
    expect(result.total).toBe(2);
    const price = result.facets.find((facet) => facet.key === 'price');
    expect(price?.type).toBe('range');
  });

  it('answers the facets of a category with the shopper filters', async () => {
    const result = await facetsOf({
      category: category.id,
      facets: ['category'],
      filters: { price: { max: '500.00' } },
    });
    expect(result.total).toBe(1);
    expect(result.active_filters).toEqual([expect.objectContaining({ key: 'price' })]);
    const both = await store(
      `/search/facets?${query({ channel: channel.id, q: 'x', category: category.id })}`,
    );
    expect(both.status).toBe(422);
  });
});

describe('F22.5 products.list (§9.1.2)', () => {
  it('lists a category with its context', async () => {
    const result = await browse({ category: category.id });
    expect(names(result)).toEqual(['Łóżko drewniane']);
    expect(result.context).toMatchObject({ type: 'category', id: category.id });
    expect(result.flags.degraded).toBe(false);
    const missing = await store(
      `/search/browse?${query({ channel: channel.id, category: 'nie-ma-takiej' })}`,
    );
    expect(missing.status).toBe(404);
  });

  it('falls back to the database listing without a live index (§8.12)', async () => {
    const result = await browse({}, other);
    expect(result.flags.degraded).toBe(true);
    expect(result.facets).toEqual([]);
  });
});

describe('F22.6 part 3: the category tree (§8.5)', () => {
  const nodes = new Map(
    Object.entries({
      food: ['food'],
      bars: ['food', 'bars'],
      vegan: ['food', 'bars', 'vegan'],
      drinks: ['food', 'drinks'],
      gear: ['gear'],
    }).map(([id, path]) => [id, { name: id, path }]),
  );
  const counts = [
    { id: 'food', count: 9 },
    { id: 'bars', count: 6 },
    { id: 'gear', count: 4 },
    { id: 'drinks', count: 3 },
    { id: 'vegan', count: 2 },
    { id: 'hidden', count: 2 },
  ];
  const tree = (selected: string[], root: string | null = null, maxValues = 20) =>
    categoryTreeValues({ counts, nodes, selected, root, maxValues }).map(
      (entry) => `${'-'.repeat(entry.depth)}${entry.value}`,
    );

  it('lists the top level, and children below opened categories only', () => {
    expect(tree([])).toEqual(['food', 'gear']);
    expect(tree(['food'])).toEqual(['food', '-bars', '-drinks', 'gear']);
    expect(tree(['bars'])).toEqual(['food', '-bars', '--vegan', '-drinks', 'gear']);
  });

  it('starts below the browsed category', () => {
    expect(tree([], 'food')).toEqual(['bars', 'drinks']);
    expect(tree(['bars'], 'food')).toEqual(['bars', '-vegan', 'drinks']);
  });

  it('cuts each level but never a selected branch, and passes over a hidden parent', () => {
    expect(tree(['drinks'], null, 1)).toEqual(['food', '-bars', '-drinks']);
    const without = counts.filter((entry) => entry.id !== 'bars');
    expect(
      categoryTreeValues({ counts: without, nodes, selected: ['food'], root: null, maxValues: 20 })
        .filter((entry) => entry.parent === 'food')
        .map((entry) => entry.value),
    ).toEqual(['drinks', 'vegan']);
  });
});

describe('F22.6 part 2: shop facets and the discount sort', () => {
  let wood: { id: string };
  let material: { id: string; slug: string };
  let oak: Product;
  let pine: Product;

  beforeAll(async () => {
    material = ok<{ id: string; slug: string }>(
      await post('/attribute', {
        name: `Materijal ${run}`,
        input_type: 'dropdown',
        filterable_in_storefront: true,
        values: [{ name: 'Oak' }, { name: 'Pine' }],
      }),
      201,
    );
    const type = ok<{ id: string }>(
      await post('/product-type', {
        name: uniqueName('Stoly'),
        has_variants: false,
        product_attributes: [{ attribute: material.id }],
      }),
      201,
    );
    wood = ok<{ id: string }>(
      await post('/category', {
        name: `Drewno ${run}`,
        slug: `drewno-${run}`,
        facet_config: {
          mode: 'replace',
          facets: [
            {
              type: 'attribute',
              attribute: material.id,
              display: 'checkbox',
              label_override: { pl: 'Drewno' },
            },
          ],
          hidden: [],
        },
      }),
      201,
    );
    const table = (name: string, value: string, compareAt: string) =>
      post('/product', {
        product_type: type.id,
        name,
        status: 'active',
        primary_category: wood.id,
        attributes: [{ attribute: material.id, dropdown: { value: `slug:${value}` } }],
        channel_listings: [
          {
            channel: channel.id,
            is_published: true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
        variants: [
          {
            sku: `SKU-${String(Math.random()).slice(2, 10)}`,
            track_inventory: false,
            channel_listings: [{ channel: channel.id, price: '100.00', compare_at: compareAt }],
          },
        ],
      });
    pine = ok<Product>(await table('Stół sosnowy', 'pine', '125.00'), 201);
    oak = ok<Product>(await table('Stół dębowy', 'oak', '200.00'), 201);
    // No worker here: queue the new products for the incremental indexer.
    ok(
      await post('/search-index/reindex-entities', {
        entity_type: 'product',
        ids: [pine.id, oak.id],
      }),
    );
    await settle();
  }, 120_000);

  it('computes the largest percentage off of a variant (§5.1.1 discount_percent)', () => {
    expect(
      largestDiscount([
        { price: 10_000, discounted_price: 10_000, compare_at: 12_500 },
        { price: 10_000, discounted_price: 7_500, compare_at: null },
        { price: 0, discounted_price: 0, compare_at: 100 },
      ]),
    ).toBe(25);
    expect(largestDiscount([{ price: 300, discounted_price: 200, compare_at: null }])).toBe(
      33.3333,
    );
    expect(largestDiscount([{ price: null, discounted_price: null, compare_at: 5 }])).toBe(0);
  });

  it('turns a category facet configuration into facets', () => {
    expect(
      categoryAttributeFacets(
        [
          { type: 'price', display: 'range_slider' },
          {
            type: 'attribute',
            attribute: 'atr_a',
            attribute_slug: 'size',
            display: 'radio',
            max_visible_values: 8,
            label_override: { bs: 'Veličina' },
          },
          {
            type: 'attribute',
            attribute: 'atr_b',
            attribute_slug: 'drop',
            display: 'range_slider',
          },
          { type: 'attribute', attribute: 'color', attribute_slug: 'color', display: 'swatch' },
        ],
        'bs',
      ),
    ).toEqual([
      {
        key: 'size',
        type: 'term',
        source: 'attribute',
        attribute_id: 'atr_a',
        label: 'Veličina',
        multi_select: false,
        display: 'list',
        max_values: 8,
      },
      {
        key: 'drop',
        type: 'range',
        source: 'attribute',
        attribute_id: 'atr_b',
        label: null,
        buckets: 'auto',
        display: 'slider',
      },
    ]);
  });

  it("offers the category's attribute facets with slugs (§5.1.0.a)", async () => {
    const result = await browse({ category: wood.id });
    expect(names(result).sort()).toEqual(['Stół dębowy', 'Stół sosnowy']);
    const facet = result.facets.find((entry) => entry.key === material.slug);
    expect(facet).toMatchObject({ type: 'term', label: 'Drewno', attribute_slug: material.slug });
    expect(facet?.values?.map((value) => [value.slug, value.count]).sort()).toEqual([
      ['oak', 1],
      ['pine', 1],
    ]);
    expect(result.facets.find((entry) => entry.key === 'price')?.attribute_slug).toBeNull();
    // Outside the category the key is not a facet.
    const elsewhere = await searchRaw({ filters: { [material.slug]: ['oak'] } });
    expect(errorCode(elsewhere)?.code).toBe('SEARCH_INVALID_FILTER');
  });

  it('filters an attribute facet by value slug or id', async () => {
    const bySlug = await browse({ category: wood.id, filters: { [material.slug]: ['oak'] } });
    expect(names(bySlug)).toEqual(['Stół dębowy']);
    const facet = bySlug.facets.find((entry) => entry.key === material.slug);
    const oakValue = facet?.values?.find((value) => value.slug === 'oak');
    expect(oakValue?.selected).toBe(true);
    // Disjunctive: the facet still counts the other value.
    expect(facet?.values?.find((value) => value.slug === 'pine')?.count).toBe(1);
    const byId = await browse({
      category: wood.id,
      filters: { [material.slug]: [oakValue?.value ?? ''] },
    });
    expect(names(byId)).toEqual(['Stół dębowy']);
    // The tree of a selected subcategory: its parent, then itself, with their places.
    const opened = await search({ filters: { category: [wood.id] }, facets: 'category' });
    const top = opened.facets.find((entry) => entry.key === 'category')?.values ?? [];
    expect(top.find((entry) => entry.value === wood.id)).toMatchObject({
      parent: null,
      depth: 0,
      selected: true,
    });
    const unknown = await browse({ category: wood.id, filters: { [material.slug]: ['teak'] } });
    expect(unknown.total).toBe(0);
    const facets = ok<{ total: number }>(
      await store(
        `/search/facets?${query({
          channel: channel.id,
          category: wood.id,
          filters: { [material.slug]: ['pine'] },
        })}`,
      ),
    );
    expect(facets.total).toBe(1);
  });

  it('sorts by the largest discount, then newest (S-3 discount)', async () => {
    const result = await browse({ category: wood.id, sort: 'discount' });
    expect(result.hits.map((hit) => hit.id)).toEqual([oak.id, pine.id]);
    expect(result.sort.applied).toBe('discount');
    expect(result.sort.options).toContain('discount');
  });
});
