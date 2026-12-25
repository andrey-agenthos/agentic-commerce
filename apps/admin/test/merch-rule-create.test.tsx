import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { json, page } from './products-fixture';

// F25 §12.8.2 (BR-F25-56) in the F11 rule builder: the "same collection" condition creates a
// missing collection in a dialog over the rule and selects it.

const BASE = '/demo/webshop/production';
const TIME = '2026-01-01T00:00:00.000Z';

const RULE = {
  id: 'rrl_1',
  name: 'Isti izgled',
  description: null,
  template_key: 'same_collection_look',
  status: 'draft',
  priority: 100,
  relation_type: 'complementary',
  source_selector: {},
  target_selector: {},
  match_conditions: [{ kind: 'same_collection', collection_ids: [], required: true }],
  match_mode: 'all_required',
  min_match_score: 0,
  ranking: { order_by: [{ key: 'match_score', dir: 'desc' }] },
  max_targets_per_source: 8,
  max_targets_per_category: null,
  target_variant_strategy: 'product_only',
  variant_match_attributes: [],
  apply_per_source_variant: false,
  bidirectional: false,
  output_status: 'active',
  channel_ids: [],
  reason_code: null,
  edge_count: 0,
  last_materialized_at: null,
  last_run: null,
  warnings: [],
  version: 1,
  created_at: TIME,
  updated_at: TIME,
};

// The create answer of the collections test.
const COLLECTION = {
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

function render(permissions: string[]) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const view = renderDashboard(`${BASE}/merchandising/rules/rrl_1`, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      const [route = ''] = url.slice('/env/api'.length).split('?');
      sent.push({ method, path: route, body });
      const input = (body ?? {}) as Record<string, unknown>;
      if (route === '/relation-rule/rrl_1' && method === 'GET') return json(200, RULE);
      if (route === '/collection' && method === 'POST') {
        return json(201, { ...COLLECTION, id: 'col_new', name: input['name'] });
      }
      if (route === '/collection' && method === 'GET') return json(200, page([]));
      return undefined;
    },
  });
  return { ...view, sent };
}

describe('merchandising rules › create a collection from a condition (BR-F25-56)', () => {
  it('creates the collection in a dialog and selects it in the condition', async () => {
    const user = userEvent.setup();
    const view = render(['merchandising:read', 'merchandising:write', 'collections:write']);
    const picker = await screen.findByRole('combobox', { name: 'Collections' });
    await user.type(picker, 'Ljeto');
    await user.click(await screen.findByRole('option', { name: 'Create “Ljeto”…' }));
    const dialog = await screen.findByRole('dialog', { name: 'New collection' });
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New collection' })).toBeNull();
    });
    expect(
      view.sent.find((call) => call.method === 'POST' && call.path === '/collection')?.body,
    ).toMatchObject({ name: 'Ljeto' });
    expect(await screen.findByText('Ljeto')).toBeTruthy();
    expect(view.sent.some((call) => call.method === 'PATCH')).toBe(false);
    expect(view.router.state.location.pathname).toBe(`${BASE}/merchandising/rules/rrl_1`);
  });

  it('offers no "Create" without collections:write', async () => {
    const user = userEvent.setup();
    render(['merchandising:read', 'merchandising:write']);
    await user.type(await screen.findByRole('combobox', { name: 'Collections' }), 'Ljeto');
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: /Create/ })).toBeNull();
    });
  });
});
