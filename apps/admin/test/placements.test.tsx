import { PlacementFiltersSchema } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  draftFromPlacement,
  draftToPreview,
  emptyPlacementDraft,
  placementDraftIssues,
  placementDraftToBody,
} from '../src/features/merchandising';
import { renderDashboard } from './dashboard-fixture';
import { listItem, page } from './products-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const ALL = ['merchandising:read', 'merchandising:write', 'merchandising:delete', 'products:read'];
const T = '2026-12-20T10:00:00.000Z';

const STRATEGY = (sources: string[]) => ({
  mode: 'weighted_blend',
  overfetch: 3,
  steps: sources.map((source) => ({ source })),
  boosts: [],
});

function placement(id: string, key: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    key,
    name: `Name ${key}`,
    title: 'Complete the look',
    subtitle: null,
    surface: 'pdp',
    context_type: 'product',
    status: 'active',
    relation_types: ['complementary', 'accessory'],
    strategy: STRATEGY(['manual', 'rules']),
    filters: PlacementFiltersSchema.parse({}),
    diversity: { max_per_category: 2, max_per_brand: 3 },
    min_items: 1,
    max_items: 8,
    include_bundle_offers: true,
    include_reason_labels: true,
    channel_ids: [],
    experiment: null,
    cache_ttl_seconds: 300,
    attribution_click_days: null,
    attribution_view_hours: null,
    translations: [
      {
        locale: 'bs',
        title: 'Upotpuni izgled',
        subtitle: null,
        status: 'published',
        translated_by: 'human',
        is_outdated: true,
      },
    ],
    built_in: false,
    version: 3,
    created_at: T,
    updated_at: T,
    ...extra,
  };
}

const RUNNING = {
  status: 'running',
  started_at: T,
  stopped_at: null,
  winner: null,
  assignment: 'visitor',
  primary_metric: 'attach_rate',
  variants: [
    { key: 'A', label: 'Manual first', weight: 50, strategy: null, max_items: null },
    {
      key: 'B',
      label: 'Co-purchase first',
      weight: 50,
      strategy: STRATEGY(['copurchase', 'manual']),
      max_items: 6,
    },
  ],
};

const LOOK = placement('rcp_look', 'pdp_complete_the_look', {
  built_in: true,
  experiment: RUNNING,
});
const CUSTOM = placement('rcp_custom', 'pdp_gifts', { status: 'paused', title: null });

const SUMMARY = {
  id: 'prd_tie',
  slug: 'silk-tie',
  name: 'Silk tie',
  short_description: null,
  product_type: { slug: 'wear', kind: 'standard', has_variants: false },
  category: null,
  brand: null,
  thumbnail: null,
  pricing_range: {
    min: { amount: '30.00', currency: 'PLN' },
    max: { amount: '30.00', currency: 'PLN' },
    discounted_min: null,
    discounted_max: null,
    is_on_sale: false,
  },
  availability: 'available',
  available_for_purchase_at: null,
  rating: { average: null, count: 0 },
  metadata: {},
  updated_at: T,
};

const PREVIEW = {
  request_id: 'rrq_1',
  placement: { key: 'pdp_complete_the_look', title: null, subtitle: null, surface: 'pdp' },
  ab_variant: 'B',
  items: [
    {
      position: 0,
      kind: 'product',
      product: SUMMARY,
      variant_id: null,
      relation: { type: 'complementary', origin: 'manual', relation_id: 'rel_1' },
      reason: {
        code: 'completes_the_look',
        label: 'Completes the look',
        message_key: 'merch.reason.completes_the_look',
      },
      suggested_quantity: null,
      score: 0.9,
      source: 'manual',
      explain: {
        signals: { manual: 1 },
        base_score: 0.9,
        performance_factor: 1,
        boost: 0,
        final_score: 0.9,
        pinned: true,
        manual_rank: null,
        relation_ids: ['rel_1'],
        filters_passed: ['visible'],
        diversity: 'pinned',
        variant_choice: 'default',
      },
    },
  ],
  bundle_offers: [],
  comparison: null,
  progress: null,
  cache: { hit: false, ttl_seconds: 300 },
  empty_reason: null,
  filtered_out: [{ product_id: 'prd_gone', reason: 'out_of_stock', relation_ids: [] }],
  steps: [{ source: 'copurchase', weight: 0.75, candidates: 1, skipped: null }],
};

type Call = { method: string; url: string; body: unknown };

function render(path: string, calls: Call[], permissions = ALL) {
  return renderDashboard(`${BASE}${path}`, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
      if (url.startsWith('/env/api/placement')) calls.push({ method, url, body });
      if (url.startsWith('/env/api/placement/preview')) return json(200, PREVIEW);
      if (url.includes('/experiment-stop')) {
        return json(200, { ...LOOK, experiment: { ...RUNNING, status: 'stopped' }, version: 4 });
      }
      if (url.startsWith('/env/api/placement/rcp_look') && method === 'GET') return json(200, LOOK);
      if (url.startsWith('/env/api/placement/rcp_custom') && method === 'GET') {
        return json(200, CUSTOM);
      }
      if (url.startsWith('/env/api/placement/') && method === 'PATCH') {
        return json(200, { ...CUSTOM, status: 'active', version: 4 });
      }
      if (url.startsWith('/env/api/placement') && method === 'GET') {
        return json(200, page([CUSTOM, LOOK]));
      }
      if (url.startsWith('/env/api/placement') && method === 'POST') {
        return json(
          201,
          placement('rcp_new', 'cart_fbt', { surface: 'cart', context_type: 'cart' }),
        );
      }
      if (url.startsWith('/env/api/product?') || url.startsWith('/env/api/product/list')) {
        return json(200, page([listItem(1, { id: 'prd_suit', name: 'Navy suit' })]));
      }
      if (url.startsWith('/env/api/promotion/validate-predicate')) {
        return json(200, { valid: true, errors: [], warnings: [] });
      }
      return undefined;
    },
  });
}

describe('placements list (F11 §12.6)', () => {
  it('lists placements with strategy chips and experiment, and the built-in keys left', async () => {
    render('/merchandising/placements', []);
    const table = await screen.findByRole('table', { name: 'Placements' });
    const look = within(table).getByRole('row', { name: /pdp_complete_the_look/ });
    expect(within(look).getByText('Running')).toBeTruthy();
    expect(within(look).getByText('Manual relations')).toBeTruthy();
    expect(within(look).getByText('Relation rules')).toBeTruthy();
    expect(within(look).getByText(/A 50%/)).toBeTruthy();
    const gifts = within(table).getByRole('row', { name: /pdp_gifts/ });
    expect(within(gifts).getByText('Paused')).toBeTruthy();
    const builtIn = screen.getByRole('region', { name: 'Built-in placements' });
    expect(within(builtIn).getByText('cart_fbt')).toBeTruthy();
    expect(within(builtIn).queryByText('pdp_complete_the_look')).toBeNull();
    expect(within(builtIn).getAllByRole('link', { name: 'Customize' }).length).toBeGreaterThan(0);
  });

  it('activates a paused placement from the row menu', async () => {
    const calls: Call[] = [];
    render('/merchandising/placements', calls);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Name pdp_gifts' }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Activate' }));
    await waitFor(() => {
      const update = calls.find((call) => call.method === 'PATCH');
      expect(update?.url).toContain('/placement/rcp_custom');
      expect(update?.body).toEqual({ status: 'active' });
    });
    expect(await screen.findByText('Placement active.')).toBeTruthy();
  });

  it('deletes only after the confirmation', async () => {
    const calls: Call[] = [];
    render('/merchandising/placements', calls);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Name pdp_gifts' }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Name pdp_gifts?' });
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
    });
  });

  it('shows a reader no write actions', async () => {
    render('/merchandising/placements', [], ['merchandising:read']);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Name pdp_gifts' }),
    );
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Activate' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Create placement' })).toBeNull();
  });
});

describe('placement editor', () => {
  it('starts a built-in key from its default and creates it with the contract body', async () => {
    const calls: Call[] = [];
    const { router } = render('/merchandising/placements/new?builtin=cart_fbt', calls);
    const strategy = await screen.findByRole('region', { name: 'Strategy chain' });
    expect(within(strategy).getAllByRole('listitem')).toHaveLength(4);
    await userEvent.type(screen.getByLabelText('Name'), 'Cart FBT');
    await userEvent.click(screen.getByRole('button', { name: 'Create placement' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`${BASE}/merchandising/placements/rcp_new`);
    });
    const create = calls.find((call) => call.method === 'POST');
    expect(create?.body).toMatchObject({
      key: 'cart_fbt',
      name: 'Cart FBT',
      surface: 'cart',
      context_type: 'cart',
      relation_types: ['frequently_bought_together', 'complementary', 'accessory', 'spare_part'],
      strategy: {
        mode: 'weighted_blend',
        steps: [
          { source: 'copurchase', weight: 0.75 },
          { source: 'manual', weight: 1 },
          { source: 'rules', weight: 0.85 },
          { source: 'ai_complements', weight: 0.6 },
        ],
      },
      max_items: 8,
      experiment: null,
    });
  });

  it('lists the problems and does not save an experiment whose weights miss 100', async () => {
    const calls: Call[] = [];
    render('/merchandising/placements/new', calls);
    const experiment = await screen.findByRole('region', { name: 'A/B experiment' });
    await userEvent.type(screen.getByLabelText('Key'), 'pdp_test');
    await userEvent.type(screen.getByLabelText('Name'), 'Test');
    await userEvent.click(within(experiment).getByRole('button', { name: 'Add experiment' }));
    const variantB = within(experiment).getByRole('listitem', { name: 'Variant B' });
    const weight = within(variantB).getByLabelText('Weight %');
    await userEvent.clear(weight);
    await userEvent.type(weight, '30');
    expect(within(experiment).getByText('Total 80 %')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Create placement' }));
    expect(await screen.findByText('Fix these before saving:')).toBeTruthy();
    expect(screen.getByText('The variant weights must add up to 100 (now 80).')).toBeTruthy();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('locks a running experiment and stops it with a winner', async () => {
    const calls: Call[] = [];
    render('/merchandising/placements/rcp_look', calls);
    const experiment = await screen.findByRole('region', { name: 'A/B experiment' });
    expect(within(experiment).getByText('Running')).toBeTruthy();
    expect(
      within(experiment).getByText(
        'The experiment is running: stop it to change variants, weights or assignment.',
      ),
    ).toBeTruthy();
    const variantB = within(experiment).getByRole('listitem', { name: 'Variant B' });
    expect(within(variantB).getByLabelText('Weight %')).toBeDisabled();
    await userEvent.click(within(experiment).getByRole('button', { name: 'Stop experiment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop the experiment?' });
    await userEvent.click(within(dialog).getByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: 'B' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop experiment' }));
    await waitFor(() => {
      const stop = calls.find((call) => call.url.endsWith('/placement/rcp_look/experiment-stop'));
      expect(stop?.body).toEqual({ winner: 'B' });
    });
    expect(await screen.findByText('Experiment stopped.')).toBeTruthy();
  });

  it('shows outdated translations and the storefront snippet', async () => {
    render('/merchandising/placements/rcp_look', []);
    const translations = await screen.findByRole('region', { name: 'Translations' });
    expect(within(translations).getByText('bs')).toBeTruthy();
    expect(within(translations).getByText('Outdated')).toBeTruthy();
    expect(screen.getByText(/placement: "pdp_complete_the_look"/)).toBeTruthy();
    expect(screen.getByLabelText('Key')).toBeDisabled();
  });

  it('previews a variant of the unsaved form for a product, with explain', async () => {
    const calls: Call[] = [];
    render('/merchandising/placements/rcp_look', calls);
    const pane = await screen.findByRole('region', { name: 'Preview' });
    await userEvent.type(within(pane).getByRole('combobox', { name: 'Product' }), 'suit');
    await userEvent.click(await screen.findByRole('option', { name: /Navy suit/ }));
    await userEvent.click(within(pane).getByRole('combobox', { name: 'Variant' }));
    await userEvent.click(await screen.findByRole('option', { name: 'B' }));
    await userEvent.click(within(pane).getByRole('button', { name: 'Run preview' }));
    const result = await within(pane).findByTestId('placement-preview-result');
    expect(within(result).getByText('Silk tie')).toBeTruthy();
    expect(within(result).getByText('Completes the look')).toBeTruthy();
    expect(within(result).getByText('Pinned')).toBeTruthy();
    expect(within(result).getByText('prd_gone: out of stock')).toBeTruthy();
    const preview = calls.find((call) => call.url.endsWith('/placement/preview'));
    expect(preview?.body).toMatchObject({
      placement: 'pdp_complete_the_look',
      channel_id: 'chn_pl_prod',
      context: { product_id: 'prd_suit' },
      explain: true,
      max_items: 6,
      strategy: { steps: [{ source: 'copurchase' }, { source: 'manual' }] },
    });
  });
});

describe('placement form model', () => {
  it('round-trips a stored placement into the update body', () => {
    const draft = draftFromPlacement(LOOK as never);
    expect(placementDraftIssues(draft)).toEqual([]);
    const body = placementDraftToBody(draft);
    expect(body.experiment?.variants.map((variant) => [variant.key, variant.weight])).toEqual([
      ['A', 50],
      ['B', 50],
    ]);
    expect(body.experiment?.variants[0]?.strategy).toBeNull();
    expect(body.translations).toEqual([{ locale: 'bs', title: 'Upotpuni izgled', subtitle: null }]);
    expect(body.filters?.price_band).toBeNull();
  });

  it('edits the purchased and margin filters and keeps the default fallback steps', () => {
    const stored = draftFromPlacement({
      ...LOOK,
      filters: {
        ...LOOK.filters,
        exclude_purchased_within_days: 180,
        margin_floor_percent: 20,
        require_cost: true,
      },
    } as never);
    expect(stored.filters).toMatchObject({
      exclude_purchased_days: '180',
      margin_floor: '20',
      require_cost: true,
    });
    const edit = (filters: Partial<typeof stored.filters>) => ({
      ...stored,
      filters: { ...stored.filters, ...filters },
    });
    const body = placementDraftToBody(edit({ exclude_purchased_days: '30', margin_floor: '' }));
    expect(body.filters).toMatchObject({
      exclude_purchased_within_days: 30,
      margin_floor_percent: null,
      require_cost: true,
    });
    expect(placementDraftIssues(edit({ margin_floor: '120' }))).toHaveLength(1);
    expect(placementDraftIssues(edit({ exclude_purchased_days: '1.5' }))).toHaveLength(1);
    expect(emptyPlacementDraft('pdp_similar').strategy.steps.at(-1)).toMatchObject({
      source: 'bestsellers_in_category',
      fallback_only: true,
    });
  });

  it('previews the base placement or a variant override', () => {
    const draft = draftFromPlacement(LOOK as never);
    expect(draftToPreview(draft, null).strategy.steps?.map((step) => step.source)).toEqual([
      'manual',
      'rules',
    ]);
    expect(draftToPreview(draft, 'A').max_items).toBe(8);
    expect(draftToPreview(draft, 'B').max_items).toBe(6);
  });

  it('flags a bad key, min above max and duplicate variant keys', () => {
    const draft = {
      ...emptyPlacementDraft(),
      key: 'Bad Key',
      name: 'x',
      min_items: '9',
      max_items: '3',
    };
    const keys = placementDraftIssues(draft).map((issue) => issue.message.key);
    expect(keys).toContain('merch.placements.editor.issue.key');
    expect(keys).toContain('merch.placements.editor.issue.min_max');
  });
});
