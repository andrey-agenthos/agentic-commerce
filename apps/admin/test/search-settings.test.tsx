import { DEFAULT_SEARCH_SETTINGS, SEARCH_SETTINGS_SECTIONS } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { parseSynonymLines, toDraftRule, ruleValues } from '../src/features/search-settings';
import { renderDashboard } from './dashboard-fixture';
import { json, listItem, page } from './products-fixture';

const BASE = '/demo/webshop/production';
const WRITE = ['search_settings:read', 'search_settings:write', 'search_settings:reindex'];
const TIME = '2026-01-01T00:00:00.000Z';

type Sent = { method: string; path: string; query: string; body: unknown };

function settings(extra: Record<string, unknown> = {}) {
  const base = structuredClone(DEFAULT_SEARCH_SETTINGS);
  base.pagination.default_per_page = 30;
  base.query_log.retention_days = 200;
  return {
    channel_id: null,
    engine: 'built_in',
    integration_connection_id: null,
    settings: base,
    overrides: Object.fromEntries(SEARCH_SETTINGS_SECTIONS.map((section) => [section, false])),
    settings_hash: 'hash',
    reindex_required: false,
    version: 3,
    updated_at: TIME,
    ...extra,
  };
}

function synonym(id: string, terms: string[], extra: Record<string, unknown> = {}) {
  return {
    id,
    locale: null,
    type: 'equivalent',
    terms,
    input_terms: null,
    synonyms: null,
    is_enabled: true,
    source: 'manual',
    note: null,
    version: 1,
    created_at: TIME,
    updated_at: TIME,
    ...extra,
  };
}

function rule(extra: Record<string, unknown> = {}) {
  return {
    id: 'smr_1',
    name: 'Klupe na vrh',
    description: null,
    status: 'draft',
    live_state: 'off',
    priority: 100,
    trigger_type: 'query',
    query_match: 'exact',
    queries: ['klupa'],
    category_id: null,
    include_subcategories: true,
    collection_id: null,
    brand_id: null,
    channel_ids: [],
    locales: [],
    segment_ids: [],
    starts_at: null,
    ends_at: null,
    actions: { pins: [{ product_id: 'prd_1', position: 1 }], sort: null, banner: null },
    stop_processing: false,
    last_matched_at: null,
    match_count_30d: 0,
    warnings: [],
    version: 1,
    created_at: TIME,
    updated_at: TIME,
    ...extra,
  };
}

function hit(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: `prd_${String(n)}`,
    slug: `bench-${String(n)}`,
    name: n === 1 ? 'Bench Pro' : `Bench ${String(n)}`,
    brand: null,
    primary_category: null,
    thumbnail: null,
    price: {
      min: { amount: '100.00', currency: 'BAM' },
      max: { amount: '100.00', currency: 'BAM' },
    },
    discounted_price: { min: null, max: null },
    compare_at_min: null,
    on_sale: false,
    availability: 'in_stock',
    rating: { average: null, count: 0 },
    matched_variants: [],
    position: n,
    match_type: 'text',
    pinned: false,
    highlights: {},
    explain: {
      text_score: 1.25,
      text_norm: 1,
      merch_mult: 1,
      personal: 0,
      avail_mult: 1,
      popularity: 0.4,
      final_score: 1.5,
      applied_rules: [],
      matched_fields: ['name'],
    },
    ...extra,
  };
}

function preview(q: string) {
  return {
    query_id: 'q_1',
    index_version: 1,
    redirect: null,
    total: 2,
    page: 1,
    per_page: 24,
    pages: 1,
    next_cursor: null,
    hits: [
      hit(1, {
        pinned: true,
        match_type: 'pinned',
        explain: {
          ...hit(1).explain,
          final_score: 2.5,
          applied_rules: [
            { rule_id: 'smr_1', name: 'Klupe na vrh', draft: false, action: 'pin', factor: null },
          ],
        },
      }),
      hit(2),
    ],
    facets: [],
    active_filters: [],
    sort: { applied: 'relevance', options: ['relevance'] },
    banners: [],
    fallback: null,
    flags: {
      locale_fallback: false,
      variant_match_approximate: false,
      degraded: false,
      personalized: false,
    },
    took_ms: 3,
    query: { raw: q, normalized: q, corrected: null, did_you_mean: null, query_truncated: false },
    context: null,
    at: TIME,
    rules: [{ rule_id: 'smr_1', name: 'Klupe na vrh', draft: false, trigger_type: 'query' }],
  };
}

function alias() {
  const live = {
    id: 'sxi_1',
    kind: 'storefront_products',
    channel_id: 'chn_pl_prod',
    locale: 'en',
    alias: 'pl_en_products',
    physical_name: 'pl_en_products_v2',
    index_version: 2,
    engine: 'built_in',
    status: 'live',
    reason: 'manual',
    schema_hash: 's',
    settings_hash: 'h',
    expected_document_count: 120,
    document_count: 120,
    progress_pct: 100,
    watermark_at: null,
    build_started_at: TIME,
    build_completed_at: TIME,
    promoted_at: TIME,
    retired_at: null,
    rollback_until: null,
    error: null,
    triggered_by: null,
    created_at: TIME,
    updated_at: TIME,
    version: 1,
  };
  return {
    alias: 'pl_en_products',
    kind: 'storefront_products',
    channel_id: 'chn_pl_prod',
    locale: 'en',
    live,
    building: { ...live, id: 'sxi_2', index_version: 3, status: 'building', progress_pct: 40 },
    rollback: null,
    lag_seconds: 0,
    pending_tasks: 0,
    health: 'building',
  };
}

function redirect() {
  return {
    id: 'srd_1',
    name: 'Klupe',
    queries: ['klupa'],
    match_type: 'exact',
    channel_ids: [],
    locales: [],
    target_type: 'url',
    target_id: null,
    target_url: '/klupe',
    is_enabled: true,
    starts_at: null,
    ends_at: null,
    hit_count: 12,
    last_hit_at: null,
    version: 1,
    created_at: TIME,
    updated_at: TIME,
  };
}

type Extra = (
  route: string,
  method: string,
  input: Record<string, unknown>,
) => Response | undefined;

function render(path: string, permissions = WRITE, extra?: Extra) {
  const sent: Sent[] = [];
  let current = settings();
  let synonyms = [synonym('syn_1', ['bučica', 'teg'])];
  const saved = new Map<string, ReturnType<typeof rule>>();
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      const [route = '', query = ''] = url.slice('/env/api'.length).split('?');
      sent.push({ method, path: route, query, body });
      const input = (body ?? {}) as Record<string, unknown>;
      const answered = extra?.(route, method, input);
      if (answered !== undefined) return answered;
      if (route === '/search-settings' && method === 'GET') return json(200, current);
      if (route === '/search-settings' && method === 'PATCH') {
        const sections = Object.fromEntries(
          Object.entries(input).filter(([key]) => key !== 'expected_version' && key !== 'channel'),
        );
        current = {
          ...current,
          settings: { ...current.settings, ...(sections as typeof current.settings) },
          version: current.version + 1,
        };
        return json(200, { ...current, reindex_scheduled_at: null });
      }
      if (route === '/search-index') return json(200, page([alias()]));
      if (route === '/search-redirect' && method === 'GET') return json(200, page([redirect()]));
      if (route === '/category/tree') {
        return json(200, {
          items: [
            {
              id: 'cat_1',
              name: 'Fitness',
              slug: 'fitness',
              slug_path: 'fitness',
              depth: 0,
              is_visible: true,
              children_count: 0,
              children: [],
            },
          ],
          total: 1,
        });
      }
      if (route === '/search/preview')
        return json(200, preview(typeof input['q'] === 'string' ? input['q'] : ''));
      if (route === '/search-synonym' && method === 'GET') return json(200, page(synonyms));
      if (route === '/search-synonym' && method === 'POST') {
        const created = synonym('syn_2', [], input);
        synonyms = [...synonyms, created];
        return json(201, created);
      }
      if (route.startsWith('/search-synonym/') && method === 'PATCH') {
        const id = route.split('/')[2] ?? '';
        synonyms = synonyms.map((item) =>
          item.id === id ? { ...item, ...input, version: item.version + 1 } : item,
        );
        return json(
          200,
          synonyms.find((item) => item.id === id),
        );
      }
      if (route.startsWith('/search-synonym/') && method === 'DELETE') {
        const id = route.split('/')[2] ?? '';
        synonyms = synonyms.filter((item) => item.id !== id);
        return json(200, { deleted: true });
      }
      if (route === '/search-merchandising-rule' && method === 'POST') {
        const created = rule({ ...input, id: 'smr_9' });
        saved.set('smr_9', created);
        return json(201, created);
      }
      if (route.startsWith('/search-merchandising-rule/') && method === 'GET') {
        const found = saved.get(route.split('/')[2] ?? '') ?? rule();
        return json(200, { ...found, stats_30d: { matches: 0, ctr_on_pins: 0 } });
      }
      if (route === '/search-merchandising-rule' && method === 'GET')
        return json(200, page([rule()]));
      if (route === '/product') return json(200, page([listItem(1)]));
      return undefined;
    },
  });
  return { ...view, sent };
}

describe('search settings › general (§12.8, settings round-trip)', () => {
  it('loads every section and saves only the changed sections with the version read', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/search`);
    const pagination = await screen.findByRole('region', { name: 'Pagination' });
    const perPage = within(pagination).getByLabelText('Results per page');
    expect(perPage).toHaveValue('30');
    const queryLog = screen.getByRole('region', { name: 'Query log' });
    expect(within(queryLog).getByLabelText('Keep queries for (days, 30–760)')).toHaveValue('200');
    expect(screen.getByRole('region', { name: 'Search engine' })).toHaveTextContent('Built-in');

    await user.clear(perPage);
    await user.type(perPage, '36');
    await user.click(
      screen.getByRole('switch', { name: 'Suggest a corrected query ("Did you mean")' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    const patch = view.sent.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({
      expected_version: 3,
      pagination: { default_per_page: 36, max_per_page: 100, max_result_window: 1000 },
      zero_results: { ...DEFAULT_SEARCH_SETTINGS.zero_results, did_you_mean: false },
    });
    // The saved answer is shown again (version 4): the value round-trips.
    await waitFor(() => {
      expect(
        within(screen.getByRole('region', { name: 'Pagination' })).getByLabelText(
          'Results per page',
        ),
      ).toHaveValue('36');
    });
  });

  it('saves searchable fields and ranking from Fields & ranking', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/search?tab=fields`);
    const weight = await screen.findByLabelText('Weight (1–10), row 1');
    expect(weight).toHaveValue('10');
    await user.clear(weight);
    await user.type(weight, '8');
    await user.click(screen.getByRole('button', { name: 'Remove: Row 9' }));
    const popularity = screen.getByLabelText('Popularity weight (0–1)');
    await user.clear(popularity);
    await user.type(popularity, '0.25');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    const patch = view.sent.find((call) => call.method === 'PATCH')?.body as Record<
      string,
      unknown
    >;
    const fields = DEFAULT_SEARCH_SETTINGS.searchable_fields.slice(0, 8);
    expect(patch['searchable_fields']).toEqual([{ ...fields[0], weight: 8 }, ...fields.slice(1)]);
    expect(patch['ranking']).toEqual({
      ...DEFAULT_SEARCH_SETTINGS.ranking,
      popularity_weight: 0.25,
    });
    expect(patch['typo_tolerance']).toBeUndefined();
  });

  it('overrides a section for a channel and sends the channel', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/search?channel=chn_pl_prod`);
    const pagination = await screen.findByRole('region', { name: 'Pagination' });
    expect(within(pagination).getByLabelText('Results per page')).toBeDisabled();
    expect(screen.queryByRole('region', { name: 'Query log' })).toBeNull();
    await user.click(within(pagination).getByRole('switch', { name: 'Customize for Poland' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(view.sent.find((call) => call.method === 'PATCH')?.body).toEqual({
      channel: 'chn_pl_prod',
      expected_version: 3,
      pagination: { default_per_page: 30, max_per_page: 100, max_result_window: 1000 },
    });
  });

  it('is read-only without search_settings:write', async () => {
    render(`${BASE}/settings/search`, ['search_settings:read']);
    const pagination = await screen.findByRole('region', { name: 'Pagination' });
    expect(within(pagination).getByLabelText('Results per page')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('search settings › live preview (§12.9)', () => {
  it('previews a query and explains each hit', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/search?tab=fields`);
    const panel = await screen.findByRole('region', { name: 'Live preview' });
    expect(within(panel).getByText('Type a query to preview the results.')).toBeTruthy();
    await user.type(within(panel).getByLabelText('Search query'), 'klupa');

    const hits = await within(panel).findByRole(
      'list',
      { name: 'Live preview' },
      { timeout: 3000 },
    );
    expect(within(hits).getByText('Bench Pro')).toBeTruthy();
    expect(within(hits).getByText('Pinned at 1')).toBeTruthy();
    expect(within(panel).getByText('Rules applied: Klupe na vrh')).toBeTruthy();
    const call = view.sent.find((item) => item.path === '/search/preview');
    expect(call?.body).toMatchObject({ q: 'klupa', as_channel: 'chn_pl_prod', explain: true });

    await user.click(within(hits).getByRole('button', { name: 'Why Bench Pro is here' }));
    const explain = await screen.findByRole('group', { name: 'Score of Bench Pro' });
    expect(within(explain).getByText('Final score').nextSibling).toHaveTextContent('2.5');
    expect(explain).toHaveTextContent('Matched fields: name');
    expect(explain).toHaveTextContent('Klupe na vrh: pin');
  });
});

describe('search settings › synonyms (§12.11)', () => {
  it('creates, edits and deletes synonym sets', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/search?tab=synonyms`);
    expect(await screen.findByText('bučica, teg')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'New synonym' }));
    const create = await screen.findByRole('dialog', { name: 'Synonym' });
    const terms = within(create).getByRole('textbox', { name: 'Terms' });
    await user.type(terms, 'patike{enter}tenisice{enter}');
    await user.click(within(create).getByRole('button', { name: 'Save synonym' }));
    expect(await screen.findByText('patike, tenisice')).toBeTruthy();
    expect(
      view.sent.find((call) => call.method === 'POST' && call.path === '/search-synonym')?.body,
    ).toEqual({
      type: 'equivalent',
      locale: null,
      terms: ['patike', 'tenisice'],
      input_terms: null,
      synonyms: null,
      is_enabled: true,
      note: null,
    });

    await user.click(screen.getByRole('button', { name: 'Edit synonym bučica, teg' }));
    const edit = await screen.findByRole('dialog', { name: 'Synonym' });
    await user.click(within(edit).getByRole('button', { name: 'Remove teg' }));
    await user.type(within(edit).getByRole('textbox', { name: 'Terms' }), 'uteg{enter}');
    await user.click(within(edit).getByRole('button', { name: 'Save synonym' }));
    expect(await screen.findByText('bučica, uteg')).toBeTruthy();
    expect(view.sent.find((call) => call.method === 'PATCH')).toMatchObject({
      path: '/search-synonym/syn_1',
      body: { expected_version: 1, terms: ['bučica', 'uteg'] },
    });

    await user.click(screen.getByRole('button', { name: 'Delete synonym bučica, uteg' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete this synonym?' });
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(screen.queryByText('bučica, uteg')).toBeNull();
    });
    expect(view.sent.some((call) => call.method === 'DELETE')).toBe(true);
  });

  it('parses pasted import lines', () => {
    expect(parseSynonymLines('sneakers, trainers\n\ntee => t-shirt, shirt', 'en')).toEqual([
      { type: 'equivalent', locale: 'en', terms: ['sneakers', 'trainers'] },
      { type: 'one_way', locale: 'en', input_terms: ['tee'], synonyms: ['t-shirt', 'shirt'] },
    ]);
  });
});

describe('search settings › other screens (§12.10, §12.12–§12.14)', () => {
  it('renders the facets, redirects, rules and index screens', async () => {
    const user = userEvent.setup();
    render(`${BASE}/settings/search?tab=facets`, [...WRITE, 'categories:read']);
    expect(await screen.findByRole('group', { name: 'Facet 1' })).toBeTruthy();
    const tree = await screen.findByRole('navigation', { name: 'Categories' });
    expect(await within(tree).findByRole('button', { name: 'Fitness' })).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: 'Redirects' }));
    expect(await screen.findByText('Klupe')).toBeTruthy();
    expect(screen.getByText('/klupe')).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: 'Merchandising rules' }));
    expect(await screen.findByRole('link', { name: 'Open rule Klupe na vrh' })).toBeTruthy();
    expect(screen.getByText('Query: klupa')).toBeTruthy();
    expect(screen.getByLabelText('1 pinned, 0 boosted, 0 buried, 0 hidden')).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: 'Index status' }));
    expect(await screen.findByText('v3 building: 40%')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel build of pl_en_products' })).toBeTruthy();
  });
});

describe('search settings › merchandising rule editor (§12.13)', () => {
  it('saves a new rule with a query trigger and a pin, then opens it', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/search/rules/new`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'New merchandising rule' }),
    ).toBeTruthy();
    const form = screen.getByRole('form', { name: 'Rule' });
    await user.type(within(form).getByLabelText('Name'), 'Klupe na vrh');
    await user.type(within(form).getByRole('textbox', { name: 'Queries' }), 'klupa{enter}');
    await user.type(within(form).getByRole('combobox', { name: 'Pin a product' }), 'Classic');
    await user.click(await screen.findByRole('option', { name: /Classic Tee 1/ }));
    await user.click(
      within(form).getByRole('switch', { name: 'Stop processing lower-priority rules' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save rule' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Klupe na vrh' })).toBeTruthy();
    const created = view.sent.find(
      (call) => call.method === 'POST' && call.path === '/search-merchandising-rule',
    );
    expect(created?.body).toEqual({
      name: 'Klupe na vrh',
      description: null,
      trigger_type: 'query',
      queries: ['klupa'],
      query_match: 'exact',
      category_id: null,
      include_subcategories: true,
      collection_id: null,
      brand_id: null,
      channel_ids: [],
      locales: [],
      segment_ids: [],
      starts_at: null,
      ends_at: null,
      actions: { pins: [{ product_id: 'prd_1', position: 1 }], sort: null, banner: null },
      stop_processing: true,
    });
  });

  it('builds the draft rule the preview sends, standing in for the saved rule', () => {
    const values = ruleValues(rule() as never);
    values.boosts = [
      {
        selector: { ...emptySelector(), brand_ids: ['brd_1'] },
        factor: 3,
      },
    ];
    const draft = toDraftRule(values, 'smr_1');
    expect(draft).toMatchObject({
      id: 'smr_1',
      name: 'Klupe na vrh',
      actions: {
        pins: [{ product_id: 'prd_1', position: 1 }],
        boosts: [{ selector: { brand_ids: ['brd_1'] }, factor: 3 }],
      },
    });
    expect(toDraftRule({ ...values, pins: [], boosts: [] }, null)).toBeNull();
  });
});

function emptySelector() {
  return {
    product_ids: [],
    brand_ids: [],
    category_ids: [],
    collection_ids: [],
    tag_ids: [],
    attribute_id: '',
    value_ids: [],
    price_min: '',
    price_max: '',
    on_sale: '' as const,
    in_stock: '' as const,
    published_within_days: null,
  };
}

// The create answers of the entities' own tests (categories, brands, collections).
const CREATED_CATEGORY = {
  id: 'cat_1',
  name: 'Sneakers',
  slug: 'sneakers',
  slug_path: 'shoes/sneakers',
  depth: 1,
  sort_order: 0,
  parent: { id: 'cat_0', name: 'Shoes' },
  ancestors: [{ id: 'cat_0', name: 'Shoes', slug: 'shoes' }],
  description: null,
  background_image: null,
  icon: null,
  effective_visibility: true,
  default_sort: null,
  effective_default_sort: 'best_selling',
  facet_config: { mode: 'inherit', facets: [], hidden: [] },
  layout_key: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  pins_count: 0,
  external_reference: null,
  translations: [],
  metadata: {},
  private_metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
  is_visible: true,
  children_count: 0,
  product_count_direct: 4,
  product_count_total: 4,
  version: 2,
  updated_at: '2026-01-01T00:00:00.000Z',
};

const CREATED_BRAND = {
  id: 'brd_1',
  name: 'Acme Sport',
  slug: 'acme-sport',
  description: null,
  logo_asset_id: null,
  logo_dark_asset_id: null,
  banner_asset_id: null,
  website_url: null,
  country_of_origin: 'BA',
  is_visible: true,
  is_featured: false,
  sort_order: 0,
  manufacturer_legal_name: null,
  manufacturer_address: null,
  manufacturer_email: null,
  manufacturer_contact_url: null,
  eu_responsible_person: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  product_count: 3,
  external_reference: null,
  translations: [],
  warnings: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const CREATED_COLLECTION = {
  id: 'col_1',
  name: 'Summer sale',
  slug: 'summer-sale',
  description: null,
  kind: 'smart',
  rule_match: 'all',
  evaluation_scope: 'global',
  rules: [
    {
      rule_id: 'r1',
      position: 1,
      field: 'name',
      operator: 'contains',
      attribute: null,
      channel_id: null,
      value: { text: 'shirt' },
      is_negated: false,
    },
  ],
  sort_strategy: 'newest',
  best_selling_window_days: 30,
  materialization: {
    status: 'idle',
    materialized_at: null,
    rules_version: 1,
    materialized_rules_version: 1,
    error: null,
  },
  product_count: 3,
  pins_count: 0,
  exclusions_count: 0,
  channel_listings: [],
  background_image: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  external_reference: null,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};
const CREATED = {
  '/category': CREATED_CATEGORY,
  '/brand': CREATED_BRAND,
  '/collection': CREATED_COLLECTION,
} as Record<string, object>;

describe('search settings › create a missing entity from a picker (F25 §12.8.2, BR-F25-56)', () => {
  const CASES = [
    {
      entity: 'category',
      permission: 'categories:write',
      trigger: 'category',
      field: 'category_id',
      label: 'Category',
      title: 'New category',
      path: '/category',
      id: 'cat_new',
    },
    {
      entity: 'brand',
      permission: 'brands:write',
      trigger: 'brand',
      field: 'brand_id',
      label: 'Brand',
      title: 'New brand',
      path: '/brand',
      id: 'brd_new',
    },
    {
      entity: 'collection',
      permission: 'collections:write',
      trigger: 'collection',
      field: 'collection_id',
      label: 'Collection',
      title: 'New collection',
      path: '/collection',
      id: 'col_new',
    },
  ] as const;

  /** An existing rule of the trigger, with PATCH, the entity's create and empty searches. */
  function open(trigger: string, permissions: string[], created: { path: string; id: string }) {
    return render(`${BASE}/settings/search/rules/smr_1`, permissions, (route, method, input) => {
      if (route === '/search-merchandising-rule/smr_1' && method === 'GET') {
        return json(200, {
          ...rule({ trigger_type: trigger, queries: [] }),
          stats_30d: { matches: 0, ctr_on_pins: 0 },
        });
      }
      if (route === '/search-merchandising-rule/smr_1' && method === 'PATCH') {
        return json(200, rule({ ...input, version: 2 }));
      }
      if (route === created.path && method === 'POST') {
        return json(201, { ...CREATED[created.path], id: created.id, name: input['name'] });
      }
      if (['/category', '/brand', '/collection', '/tag'].includes(route) && method === 'GET') {
        return json(200, page([]));
      }
      return undefined;
    });
  }

  for (const item of CASES) {
    it(`creates a ${item.entity} in a dialog and selects it, keeping the rule's input`, async () => {
      const user = userEvent.setup();
      const view = open(item.trigger, [...WRITE, item.permission], item);
      const form = await screen.findByRole('form', { name: 'Rule' });
      const name = within(form).getByLabelText('Name');
      await user.clear(name);
      await user.type(name, 'Nepohranjeno ime');
      await user.type(within(form).getByRole('combobox', { name: item.label }), 'Trening');
      await user.click(await screen.findByRole('option', { name: 'Create “Trening”…' }));

      const dialog = await screen.findByRole('dialog', { name: item.title });
      expect(within(dialog).getByLabelText('Name')).toHaveProperty('value', 'Trening');
      await user.click(within(dialog).getByRole('button', { name: 'Create' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: item.title })).toBeNull();
      });
      expect(
        view.sent.find((call) => call.method === 'POST' && call.path === item.path)?.body,
      ).toMatchObject({ name: 'Trening' });
      // Nothing of the rule was saved by the dialog's submit; its unsaved name is still there.
      expect(
        view.sent.some(
          (call) =>
            call.path.startsWith('/search-merchandising-rule/smr_1') && call.method === 'PATCH',
        ),
      ).toBe(false);
      expect(within(form).getByLabelText('Name')).toHaveProperty('value', 'Nepohranjeno ime');
      expect(view.router.state.location.pathname).toBe(`${BASE}/settings/search/rules/smr_1`);

      await user.click(screen.getByRole('button', { name: 'Save rule' }));
      await waitFor(() => {
        const saved = view.sent.find(
          (call) => call.method === 'PATCH' && call.path === '/search-merchandising-rule/smr_1',
        );
        expect(saved?.body).toMatchObject({ name: 'Nepohranjeno ime', [item.field]: item.id });
      });
    });
  }

  it('creates a tag from a boost selector and selects it', async () => {
    const user = userEvent.setup();
    const view = render(
      `${BASE}/settings/search/rules/smr_1`,
      [...WRITE, 'tags:write'],
      (route, method, input) => {
        if (route === '/search-merchandising-rule/smr_1' && method === 'GET') {
          return json(200, {
            ...rule({
              actions: {
                pins: [],
                boosts: [{ selector: { brand_ids: ['brd_1'] }, factor: 2 }],
                sort: null,
                banner: null,
              },
            }),
            stats_30d: { matches: 0, ctr_on_pins: 0 },
          });
        }
        if (route === '/search-merchandising-rule/smr_1' && method === 'PATCH') {
          return json(200, rule({ ...input, version: 2 }));
        }
        if (route === '/tag' && method === 'POST') {
          return json(201, {
            id: 'tag_new',
            name: input['name'],
            slug: 'novo',
            is_public: true,
            color: null,
            description: null,
            product_count: 0,
            version: 1,
            created_at: TIME,
            updated_at: TIME,
          });
        }
        if (['/tag', '/brand'].includes(route) && method === 'GET') return json(200, page([]));
        return undefined;
      },
    );
    const form = await screen.findByRole('form', { name: 'Rule' });
    await user.type(within(form).getByRole('combobox', { name: 'Tags' }), 'Novo');
    await user.click(await screen.findByRole('option', { name: 'Create “Novo”…' }));
    const dialog = await screen.findByRole('dialog', { name: 'New tag' });
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New tag' })).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => {
      const saved = view.sent.find(
        (call) => call.method === 'PATCH' && call.path === '/search-merchandising-rule/smr_1',
      );
      expect(saved?.body).toMatchObject({
        actions: { boosts: [{ selector: { brand_ids: ['brd_1'], tag_ids: ['tag_new'] } }] },
      });
    });
  });

  it('offers no "Create" without the permission to create', async () => {
    const user = userEvent.setup();
    open('category', WRITE, CASES[0]);
    const form = await screen.findByRole('form', { name: 'Rule' });
    await user.type(within(form).getByRole('combobox', { name: 'Category' }), 'Trening');
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: /Create/ })).toBeNull();
    });
  });
});
