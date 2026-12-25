import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { searchIndexBuilder } from '../src/search/index-builder.js';
import {
  clearPopularQueries,
  hasPersonalData,
  isBotAgent,
  localDateIn,
  maskQuery,
  purgeSearchQueryLog,
  rollupSearchQueries,
  truncateIp,
  userAgentFamily,
} from '../src/search/query-log.js';
import { searchQueryLog } from '../src/search/search.module.js';
import { storeTimezone } from '../src/search/storefront-labels.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F22.10 part 1: the search query log (§5.1.5: masking, person only with a visitor id, zero
 * results, browse context), the daily rollup (§5.2.8), retention, and popular queries in
 * `search.suggest` (§8.8, BR-F22-028, AC-F22-17).
 */

type Result = { status: number; body: Json };
type LogRow = {
  id: string;
  source: string;
  query_raw: string | null;
  query_normalized: string | null;
  visitor_id: string | null;
  session_id: string | null;
  result_count: number;
  is_zero_result: boolean;
  fallback_used: string;
  context_type: string;
  context_id: string | null;
  local_date: string;
  locale: string;
};
type Suggest = { queries: { text: string; highlight: string; count_30d: number }[] };

let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
let category: { id: string };
const run = String(Date.now()).slice(-6);
const word = `trampolin${run}`;

const patch = (url: string, body: Json = {}) => app.call(admin, 'PATCH', url, body);
const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const query = (params: Record<string, unknown>) =>
  Object.entries(params)
    .map(
      ([key, value]) =>
        `${key}=${encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value))}`,
    )
    .join('&');
const search = async (params: Record<string, unknown>) =>
  ok<{ query_id: string; total: number }>(
    await store(`/search/products?${query({ channel: channel.id, ...params })}`),
  );
const suggest = async (q: string) =>
  ok<Suggest>(await store(`/search/suggest?${query({ channel: channel.id, q })}`));

async function logRow(queryId: string): Promise<LogRow | undefined> {
  await searchQueryLog.flush();
  // An answer that was not logged keeps a query_id of no row.
  const id = decodePublicId('sq', queryId);
  if (id === undefined) return undefined;
  const rows = await app.inEnvironment(() =>
    db.execute<LogRow>(sql`
      select id, source, query_raw, query_normalized, visitor_id, session_id, result_count,
        is_zero_result, fallback_used, context_type, context_id, local_date::text, locale
      from search_query_log where id = ${id}`),
  );
  return rows.rows[0];
}

let settingsVersion = 0;
async function settings(body: Json) {
  const updated = ok<{ version: number }>(
    await patch('/search-settings', {
      ...(settingsVersion > 0 ? { expected_version: settingsVersion } : {}),
      ...body,
    }),
  );
  settingsVersion = updated.version;
}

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

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'f22-query-log' });
  channel = await app.seedChannel('SI', 'EUR');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`),
  );
  admin = await app.seedKey([
    'analytics:read',
    'categories:read',
    'categories:write',
    'channels:read',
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
    await post('/product-type', { name: uniqueName('Igre'), has_variants: false }),
    201,
  );
  category = ok<{ id: string }>(
    await post('/category', { name: `Igre ${run}`, slug: `igre-${run}` }),
    201,
  );
  ok(
    await post('/product', {
      product_type: type.id,
      name: `Trampolin${run} Skok`,
      status: 'active',
      primary_category: category.id,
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
        },
      ],
    }),
    201,
  );
  await searchIndexBuilder().tick({ ensure: true });
  await settle();
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('F22.10 query log helpers', () => {
  it('masks emails and long numbers (E-10) and spots personal data (BR-F22-028)', () => {
    expect(maskQuery('jan.kowalski@example.com narudžba')).toBe('***@example.com narudžba');
    expect(maskQuery('kartica 4111111111111111')).toBe('kartica #…#');
    expect(hasPersonalData('ana@example.com')).toBe(true);
    expect(hasPersonalData('+387 61 123 456')).toBe(true);
    expect(hasPersonalData('123456789012')).toBe(true);
    expect(hasPersonalData('patike 42')).toBe(false);
  });

  it('truncates addresses, names the browser and flags bots (BR-F22-027)', () => {
    expect(truncateIp('192.168.10.77')).toBe('192.168.10.0/24');
    expect(truncateIp('::ffff:10.1.2.3')).toBe('10.1.2.0/24');
    expect(truncateIp('2001:db8:85a3:8d3:1319:8a2e:370:7348')).toBe('2001:db8:85a3::/48');
    expect(truncateIp('2001:db8::1')).toBe('2001:db8:0::/48');
    expect(truncateIp('nope')).toBeNull();
    const iphone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    expect(userAgentFamily(iphone)).toBe('Safari Mobile');
    expect(
      userAgentFamily(
        'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      ),
    ).toBe('Chrome');
    expect(isBotAgent('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
    expect(isBotAgent(iphone)).toBe(false);
    expect(localDateIn(new Date('2026-12-24T23:30:00Z'), 'Europe/Sarajevo')).toBe('2026-12-25');
  });
});

describe('F22.10 search query log', () => {
  it('logs a search with its query_id, the visitor as person and session', async () => {
    const answer = await search({ q: word, visitor_id: 'vis-a' });
    expect(answer.total).toBe(1);
    const row = await logRow(answer.query_id);
    expect(row).toMatchObject({
      source: 'search',
      query_raw: word,
      query_normalized: word,
      visitor_id: 'vis-a',
      session_id: 'vis-a',
      result_count: 1,
      is_zero_result: false,
      fallback_used: 'none',
      context_type: 'none',
    });
    const zone = await app.inEnvironment(() => storeTimezone(app.env.id));
    expect(row?.local_date).toBe(localDateIn(new Date(), zone));
  });

  it('has no person or session without a visitor id, and masks an email', async () => {
    const answer = await search({ q: 'ana@example.com' });
    const row = await logRow(answer.query_id);
    expect(row).toMatchObject({
      query_raw: '***@example.com',
      visitor_id: null,
      session_id: null,
      is_zero_result: true,
    });
  });

  it('logs browse with its category context', async () => {
    const answer = ok<{ query_id: string }>(
      await store(`/search/browse?${query({ channel: channel.id, category: category.id })}`),
    );
    const row = await logRow(answer.query_id);
    expect(row).toMatchObject({
      source: 'browse',
      query_raw: null,
      context_type: 'category',
      context_id: decodePublicId('cat', category.id),
    });
  });

  it('logs no browse when the settings turn it off', async () => {
    await settings({
      query_log: { log_browse: false, browse_sample_rate: 1, retention_days: 395 },
    });
    const answer = ok<{ query_id: string }>(
      await store(`/search/browse?${query({ channel: channel.id })}`),
    );
    expect(await logRow(answer.query_id)).toBeUndefined();
    await settings({ query_log: { log_browse: true, browse_sample_rate: 1, retention_days: 395 } });
  });
});

describe('F22.10 rollup and popular queries', () => {
  const popular = `${word} skok`;

  it('rolls the log up by day, query and source, sessions counted once (§5.2.8)', async () => {
    for (const visitor of ['vis-b', 'vis-c', 'vis-d']) {
      await search({ q: popular, visitor_id: visitor });
    }
    await search({ q: popular, visitor_id: 'vis-b' });
    // A later page is not another search.
    await search({ q: popular, visitor_id: 'vis-b', page: 2 });
    await searchQueryLog.flush();
    await rollupSearchQueries({ timezone: storeTimezone });
    const rows = await app.inEnvironment(() =>
      db.execute<{ searches: number; unique_sessions: number; zero_result_searches: number }>(sql`
        select searches, unique_sessions, zero_result_searches from analytics_daily_search
        where query_normalized = ${popular} and source = 'search'`),
    );
    expect(rows.rows).toEqual([{ searches: 4, unique_sessions: 3, zero_result_searches: 0 }]);
  });

  it('summarizes searches, top and zero-result queries for the analytics page (§12.7)', async () => {
    const missing = `${word}qqzz`;
    await search({ q: missing, visitor_id: 'vis-z' });
    await search({ q: missing, visitor_id: 'vis-y' });
    await searchQueryLog.flush();
    await rollupSearchQueries({ timezone: storeTimezone });
    type Stat = {
      query: string;
      searches: number;
      zero_result_searches: number;
      suggested_actions: string[];
    };
    const summary = (body: Json) =>
      post('/search-analytics/summary', body) as Promise<{
        status: number;
        body: {
          from: string;
          to: string;
          totals: {
            searches: number;
            zero_result_searches: number;
            zero_result_rate: number | null;
            ctr: number | null;
          };
          previous: { searches: number };
          top_queries: Stat[];
          zero_result_queries: Stat[];
          low_ctr_queries: Stat[];
        };
      }>;
    const result = await summary({ channel: channel.id, limit: 50 });
    expect(result.status).toBe(200);
    const { body } = result;
    expect(body.totals.searches).toBeGreaterThanOrEqual(6);
    expect(body.totals.zero_result_searches).toBeGreaterThanOrEqual(2);
    expect(body.totals.ctr).toBeNull();
    expect(body.previous.searches).toBe(0);
    expect(body.top_queries.find((entry) => entry.query === popular)).toMatchObject({
      searches: 4,
      zero_result_searches: 0,
    });
    expect(body.zero_result_queries.find((entry) => entry.query === missing)).toMatchObject({
      searches: 2,
      zero_result_searches: 2,
      suggested_actions: ['add_synonym', 'add_redirect'],
    });
    expect(body.zero_result_queries.some((entry) => entry.query === popular)).toBe(false);
    expect(body.low_ctr_queries).toEqual([]);
    // A range of a past month has nothing; a range over 92 days or backwards is refused.
    expect((await summary({ from: '2020-01-01', to: '2020-01-31' })).body.totals.searches).toBe(0);
    expect((await summary({ from: '2020-01-01', to: '2020-12-31' })).status).toBe(422);
    expect((await summary({ from: '2020-02-01', to: '2020-01-01' })).status).toBe(422);
    const reader = await app.seedKey(['search_settings:read']);
    expect((await app.call(reader, 'POST', '/search-analytics/summary', {})).status).toBe(403);
  });

  it('suggests a popular query on a word start, never one with personal data (AC-F22-17)', async () => {
    clearPopularQueries();
    const found = await suggest(word.slice(0, 6));
    const texts = found.queries.map((entry) => entry.text);
    expect(texts).toContain(popular);
    // One session only, and personal data.
    expect(texts).not.toContain(word);
    expect(texts.some((text) => text.includes('@'))).toBe(false);
    const entry = found.queries.find((item) => item.text === popular);
    expect(entry).toMatchObject({ count_30d: 4 });
    expect(entry?.highlight).toBe(`<em>${word.slice(0, 6)}</em>${popular.slice(6)}`);
    // A later word of the query matches too.
    clearPopularQueries();
    expect((await suggest('sko')).queries.map((item) => item.text)).toContain(popular);
    // Not inside a word.
    clearPopularQueries();
    expect((await suggest(word.slice(2, 8))).queries).toEqual([]);
  });

  it('leaves out blocklisted queries and those below the frequency', async () => {
    await settings({
      suggestions: {
        min_chars: 2,
        sections: ['queries', 'categories', 'brands', 'products'],
        limits: { queries: 5, categories: 3, brands: 3, products: 5 },
        min_query_frequency_30d: 3,
        blocklist: [popular.toUpperCase()],
      },
    });
    clearPopularQueries();
    expect((await suggest(word.slice(0, 6))).queries).toEqual([]);
    await settings({
      suggestions: {
        min_chars: 2,
        sections: ['queries', 'categories', 'brands', 'products'],
        limits: { queries: 5, categories: 3, brands: 3, products: 5 },
        min_query_frequency_30d: 5,
        blocklist: [],
      },
    });
    clearPopularQueries();
    expect((await suggest(word.slice(0, 6))).queries).toEqual([]);
  });

  it('takes a popular query as did-you-mean where no index word is close (§8.7)', async () => {
    await settings({
      suggestions: {
        min_chars: 2,
        sections: ['queries', 'categories', 'brands', 'products'],
        limits: { queries: 5, categories: 3, brands: 3, products: 5 },
        min_query_frequency_30d: 3,
        blocklist: [],
      },
    });
    clearPopularQueries();
    type Answer = { query: { corrected: string | null; did_you_mean: string | null } };
    const suggestionFor = async (q: string) => {
      const { query: info } = ok<Answer>(
        await store(`/search/products?${query({ channel: channel.id, q })}`),
      );
      return info.corrected ?? info.did_you_mean;
    };
    // `kosk` starts with another letter than `skok`: only the whole query is close.
    expect(await suggestionFor(`${word} kosk`)).toBe(popular);
    // Every word is known: nothing to correct.
    expect(await suggestionFor(`${word} skok`)).toBeNull();
  });

  it('details one query: days, filters and corrections (§12.7)', async () => {
    await search({ q: popular, visitor_id: 'vis-f', filters: { price: { min: '10.00' } } });
    await searchQueryLog.flush();
    await rollupSearchQueries({ timezone: storeTimezone });
    const detail = ok<{
      totals: { searches: number };
      days: { date: string; searches: number }[];
      filters: { key: string; searches: number }[];
      rules: unknown[];
      corrected_to: unknown[];
    }>(await post('/search-analytics/query', { query: popular.toUpperCase(), days: 7 }));
    expect(detail.totals.searches).toBe(6);
    expect(detail.days).toHaveLength(7);
    expect(detail.days.at(-1)).toMatchObject({ searches: 6 });
    expect(detail.filters).toEqual([{ key: 'price', searches: 1 }]);
    expect(detail.rules).toEqual([]);
  });

  it('summarizes browse: categories, filters used, combinations without products', async () => {
    const browse = async (params: Json) => {
      ok(await store(`/search/browse?${query({ channel: channel.id, ...params })}`));
    };
    await browse({ category: category.id, filters: { price: { max: '1.00' } } });
    await browse({ category: category.id, filters: { price: { max: '1.00' } } });
    await browse({ filters: { category_ids: [category.id] } });
    await searchQueryLog.flush();
    type Row = {
      type: string;
      id: string | null;
      name: string | null;
      views: number;
      filtered_views: number;
      zero_result_views: number;
      top_filters: { key: string; searches: number }[];
    };
    const body = ok<{
      sample_rate: number;
      contexts: Row[];
      zero_result_filters: { type: string; name: string | null; filters: Json[]; views: number }[];
    }>(await post('/search-analytics/browse', { channel: channel.id }));
    expect(body.sample_rate).toBe(1);
    expect(body.contexts.find((row) => row.id === category.id)).toEqual({
      type: 'category',
      id: category.id,
      name: `Igre ${run}`,
      views: 3,
      filtered_views: 2,
      zero_result_views: 2,
      top_filters: [{ key: 'price', searches: 2 }],
    });
    expect(body.contexts.find((row) => row.type === 'all')).toMatchObject({
      id: null,
      name: null,
      top_filters: [{ key: 'category_ids', searches: 1 }],
    });
    expect(body.zero_result_filters).toEqual([
      expect.objectContaining({
        type: 'category',
        name: `Igre ${run}`,
        filters: [{ key: 'price', values: ['–1.00'] }],
        views: 2,
      }),
    ]);
    const reader = await app.seedKey(['search_settings:read']);
    for (const path of ['browse', 'query']) {
      const refused = await app.call(reader, 'POST', `/search-analytics/${path}`, { query: 'x' });
      expect(refused.status).toBe(403);
    }
  });

  it("keeps the day's sessions when an erased customer's rows lose theirs (AC-F22-44)", async () => {
    const sessions = async () => {
      await rollupSearchQueries({ timezone: storeTimezone });
      const rows = await app.inEnvironment(() =>
        db.execute<{ searches: number; unique_sessions: number }>(sql`
          select searches, unique_sessions from analytics_daily_search
          where query_normalized = ${popular} and source = 'search'`),
      );
      return rows.rows[0];
    };
    const before = await sessions();
    await app.inEnvironment(() =>
      db.execute(sql`
        update search_query_log set visitor_id = null, session_id = null
        where visitor_id = 'vis-c'`),
    );
    expect(await sessions()).toEqual(before);
  });

  it('deletes rows past the retention (query_log.retention_days)', async () => {
    const old = newId();
    const created = new Date(Date.now() - 40 * 24 * 3_600_000);
    await app.inEnvironment(() =>
      db.insert(schema.searchQueryLog).values({
        id: old,
        created_at: created,
        local_date: created.toISOString().slice(0, 10),
        channel_id: channel.uuid,
        locale: 'sl',
        source: 'search',
        query_raw: 'staro',
        query_normalized: 'staro',
        sort: 'relevance',
        per_page: 24,
        result_count: 0,
        is_zero_result: true,
        engine: 'built_in',
        latency_ms: 1,
      }),
    );
    await purgeSearchQueryLog();
    const kept = await app.inEnvironment(() =>
      db.execute(sql`select 1 from search_query_log where id = ${old}`),
    );
    expect(kept.rows).toHaveLength(1);
    await settings({ query_log: { log_browse: true, browse_sample_rate: 1, retention_days: 30 } });
    await purgeSearchQueryLog();
    const gone = await app.inEnvironment(() =>
      db.execute(sql`select 1 from search_query_log where id = ${old}`),
    );
    expect(gone.rows).toHaveLength(0);
  });
});
