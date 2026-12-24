import { encodePublicId, registry } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { generateTools } from '../src/mcp/tools.js';
import { searchIndexBuilder } from '../src/search/index-builder.js';
import { matchesFilter } from '../src/search/merchandising.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F22.7 merchandising and preview (§8.6, §9.2.1 `search.preview`): pins and hides with facet
 * counts (AC-F22-12), schedules and the preview at a later time (AC-F22-13), pins under the
 * shopper's filters (AC-F22-14), boosts and buries with the §8.4 explain, pin / bury / hide
 * interactions, rule order and `stop_processing`, segments, unsaved draft rules, category rules in
 * browse, `boost_tags` materialization and deterministic order.
 */

type Result = { status: number; body: Json };
type Explain = {
  text_score: number;
  text_norm: number;
  merch_mult: number;
  personal: number;
  avail_mult: number;
  popularity: number;
  final_score: number;
  applied_rules: {
    rule_id: string | null;
    name: string;
    draft: boolean;
    action: string;
    factor: number | null;
  }[];
  matched_fields: string[];
};
type Hit = {
  id: string;
  name: string;
  position: number;
  pinned: boolean;
  match_type: string;
  explain?: Explain | null;
};
type Facet = { key: string; values?: { value: string; count: number }[] };
type Search = {
  total: number;
  hits: Hit[];
  facets: Facet[];
  banners: { key: string }[];
  next_cursor: string | null;
};
type Preview = Search & {
  at: string;
  rules: { rule_id: string | null; name: string; draft: boolean; trigger_type: string }[];
  query: { normalized: string } | null;
  context: { type: string } | null;
};
type Rule = { id: string; last_matched_at: string | null };

let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
let category: { id: string };
let alpha: { id: string };
let beta: { id: string };
let gamma: { id: string };
let shirt: { id: string };
let coat: { id: string };
let northwind: { id: string };
let southwind: { id: string };
let winter: { id: string };
const run = String(Date.now()).slice(-6);
const QUERY = 'summer dress';

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorOf = (result: Result) =>
  (result.body as { errors?: { code: string; field?: string }[] }).errors?.[0];
const query = (params: Record<string, unknown>) =>
  Object.entries(params)
    .map(
      ([key, value]) =>
        `${key}=${encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value))}`,
    )
    .join('&');
const search = async (params: Record<string, unknown>) =>
  ok<Search>(await store(`/search/products?${query({ channel: channel.id, ...params })}`));
const browse = async (params: Record<string, unknown>) =>
  ok<Search>(await store(`/search/browse?${query({ channel: channel.id, ...params })}`));
const preview = async (body: Json) =>
  ok<Preview>(await post('/search/preview', { as_channel: channel.id, ...body }));
const ids = (result: Search) => result.hits.map((hit) => hit.id);

/** Creates and activates a rule; paused again by `done`. */
async function rule(body: Json) {
  const created = ok<Rule>(
    await post('/search-merchandising-rule', { name: uniqueName('Pravilo'), ...body }),
    201,
  );
  ok(await post(`/search-merchandising-rule/${created.id}/activate`));
  return {
    id: created.id,
    done: async () => {
      ok(await post(`/search-merchandising-rule/${created.id}/pause`));
    },
  };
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

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'f22-merchandising' });
  channel = await app.seedChannel('BA', 'BAM');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`),
  );
  admin = await app.seedKey([
    'channels:read',
    'categories:read',
    'categories:write',
    'brands:read',
    'brands:write',
    'tags:read',
    'tags:write',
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
    await post('/product-type', { name: uniqueName('Odjeća'), has_variants: false }),
    201,
  );
  category = ok<{ id: string }>(
    await post('/category', { name: `Haljine ${run}`, slug: `haljine-${run}` }),
    201,
  );
  const other = ok<{ id: string }>(
    await post('/category', { name: `Ostalo ${run}`, slug: `ostalo-${run}` }),
    201,
  );
  northwind = ok<{ id: string }>(await post('/brand', { name: uniqueName('Northwind') }), 201);
  southwind = ok<{ id: string }>(await post('/brand', { name: uniqueName('Southwind') }), 201);
  winter = ok<{ id: string }>(
    await post('/tag', { name: uniqueName('winter'), is_public: true }),
    201,
  );
  const make = async (name: string, brand: string, primary: string, minutesAgo: number) =>
    ok<{ id: string }>(
      await post('/product', {
        product_type: type.id,
        name,
        status: 'active',
        brand,
        primary_category: primary,
        channel_listings: [
          {
            channel: channel.id,
            is_published: true,
            published_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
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
  alpha = await make('Summer dress Alpha', northwind.id, category.id, 10);
  beta = await make('Summer dress Beta', northwind.id, category.id, 9);
  gamma = await make('Summer dress Gamma', southwind.id, category.id, 8);
  shirt = await make('Linen shirt', southwind.id, other.id, 7);
  coat = await make('Wool coat', northwind.id, other.id, 6);
  ok(await post('/tag/bulk-assign', { product_ids: [beta.id, coat.id], tag_ids: [winter.id] }));
  await searchIndexBuilder().tick({ ensure: true });
  await settle();
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('F22.7 pins and hides (§8.6)', () => {
  it('pins X first, hides tag winter and leaves it out of the facet counts (AC-F22-12)', async () => {
    const before = await search({ q: QUERY, facets: 'brand' });
    expect(ids(before)).toEqual(expect.arrayContaining([alpha.id, beta.id, gamma.id]));
    const created = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      actions: {
        pins: [{ product_id: shirt.id, position: 1 }],
        hides: [{ selector: { tag_ids: [winter.id] } }],
        banner: { key: 'summer-hero', position: 'top', data: {} },
      },
    });
    try {
      const result = await search({ q: QUERY, facets: 'brand' });
      expect(result.hits[0]).toMatchObject({ id: shirt.id, pinned: true, match_type: 'pinned' });
      expect(ids(result)).not.toContain(beta.id);
      expect(ids(result).sort()).toEqual([alpha.id, gamma.id, shirt.id].sort());
      expect(result.total).toBe(3);
      const brands = result.facets.find((facet) => facet.key === 'brand');
      expect(brands?.values?.find((value) => value.value === northwind.id)?.count).toBe(1);
      expect(result.banners.map((banner) => banner.key)).toEqual(['summer-hero']);
      const saved = ok<Rule>(await get(`/search-merchandising-rule/${created.id}`));
      expect(saved.last_matched_at).not.toBeNull();
    } finally {
      await created.done();
    }
  });

  it('does not show a pinned product outside the shopper brand filter (AC-F22-14)', async () => {
    const created = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      actions: { pins: [{ product_id: shirt.id, position: 1 }] },
    });
    try {
      const filtered = await search({ q: QUERY, filters: { brand: [northwind.id] } });
      expect(ids(filtered)).not.toContain(shirt.id);
      expect(ids(filtered).sort()).toEqual([alpha.id, beta.id].sort());
      const matching = await search({ q: QUERY, filters: { brand: [southwind.id] } });
      expect(matching.hits[0]?.id).toBe(shirt.id);
    } finally {
      await created.done();
    }
  });

  it('hides a pinned product the same rule hides, and keeps a buried pin at its position', async () => {
    const hidden = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      actions: {
        pins: [{ product_id: beta.id, position: 1 }],
        hides: [{ selector: { tag_ids: [winter.id] } }],
      },
    });
    try {
      expect(ids(await search({ q: QUERY }))).not.toContain(beta.id);
    } finally {
      await hidden.done();
    }
    const buried = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      actions: {
        pins: [{ product_id: gamma.id, position: 1 }],
        buries: [{ selector: { product_ids: [gamma.id] }, factor: 0.01 }],
      },
    });
    try {
      expect((await search({ q: QUERY })).hits[0]?.id).toBe(gamma.id);
    } finally {
      await buried.done();
    }
  });

  it('lets the earlier rule win a position and stops after stop_processing (BR-F22-016)', async () => {
    const first = await rule({
      priority: 10,
      trigger_type: 'query',
      query_match: 'phrase',
      queries: ['dress'],
      actions: { pins: [{ product_id: shirt.id, position: 1 }] },
    });
    const second = await rule({
      priority: 20,
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      actions: {
        pins: [
          { product_id: coat.id, position: 1 },
          { product_id: gamma.id, position: 2 },
        ],
      },
      stop_processing: true,
    });
    const third = await rule({
      priority: 30,
      trigger_type: 'all_searches',
      actions: { hides: [{ selector: { product_ids: [alpha.id] } }] },
    });
    try {
      const result = await search({ q: QUERY });
      expect(result.hits[0]?.id).toBe(shirt.id);
      expect(result.hits[1]?.id).toBe(gamma.id);
      expect(ids(result)).not.toContain(coat.id);
      // The third rule comes after a stop_processing rule: alpha stays.
      expect(ids(result)).toContain(alpha.id);
    } finally {
      await first.done();
      await second.done();
      await third.done();
    }
  });
});

describe('F22.7 schedules and preview (§7.2, §9.2.1)', () => {
  it('applies a rule starting tomorrow only in a preview at tomorrow (AC-F22-13)', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const created = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      starts_at: tomorrow.toISOString(),
      actions: {
        pins: [{ product_id: shirt.id, position: 1 }],
        hides: [{ selector: { tag_ids: [winter.id] } }],
      },
    });
    try {
      const today = await search({ q: QUERY });
      expect(ids(today)).not.toContain(shirt.id);
      expect(ids(today)).toContain(beta.id);
      const now = await preview({ q: QUERY });
      expect(now.rules).toEqual([]);
      expect(ids(now)).toContain(beta.id);
      const at = new Date(tomorrow.getTime() + 3_600_000).toISOString();
      const later = await preview({ q: QUERY, at });
      expect(later.at).toBe(at);
      expect(later.hits[0]).toMatchObject({ id: shirt.id, pinned: true });
      expect(ids(later)).not.toContain(beta.id);
      expect(later.rules).toEqual([
        expect.objectContaining({ rule_id: created.id, draft: false, trigger_type: 'query' }),
      ]);
      expect(later.hits[0]?.explain?.applied_rules).toEqual([
        expect.objectContaining({ rule_id: created.id, action: 'pin', factor: null }),
      ]);
    } finally {
      await created.done();
    }
  });

  it('stops applying a rule once it has ended', async () => {
    const created = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      starts_at: new Date(Date.now() - 1_800_000).toISOString(),
      ends_at: new Date(Date.now() - 60_000).toISOString(),
      actions: { pins: [{ product_id: shirt.id, position: 1 }] },
    });
    try {
      expect(ids(await search({ q: QUERY }))).not.toContain(shirt.id);
      const earlier = await preview({
        q: QUERY,
        // After the products were published (minutes ago), before the rule ended.
        at: new Date(Date.now() - 120_000).toISOString(),
      });
      expect(earlier.hits[0]?.id).toBe(shirt.id);
      const saved = ok<Rule>(await get(`/search-merchandising-rule/${created.id}`));
      // A preview records nothing.
      expect(saved.last_matched_at).toBeNull();
    } finally {
      await created.done();
    }
  });

  it('explains boosts and buries per hit (§8.4)', async () => {
    const created = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      actions: {
        boosts: [{ selector: { brand_ids: [southwind.id] }, factor: 5 }],
        buries: [{ selector: { product_ids: [alpha.id] }, factor: 0.1 }],
      },
    });
    try {
      const result = await search({ q: QUERY });
      expect(result.hits[0]?.id).toBe(gamma.id);
      expect(result.hits.at(-1)?.id).toBe(alpha.id);
      const shown = await preview({ q: QUERY });
      const boosted = shown.hits.find((hit) => hit.id === gamma.id)?.explain;
      expect(boosted).toMatchObject({ merch_mult: 5, avail_mult: 1, personal: 0 });
      expect(boosted?.applied_rules).toEqual([
        expect.objectContaining({ rule_id: created.id, action: 'boost', factor: 5 }),
      ]);
      expect(boosted?.matched_fields).toContain('name');
      expect(boosted?.text_norm).toBeGreaterThan(0);
      expect(boosted?.text_norm).toBeLessThanOrEqual(1);
      expect(boosted?.final_score).toBeCloseTo((boosted?.text_score ?? 0) * 5, 6);
      const buried = shown.hits.find((hit) => hit.id === alpha.id)?.explain;
      expect(buried?.merch_mult).toBeCloseTo(0.1, 6);
      expect(buried?.applied_rules[0]).toMatchObject({ action: 'bury', factor: 0.1 });
      // Non-relevance sorts ignore boosts (§8.4).
      const byName = await preview({ q: QUERY, sort: 'name_asc' });
      expect(byName.hits.map((hit) => hit.explain?.merch_mult)).toEqual([1, 1, 1]);
      const plain = await preview({ q: QUERY, explain: false });
      expect(plain.hits.every((hit) => hit.explain === null)).toBe(true);
    } finally {
      await created.done();
    }
  });

  it('clamps the merch multiplier to 10', async () => {
    const created = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      actions: {
        boosts: [
          { selector: { product_ids: [beta.id] }, factor: 10 },
          { selector: { brand_ids: [northwind.id] }, factor: 10 },
        ],
      },
    });
    try {
      const shown = await preview({ q: QUERY });
      const hit = shown.hits.find((entry) => entry.id === beta.id)?.explain;
      expect(hit?.merch_mult).toBe(10);
      expect(hit?.final_score).toBeCloseTo((hit?.text_score ?? 0) * 10, 6);
    } finally {
      await created.done();
    }
  });

  it('previews an unsaved draft rule, or one standing in for a saved rule', async () => {
    const draft = await preview({
      q: QUERY,
      draft_rule: {
        name: 'Nacrt',
        trigger_type: 'query',
        query_match: 'exact',
        queries: [QUERY],
        actions: { pins: [{ product_id: coat.id, position: 2 }] },
      },
    });
    expect(draft.hits[1]).toMatchObject({ id: coat.id, pinned: true });
    expect(draft.rules).toEqual([
      { rule_id: null, name: 'Nacrt', draft: true, trigger_type: 'query' },
    ]);
    // The storefront never sees it.
    expect(ids(await search({ q: QUERY }))).not.toContain(coat.id);

    const saved = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      actions: { pins: [{ product_id: shirt.id, position: 1 }] },
    });
    try {
      const replaced = await preview({
        q: QUERY,
        draft_rule: {
          id: saved.id,
          trigger_type: 'query',
          query_match: 'exact',
          queries: [QUERY],
          actions: { hides: [{ selector: { product_ids: [alpha.id] } }] },
        },
      });
      expect(ids(replaced)).not.toContain(shirt.id);
      expect(ids(replaced)).not.toContain(alpha.id);
      expect(replaced.rules).toEqual([expect.objectContaining({ rule_id: saved.id, draft: true })]);
    } finally {
      await saved.done();
    }

    const invalid = await post('/search/preview', {
      as_channel: channel.id,
      q: QUERY,
      draft_rule: { trigger_type: 'query', actions: { pins: [] } },
    });
    expect(invalid.status).toBe(422);
    expect(errorOf(invalid)?.field).toMatch(/^draft_rule\./);
  });

  it('previews a browse context and refuses q with a context', async () => {
    const shown = await preview({ category: category.id });
    expect(shown.query).toBeNull();
    expect(shown.context).toMatchObject({ type: 'category', id: category.id });
    expect(shown.hits.every((hit) => hit.explain?.text_norm === 1)).toBe(true);
    const both = await post('/search/preview', {
      as_channel: channel.id,
      q: QUERY,
      category: category.id,
    });
    expect(errorOf(both)).toMatchObject({ code: 'INVALID', field: 'q' });
  });
});

describe('F22.7 segments (§5.1.4)', () => {
  it('applies a segment rule only to people in the segment', async () => {
    const segment = encodePublicId('seg', newId());
    const created = await rule({
      trigger_type: 'query',
      query_match: 'exact',
      queries: [QUERY],
      segment_ids: [segment],
      actions: { pins: [{ product_id: shirt.id, position: 1 }] },
    });
    try {
      // Nobody is in an F19 segment until F19 answers membership (stub port).
      expect(ids(await search({ q: QUERY }))).not.toContain(shirt.id);
      const member = await preview({ q: QUERY, as_segment_ids: [segment] });
      expect(member.hits[0]?.id).toBe(shirt.id);
      const stranger = await preview({
        q: QUERY,
        as_segment_ids: [encodePublicId('seg', newId())],
      });
      expect(ids(stranger)).not.toContain(shirt.id);
      const customer = await preview({
        q: QUERY,
        as_customer_id: encodePublicId('cus', newId()),
      });
      expect(ids(customer)).not.toContain(shirt.id);
    } finally {
      await created.done();
    }
  });
});

describe('F22.7 browse rules and boost_tags (§8.6)', () => {
  it('applies a category rule in products.list with its sort', async () => {
    const created = await rule({
      trigger_type: 'category',
      category_id: category.id,
      actions: { pins: [{ product_id: shirt.id, position: 2 }], sort: 'name_desc' },
    });
    try {
      const result = await browse({ category: category.id });
      expect(result.hits[1]).toMatchObject({ id: shirt.id, pinned: true });
      expect(ids(result).filter((id) => id !== shirt.id)).toEqual([gamma.id, beta.id, alpha.id]);
      // Not in search, nor in another context.
      expect(ids(await search({ q: QUERY }))).not.toContain(shirt.id);
    } finally {
      await created.done();
    }
  });

  it('materializes category boosts and buries into boost_tags', async () => {
    const created = await rule({
      trigger_type: 'category',
      category_id: category.id,
      actions: {
        boosts: [{ selector: { brand_ids: [southwind.id] }, factor: 3 }],
        buries: [{ selector: { tag_ids: [winter.id] }, factor: 0.5 }],
      },
    });
    const tagsOf = async (productId: string) => {
      const found = await app.inEnvironment(() =>
        db.execute<{ tags: string[] | null }>(sql`
          select d.doc -> 'boost_tags' as tags from search_engine_document d
          join search_index i on i.physical_name = d.index_name and i.status = 'live'
          where d.doc_id = ${productId}`),
      );
      return found.rows[0]?.tags ?? null;
    };
    try {
      expect(await searchIndexBuilder().boostTags()).toBeGreaterThan(0);
      await settle();
      expect(await tagsOf(gamma.id)).toEqual([`${created.id}:boost:0`]);
      expect(await tagsOf(shirt.id)).toEqual([`${created.id}:boost:0`]);
      expect(await tagsOf(beta.id)).toEqual([`${created.id}:bury:0`]);
      expect(await tagsOf(alpha.id)).toEqual([]);
    } finally {
      await created.done();
    }
  });

  it('evaluates filter nodes on a document as the engine does', () => {
    const doc = {
      id: 'prd_1',
      brand: { id: 'brd_1' },
      categories: [{ path_ids: ['cat_1', 'cat_2'] }],
      discounted_price_min: 4990,
      published_at: '2026-12-01T00:00:00.000Z',
      variants: [
        { attributes: { size: { ids: ['atv_s'] } }, in_stock: false },
        { attributes: { size: { ids: ['atv_m'] } }, in_stock: true },
      ],
    };
    expect(matchesFilter({ terms: { path: 'categories.path_ids', values: ['cat_2'] } }, doc)).toBe(
      true,
    );
    expect(matchesFilter({ range: { path: 'discounted_price_min', gte: 5000 } }, doc)).toBe(false);
    expect(
      matchesFilter({ range: { path: 'published_at', gte: '2026-11-01T00:00:00.000Z' } }, doc),
    ).toBe(true);
    expect(
      matchesFilter(
        {
          nested: {
            path: 'variants',
            filter: {
              and: [
                { term: { path: 'attributes.size.ids', value: 'atv_s' } },
                { term: { path: 'in_stock', value: true } },
              ],
            },
          },
        },
        doc,
      ),
    ).toBe(false);
    expect(matchesFilter({ not: { exists: { path: 'brand.name' } } }, doc)).toBe(true);
  });
});

describe('F22.7 determinism', () => {
  it('answers the same order every time and pages without repeats', async () => {
    const first = await browse({});
    const second = await browse({});
    expect(ids(first)).toEqual(ids(second));
    const paged: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const result: Search = await browse({ per_page: 2, ...(cursor ? { after: cursor } : {}) });
      paged.push(...ids(result));
      cursor = result.next_cursor;
      if (!cursor) break;
    }
    expect(paged).toEqual(ids(first));
    expect(new Set(paged).size).toBe(paged.length);
  });
});

describe('F22.7 MCP exposure', () => {
  it('lists search.preview as a read-only tool', () => {
    const tool = generateTools(registry).find((entry) => entry.operation.name === 'search.preview');
    expect(tool?.operation.permissions).toEqual(['search_settings:read']);
  });
});
