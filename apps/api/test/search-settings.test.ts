import { registry } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateTools } from '../src/mcp/tools.js';
import { normalizeQuery } from '../src/search/support.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F22.1 search configuration (§5.1.0–5.1.4, §7.2, §9.2.1–9.2.2): settings with channel overrides
 * and BR-F22-006/007 limits, synonyms, query redirects (BR-F22-020) and merchandising rules with
 * S-11 validation and their state machine; every operation is an MCP tool.
 */

type Result = { status: number; body: Json };
type Settings = {
  channel_id: string | null;
  settings: {
    searchable_fields: { field: string; weight: number; mode: string }[];
    facets: { key: string }[];
    ranking: { popularity_weight: number };
    pagination: { default_per_page: number };
  };
  overrides: Record<string, boolean>;
  reindex_required: boolean;
  settings_hash: string;
  version: number;
};
type Synonym = {
  id: string;
  terms: string[] | null;
  input_terms: string[] | null;
  synonyms: string[] | null;
  version: number;
};
type Redirect = { id: string; queries: string[]; target_id: string | null; is_enabled: boolean };
type Rule = {
  id: string;
  name: string;
  status: string;
  live_state: string;
  priority: number;
  queries: string[];
  warnings: { code: string; field: string }[];
  actions: { pins?: { product_id: string; position: number }[] };
};

let app: CatalogApp;
let admin: string;
let reader: string;
let channel: { uuid: string; id: string };
let published: { id: string };
let hidden: { id: string };
let category: { id: string };

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json = {}) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const del = (url: string) => app.call(admin, 'DELETE', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) => errorOf(result)?.code;
const field = (result: Result) => errorOf(result)?.field;

const eventsOf = (type: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${type}`),
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'f22-search-settings' });
  channel = await app.seedChannel('BA', 'BAM');
  admin = await app.seedKey([
    'search_settings:read',
    'search_settings:write',
    'channels:read',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
  ]);
  reader = await app.seedKey(['search_settings:read']);
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Gym'), has_variants: false }),
    201,
  );
  category = ok<{ id: string }>(await post('/category', { name: uniqueName('Klupe') }), 201);
  const product = async (name: string, publish: boolean) =>
    ok<{ id: string }>(
      await post('/product', {
        product_type: type.id,
        name: uniqueName(name),
        status: 'active',
        primary_category: category.id,
        channel_listings: [
          {
            channel: channel.id,
            is_published: publish,
            ...(publish ? { published_at: new Date(Date.now() - 300_000).toISOString() } : {}),
          },
        ],
        variants: [
          {
            sku: `${name.toUpperCase()}-${String(Math.random()).slice(2, 8)}`,
            channel_listings: [{ channel: channel.id, price: '50.00' }],
          },
        ],
      }),
      201,
    );
  published = await product('Bench', true);
  hidden = await product('Rack', false);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('F22.1 normalize_query', () => {
  it('folds width, case, whitespace and edge punctuation', () => {
    expect(normalizeQuery('  Ｂučica   10KG!! ')).toBe('bučica 10kg');
    expect(normalizeQuery('"Klupa za benč"')).toBe('klupa za benč');
    expect(normalizeQuery('c++')).toBe('c');
  });
});

describe('F22.1 search settings', () => {
  it('serves the built-in defaults before anything is saved', async () => {
    const settings = ok<Settings>(await app.call(reader, 'GET', '/search-settings'));
    expect(settings.version).toBe(0);
    expect(settings.reindex_required).toBe(false);
    expect(settings.settings.pagination.default_per_page).toBe(24);
    expect(settings.settings.facets.map((facet) => facet.key)).toContain('price');
    expect(Object.values(settings.overrides).every((value) => !value)).toBe(true);
  });

  it('applies weight changes at query time and asks for a reindex on a new field (BR-F22-006)', async () => {
    const weights = ok<Settings>(
      await patch('/search-settings', {
        searchable_fields: [
          { field: 'name', weight: 9, mode: 'full_text' },
          { field: 'sku', weight: 10, mode: 'exact' },
        ],
      }),
    );
    expect(weights.version).toBe(1);
    expect(weights.overrides['searchable_fields']).toBe(true);
    const fields = ok<Settings>(
      await patch('/search-settings', {
        expected_version: 1,
        searchable_fields: [
          { field: 'name', weight: 9, mode: 'full_text' },
          { field: 'sku', weight: 10, mode: 'exact' },
          { field: 'description', weight: 1, mode: 'full_text' },
        ],
      }),
    );
    expect(fields.version).toBe(2);
    expect(fields.reindex_required).toBe(true);
    expect(fields.settings_hash).not.toBe(weights.settings_hash);
    const [event] = await eventsOf('search_settings.updated');
    expect(event).toBeDefined();

    expect(code(await patch('/search-settings', { expected_version: 1, ranking: null }))).toBe(
      'CONFLICT',
    );
  });

  it('enforces the limits and section rules (BR-F22-007, S-1..S-10)', async () => {
    const many = Array.from({ length: 41 }, () => ({
      field: 'name',
      weight: 1,
      mode: 'full_text',
    }));
    const tooMany = await patch('/search-settings', { searchable_fields: many });
    expect(code(tooMany)).toBe('SEARCH_SETTINGS_LIMIT');
    expect(tooMany.status).toBe(422);
    const facets = Array.from({ length: 31 }, (_, index) => ({
      key: `f${String(index)}`,
      type: 'boolean',
      source: 'on_sale',
    }));
    expect(code(await patch('/search-settings', { facets }))).toBe('SEARCH_SETTINGS_LIMIT');
    const duplicate = await patch('/search-settings', {
      facets: [
        { key: 'sale', type: 'boolean', source: 'on_sale' },
        { key: 'sale', type: 'boolean', source: 'on_sale' },
      ],
    });
    expect(field(duplicate)).toBe('facets[1].key');
    const sort = await patch('/search-settings', {
      sort_options: { search_default: 'rating', browse_default: 'featured', enabled: ['featured'] },
    });
    expect(field(sort)).toBe('sort_options.search_default');
    const attribute = await patch('/search-settings', {
      searchable_fields: [{ field: 'attribute', weight: 2, mode: 'full_text' }],
    });
    expect(field(attribute)).toBe('searchable_fields[0].attribute_id');
    const ranking = await patch('/search-settings', {
      ranking: {
        popularity_weight: 2,
        out_of_stock: 'demote',
        out_of_stock_factor: 0.5,
        personalization_weight: 0.2,
        new_arrival_days: 30,
        new_arrival_boost: 0,
        exact_identifier_boost: true,
      },
    });
    expect(code(ranking)).toBe('OUT_OF_RANGE');
    expect(field(ranking)).toBe('ranking.popularity_weight');
  });

  it('overrides sections per channel and resets them', async () => {
    const override = ok<Settings>(
      await patch('/search-settings', {
        channel: channel.id,
        pagination: { default_per_page: 12, max_per_page: 48, max_result_window: 1000 },
      }),
    );
    expect(override.channel_id).toBe(channel.id);
    expect(override.overrides['pagination']).toBe(true);
    expect(override.overrides['searchable_fields']).toBe(false);
    expect(override.settings.pagination.default_per_page).toBe(12);
    // The default row's own fields show through.
    expect(override.settings.searchable_fields).toHaveLength(3);
    const base = ok<Settings>(await get('/search-settings'));
    expect(base.settings.pagination.default_per_page).toBe(24);
    expect(
      field(
        await patch('/search-settings', {
          channel: channel.id,
          query_log: { log_browse: false, browse_sample_rate: 0, retention_days: 60 },
        }),
      ),
    ).toBe('query_log');
    const reset = ok<Settings>(
      await post('/search-settings/reset-channel-override', {
        channel: channel.id,
        sections: ['pagination'],
      }),
    );
    expect(reset.overrides['pagination']).toBe(false);
    expect(reset.settings.pagination.default_per_page).toBe(24);
    expect(code(await get('/search-settings?channel=nope'))).toBe('NOT_FOUND');
  });

  it('needs search_settings:write to change anything', async () => {
    const denied = await app.call(reader, 'PATCH', '/search-settings', { ranking: null });
    expect(denied.status).toBe(403);
  });
});

describe('F22.1 synonyms', () => {
  it('normalizes terms, rejects identical sets and finds sets by term', async () => {
    const created = ok<Synonym>(
      await post('/search-synonym', {
        type: 'equivalent',
        locale: 'bs',
        terms: [' Bučica ', 'TEG', 'teg'],
      }),
      201,
    );
    expect(created.terms).toEqual(['bučica', 'teg']);
    const same = await post('/search-synonym', {
      type: 'equivalent',
      locale: 'bs',
      terms: ['teg', 'bučica'],
    });
    expect(code(same)).toBe('UNIQUE');
    // Another locale is another set.
    ok(
      await post('/search-synonym', { type: 'equivalent', locale: 'hr', terms: ['teg', 'bučica'] }),
      201,
    );
    const oneWay = ok<Synonym>(
      await post('/search-synonym', {
        type: 'one_way',
        locale: 'bs',
        input_terms: ['patike'],
        synonyms: ['tenisice', 'Patike'],
      }),
      201,
    );
    expect(oneWay.synonyms).toEqual(['tenisice']);
    expect(code(await post('/search-synonym', { type: 'equivalent', terms: ['jedan'] }))).toBe(
      'TOO_SHORT',
    );
    const folded = await post('/search-synonym', { type: 'equivalent', terms: ['Teg', 'teg!'] });
    expect(code(folded)).toBe('INVALID');
    expect(field(folded)).toBe('terms');
    expect(
      field(await post('/search-synonym', { type: 'one_way', terms: ['a', 'b'], synonyms: ['c'] })),
    ).toBe('terms');
    const found = ok<{ items: Synonym[] }>(await get('/search-synonym?search=tenis'));
    expect(found.items.map((item) => item.id)).toEqual([oneWay.id]);

    const updated = ok<Synonym>(
      await patch(`/search-synonym/${oneWay.id}`, { expected_version: 1, synonyms: ['sneakers'] }),
    );
    expect(updated.synonyms).toEqual(['sneakers']);
    expect(updated.version).toBe(2);
    ok(await del(`/search-synonym/${created.id}`));
    expect(code(await get(`/search-synonym/${created.id}`))).toBe('NOT_FOUND');
    expect(await eventsOf('search.synonym.deleted')).toHaveLength(1);
  });

  it('imports rows, reporting the bad ones, with one event', async () => {
    const result = ok<{ created: number; errors: { row: number; code: string }[] }>(
      await post('/search-synonym/bulk-import', {
        mode: 'append',
        rows: [
          { type: 'equivalent', locale: 'sr', terms: ['šipka', 'štanga'] },
          { type: 'equivalent', locale: 'sr', terms: ['samo'] },
          { type: 'one_way', locale: 'sr', input_terms: ['rukavice'], synonyms: ['rukavica'] },
          { type: 'equivalent', locale: 'sr', terms: ['štanga', 'šipka'] },
        ],
      }),
    );
    expect(result.created).toBe(2);
    expect(result.errors.map((error) => [error.row, error.code])).toEqual([
      [1, 'INVALID'],
      [3, 'UNIQUE'],
    ]);
    expect(await eventsOf('search.synonym.bulk_imported')).toHaveLength(1);
    const replaced = ok<{ created: number }>(
      await post('/search-synonym/bulk-import', {
        mode: 'replace_locale',
        rows: [{ type: 'equivalent', locale: 'sr', terms: ['šipka', 'štanga'] }],
      }),
    );
    expect(replaced.created).toBe(1);
    const sr = ok<{ items: Synonym[] }>(
      await get(
        `/search-synonym?filter=${encodeURIComponent(JSON.stringify({ locale: { eq: 'sr' } }))}`,
      ),
    );
    expect(sr.items).toHaveLength(1);
  });
});

describe('F22.1 search redirects', () => {
  it('sends queries to an entity or URL, one enabled redirect per query and scope (BR-F22-020)', async () => {
    const toCategory = ok<Redirect>(
      await post('/search-redirect', {
        name: 'Klupe',
        queries: ['Klupa', 'klupe '],
        target_type: 'category',
        target_id: category.id,
      }),
      201,
    );
    expect(toCategory.queries).toEqual(['klupa', 'klupe']);
    expect(toCategory.target_id).toBe(category.id);
    const clash = await post('/search-redirect', {
      name: 'Opet klupe',
      queries: ['KLUPA'],
      target_type: 'url',
      target_url: '/stranice/klupe',
    });
    expect(code(clash)).toBe('UNIQUE');
    expect(field(clash)).toBe('queries');
    // A disabled one does not clash, nor one in another locale scope once the first is scoped.
    ok(
      await post('/search-redirect', {
        name: 'Isključena',
        queries: ['klupa'],
        target_type: 'url',
        target_url: 'https://example.com/klupe',
        is_enabled: false,
      }),
      201,
    );
    ok(
      await patch(`/search-redirect/${toCategory.id}`, {
        locales: ['bs'],
        channel_ids: [channel.id],
      }),
    );
    ok(
      await post('/search-redirect', {
        name: 'Hrvatski',
        queries: ['klupa'],
        locales: ['hr'],
        target_type: 'url',
        target_url: '/hr/klupe',
      }),
      201,
    );
    expect(
      code(
        await post('/search-redirect', {
          name: 'Nema',
          queries: ['x'],
          target_type: 'product',
          target_id: 'prd_2KqX7mQ2nWc9RtYb1KzLpE',
        }),
      ),
    ).toBe('NOT_FOUND');
    expect(
      field(
        await post('/search-redirect', {
          name: 'Loš',
          queries: ['y'],
          target_type: 'url',
          target_url: 'javascript:alert(1)',
        }),
      ),
    ).toBe('target_url');
    expect(
      field(
        await post('/search-redirect', {
          name: 'Bez cilja',
          queries: ['z'],
          target_type: 'product',
        }),
      ),
    ).toBe('target_id');
    const listed = ok<{ items: Redirect[] }>(await get('/search-redirect?search=klupe'));
    expect(listed.items.map((item) => item.id)).toContain(toCategory.id);
    ok(await del(`/search-redirect/${toCategory.id}`));
    expect(await eventsOf('search.redirect.created')).not.toHaveLength(0);
    expect(await eventsOf('search.redirect.deleted')).toHaveLength(1);
  });
});

describe('F22.1 merchandising rules', () => {
  const pinRule = (name: string, productId: string, extra: Json = {}) =>
    post('/search-merchandising-rule', {
      name,
      trigger_type: 'query',
      query_match: 'exact',
      queries: ['Klupa'],
      actions: { pins: [{ product_id: productId, position: 1 }] },
      ...extra,
    });

  it('creates drafts, warns about unpublished pins and refuses to activate them', async () => {
    const rule = ok<Rule>(await pinRule(uniqueName('Skrivena'), hidden.id), 201);
    expect(rule.status).toBe('draft');
    expect(rule.live_state).toBe('off');
    expect(rule.queries).toEqual(['klupa']);
    expect(rule.warnings).toEqual([
      expect.objectContaining({
        code: 'MERCH_RULE_INVALID_TARGET',
        field: 'actions.pins[0].product_id',
      }),
    ]);
    const activate = await post(`/search-merchandising-rule/${rule.id}/activate`);
    expect(code(activate)).toBe('MERCH_RULE_INVALID_TARGET');
    expect(activate.status).toBe(422);
  });

  it('validates S-11 actions and triggers', async () => {
    const empty = await post('/search-merchandising-rule', {
      name: uniqueName('Prazno'),
      trigger_type: 'all_searches',
      actions: {},
    });
    expect(field(empty)).toBe('actions');
    const positions = await post('/search-merchandising-rule', {
      name: uniqueName('Pozicije'),
      trigger_type: 'all_searches',
      actions: {
        pins: [
          { product_id: published.id, position: 1 },
          { product_id: hidden.id, position: 1 },
        ],
      },
    });
    expect(field(positions)).toBe('actions.pins[1].position');
    const missing = await post('/search-merchandising-rule', {
      name: uniqueName('Nepostojeći'),
      trigger_type: 'all_searches',
      actions: { boosts: [{ selector: { brand_ids: ['brd_2KqX7mQ2nWc9RtYb1KzLpE'] }, factor: 2 }] },
    });
    expect(code(missing)).toBe('MERCH_RULE_INVALID_TARGET');
    expect(field(missing)).toBe('actions.boosts[0].selector.brand_ids[0]');
    const noSelector = await post('/search-merchandising-rule', {
      name: uniqueName('Bez selektora'),
      trigger_type: 'all_searches',
      actions: { hides: [{ selector: {} }] },
    });
    expect(field(noSelector)).toBe('actions.hides[0].selector');
    expect(
      field(
        await post('/search-merchandising-rule', {
          name: uniqueName('Bez upita'),
          trigger_type: 'query',
          query_match: 'exact',
          actions: { sort: 'newest' },
        }),
      ),
    ).toBe('queries');
    const onCategory = ok<Rule>(
      await post('/search-merchandising-rule', {
        name: uniqueName('Kategorija'),
        trigger_type: 'category',
        category_id: category.id,
        actions: { boosts: [{ selector: { on_sale: true }, factor: 1.5 }] },
      }),
      201,
    );
    expect(onCategory.status).toBe('draft');
  });

  it('runs the §7.2 state machine with unique names among live rules', async () => {
    const name = uniqueName('Klupe na vrh');
    const rule = ok<Rule>(await pinRule(name, published.id, { channel_ids: [channel.id] }), 201);
    expect(rule.warnings).toEqual([]);
    expect(code(await pinRule(name, published.id))).toBe('UNIQUE');
    const active = ok<Rule>(await post(`/search-merchandising-rule/${rule.id}/activate`));
    expect(active.status).toBe('active');
    expect(active.live_state).toBe('live');
    expect(code(await del(`/search-merchandising-rule/${rule.id}`))).toBe('STATE_TRANSITION');
    expect(code(await post(`/search-merchandising-rule/${rule.id}/restore`))).toBe(
      'STATE_TRANSITION',
    );
    // An active rule may not be edited into an unpublished pin.
    expect(
      code(
        await patch(`/search-merchandising-rule/${rule.id}`, {
          actions: { pins: [{ product_id: hidden.id, position: 2 }] },
        }),
      ),
    ).toBe('MERCH_RULE_INVALID_TARGET');
    const live = ok<{ items: Rule[] }>(await get('/search-merchandising-rule?live_now=true'));
    expect(live.items.map((item) => item.id)).toEqual([rule.id]);
    ok(await post(`/search-merchandising-rule/${rule.id}/pause`));
    const archived = ok<Rule>(await post(`/search-merchandising-rule/${rule.id}/archive`));
    expect(archived.status).toBe('archived');
    // Archiving frees the name.
    const again = ok<Rule>(await pinRule(name, published.id), 201);
    expect(code(await post(`/search-merchandising-rule/${rule.id}/restore`))).toBe('UNIQUE');
    ok(await del(`/search-merchandising-rule/${again.id}`));
    const restored = ok<Rule>(await post(`/search-merchandising-rule/${rule.id}/restore`));
    expect(restored.status).toBe('draft');
    const changes = await eventsOf('search.merchandising_rule.status_changed');
    expect(changes.map((event) => (event.data as { to: string }).to)).toEqual(
      expect.arrayContaining(['active', 'paused', 'archived', 'draft']),
    );
  });

  it('reorders, duplicates and schedules rules', async () => {
    const first = ok<Rule>(
      await pinRule(uniqueName('Prvo'), published.id, { priority: 50, queries: ['prvo'] }),
      201,
    );
    const second = ok<Rule>(
      await pinRule(uniqueName('Drugo'), published.id, { priority: 60, queries: ['drugo'] }),
      201,
    );
    const reordered = ok<{ items: Rule[] }>(
      await post('/search-merchandising-rule/reorder', {
        items: [
          { id: first.id, priority: 70 },
          { id: second.id, priority: 10 },
        ],
      }),
    );
    expect(reordered.items.map((item) => item.priority)).toEqual([70, 10]);
    const copy = ok<Rule>(
      await post(`/search-merchandising-rule/${second.id}/duplicate`, {
        name: uniqueName('Kopija'),
      }),
    );
    expect(copy.status).toBe('draft');
    expect(copy.queries).toEqual(['drugo']);
    expect(copy.actions.pins?.[0]?.product_id).toBe(published.id);

    const later = ok<Rule>(
      await pinRule(uniqueName('Kasnije'), published.id, {
        queries: ['kasnije'],
        starts_at: new Date(Date.now() + 86_400_000).toISOString(),
      }),
      201,
    );
    const scheduled = ok<Rule>(await post(`/search-merchandising-rule/${later.id}/activate`));
    expect(scheduled.live_state).toBe('scheduled');
    expect(
      field(
        await pinRule(uniqueName('Kraj prije'), published.id, {
          starts_at: '2027-02-01T00:00:00.000Z',
          ends_at: '2027-01-01T00:00:00.000Z',
        }),
      ),
    ).toBe('ends_at');
    const got = ok<Rule & { stats_30d: { matches: number } }>(
      await get(`/search-merchandising-rule/${first.id}`),
    );
    expect(got.stats_30d.matches).toBe(0);
  });
});

describe('F22.1 MCP exposure', () => {
  it('lists every configuration operation as a tool', () => {
    const names = new Set(generateTools(registry).map((tool) => tool.operation.name));
    for (const operation of [
      'search_settings.get',
      'search_settings.update',
      'search_settings.reset_channel_override',
      'search_synonym.list',
      'search_synonym.create',
      'search_synonym.bulk_import',
      'search_redirect.create',
      'search_redirect.delete',
      'search_merchandising_rule.create',
      'search_merchandising_rule.activate',
      'search_merchandising_rule.reorder',
      'search_merchandising_rule.delete',
    ]) {
      expect(names.has(operation), operation).toBe(true);
    }
  });
});
