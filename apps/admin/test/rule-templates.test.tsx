import { RelationRuleBodySchema } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  categoryMapRules,
  cellKey,
  draftFromTemplate,
  draftIssues,
  draftToBody,
} from '../src/features/merchandising';
import { renderDashboard } from './dashboard-fixture';
import { page } from './products-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const CATEGORIES = ['Suits', 'Ties', 'Belts'].map((name) => ({
  id: `cat_${name.toLowerCase()}`,
  name,
  slug: name.toLowerCase(),
  slug_path: name.toLowerCase(),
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
}));

function rule(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    description: null,
    template_key: 'category_map',
    status: 'draft',
    priority: 10,
    relation_type: 'complementary',
    source_selector: { field: 'is_published', op: 'eq', value: true },
    target_selector: { field: 'is_published', op: 'eq', value: true },
    match_conditions: [{ kind: 'not_same_leaf_category', required: true }],
    match_mode: 'all_required',
    min_match_score: 0,
    ranking: { order_by: [{ key: 'match_score', dir: 'desc' }] },
    max_targets_per_source: 12,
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
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

function render(path: string, options: { failAt?: number } = {}) {
  const created: Record<string, unknown>[] = [];
  const view = renderDashboard(`${BASE}${path}`, {
    permissions: ['merchandising:read', 'merchandising:write', 'products:read', 'categories:read'],
    handle: (url, init) => {
      if (url.startsWith('/env/api/relation-rule') && init?.method === 'POST') {
        if (created.length === options.failAt) {
          return json(422, { errors: [{ code: 'INVALID', message: 'Unknown category.' }] });
        }
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        created.push(body);
        return json(201, rule('rlr_new', String(body.name), body));
      }
      if (url.startsWith('/env/api/relation-rule')) return json(200, page([]));
      const byId = CATEGORIES.find((category) =>
        url.startsWith(`/env/api/category/${category.id}`),
      );
      if (byId) return json(200, byId);
      if (url.startsWith('/env/api/category')) {
        const search = new URL(url, 'http://x').searchParams.get('search')?.toLowerCase() ?? '';
        return json(
          200,
          page(CATEGORIES.filter((category) => category.name.toLowerCase().includes(search))),
        );
      }
      return undefined;
    },
  });
  return { ...view, created };
}

describe('rule templates (F11 §8.3.1)', () => {
  it('starts each template with the conditions of its kind of rule', () => {
    const kinds = (template: Parameters<typeof draftFromTemplate>[0]) =>
      draftFromTemplate(template).conditions.map((condition) => condition.kind);
    expect(kinds('compatibility_table')).toEqual(['not_same_leaf_category', 'attribute_contains']);
    expect(kinds('same_collection_look')).toEqual(['not_same_leaf_category', 'same_collection']);

    const upgrade = { ...draftFromTemplate('product_upgrade'), name: 'Better laptop' };
    expect(draftIssues(upgrade)).toEqual([]);
    expect(RelationRuleBodySchema.parse(draftToBody(upgrade))).toMatchObject({
      template_key: 'product_upgrade',
      relation_type: 'upsell',
      match_conditions: [
        { kind: 'same_leaf_category' },
        { kind: 'same_product_type' },
        { kind: 'price_ratio', min: 1.1, max: 1.8 },
      ],
    });
  });

  it('asks a variant upgrade for its attribute and values in order', () => {
    const draft = { ...draftFromTemplate('variant_upgrade'), name: 'More storage' };
    expect(draftIssues(draft)).toHaveLength(2);
    const [step] = draft.conditions;
    if (!step) throw new Error('no condition');
    const filled = {
      ...draft,
      conditions: [{ ...step, attribute: 'storage', values: '256gb, 512gb, 1tb' }],
    };
    expect(draftIssues(filled)).toEqual([]);
    expect(draftToBody(filled).match_conditions).toEqual([
      {
        kind: 'next_value',
        attribute: 'storage',
        values: ['256gb', '512gb', '1tb'],
        required: true,
      },
    ]);
    expect(draftIssues({ ...filled, relation_type: 'complementary' })).toHaveLength(1);
  });

  it('makes one rule per row, type and maximum of a category map', () => {
    const options = CATEGORIES.map(({ id, name }) => ({ id, label: name }));
    const [suits, ties, belts] = options;
    if (!suits || !ties || !belts) throw new Error('no categories');
    const rules = categoryMapRules(
      [suits, ties],
      options,
      {
        [cellKey(suits.id, ties.id)]: { type: 'complementary', max: '3' },
        [cellKey(suits.id, belts.id)]: { type: 'complementary', max: '3' },
        [cellKey(ties.id, belts.id)]: { type: 'accessory', max: '30' },
        [cellKey(ties.id, ties.id)]: { type: 'accessory', max: '3' },
      },
      'suggested',
    );
    expect(rules.map(({ body }) => body)).toMatchObject([
      {
        name: 'Suits → Ties, Belts',
        relation_type: 'complementary',
        source_selector: { field: 'category', op: 'in_tree', value: ['cat_suits'] },
        target_selector: { or: [{ value: ['cat_ties'] }, { value: ['cat_belts'] }] },
        match_conditions: [{ kind: 'not_same_leaf_category' }],
        max_targets_per_category: 3,
        max_targets_per_source: 6,
        output_status: 'suggested',
      },
      {
        name: 'Ties → Belts',
        relation_type: 'accessory',
        target_selector: { value: ['cat_belts'] },
        max_targets_per_category: 30,
        max_targets_per_source: 30,
      },
    ]);
  });

  it('opens the builder with the template picked in the dialog', async () => {
    const user = userEvent.setup();
    const { router } = render('/merchandising/rules');
    const [create] = await screen.findAllByRole('button', { name: 'Create rule' });
    if (!create) throw new Error('no button');
    await user.click(create);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getAllByRole('link')).toHaveLength(8);
    await user.click(dialog.getByRole('link', { name: 'Variant upgrade' }));
    expect(await screen.findByLabelText('Values from the lowest to the highest')).toHaveValue('');
    expect(router.state.location.search).toEqual({ template: 'variant_upgrade' });
  });
});

describe('category map (F11 §12.4)', () => {
  async function fill(user: ReturnType<typeof userEvent.setup>) {
    const add = async (picker: string, name: string) => {
      await user.type(await screen.findByRole('combobox', { name: picker }), name);
      await user.click(await screen.findByRole('option', { name: new RegExp(name) }));
    };
    await add('Add a row (source category)', 'Suits');
    await add('Add a row (source category)', 'Belts');
    await add('Add a column (target category)', 'Ties');
    for (const [cell, type] of [
      ['Suits with Ties', 'Complementary'],
      ['Belts with Ties', 'Accessories'],
    ] as const) {
      await user.click(screen.getByRole('combobox', { name: cell }));
      await user.click(await screen.findByRole('option', { name: type }));
    }
  }

  it('creates the rules as drafts and opens the list on them', async () => {
    const user = userEvent.setup();
    const { created, router } = render('/merchandising/rules/new?template=category_map');
    await fill(user);
    const max = screen.getByLabelText('Most products from Ties for Suits');
    await user.clear(max);
    await user.click(screen.getByRole('button', { name: 'Create rules' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('from 1 to 50');
    expect(created).toEqual([]);
    await user.type(max, '5');
    await user.click(screen.getByRole('button', { name: 'Create rules' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`${BASE}/merchandising/rules`);
    });
    expect(router.state.location.search).toEqual({ template: 'category_map', status: 'draft' });
    expect(created).toMatchObject([
      { name: 'Suits → Ties', relation_type: 'complementary', max_targets_per_category: 5 },
      { name: 'Belts → Ties', relation_type: 'accessory', max_targets_per_category: 3 },
    ]);
  });

  it('keeps only the cells that are not saved yet when a rule fails', async () => {
    const user = userEvent.setup();
    const { created } = render('/merchandising/rules/new?template=category_map', { failAt: 1 });
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create rules' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '1 of 2 rules were created and left the table. The next one failed: Unknown category.',
    );
    expect(created).toHaveLength(1);
    expect(screen.getByRole('combobox', { name: 'Suits with Ties' })).toHaveTextContent(
      'Not linked',
    );
    expect(screen.getByRole('combobox', { name: 'Belts with Ties' })).toHaveTextContent(
      'Accessories',
    );
  });

  it('starts the category map with the pair a link names (F11 §12.9 opportunities)', async () => {
    const { created } = render(
      '/merchandising/rules/new?template=category_map&source_category=cat_suits&target_category=cat_ties',
    );
    const cell = await screen.findByRole('combobox', { name: /Suits.*Ties/ });
    expect(cell).toHaveTextContent('Complementary');
    await userEvent.click(screen.getByRole('button', { name: 'Create rules' }));
    await waitFor(() => {
      expect(created).toHaveLength(1);
    });
    expect(created[0]).toMatchObject({
      template_key: 'category_map',
      relation_type: 'complementary',
    });
  });
});
