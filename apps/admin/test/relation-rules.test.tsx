import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { draftIssues, emptyCondition, emptyRuleDraft } from '../src/features/merchandising';
import { renderDashboard } from './dashboard-fixture';
import { page } from './products-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const ALL = ['merchandising:read', 'merchandising:write', 'merchandising:delete', 'products:read'];
const T = '2026-12-20T10:00:00.000Z';

function job(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    job_type: 'rule_materialization',
    rule_id: 'rlr_active',
    trigger: 'manual',
    scope: { full: true },
    status: 'completed',
    progress: 1,
    stats: { sources: 12, edges_created: 40, edges_removed: 2 },
    cost: {},
    error: null,
    started_at: T,
    completed_at: T,
    created_at: T,
    ...extra,
  };
}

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
    created_at: T,
    updated_at: T,
    ...extra,
  };
}

const DRAFT = rule('rlr_draft', 'Suits complete-the-look');
const ACTIVE = rule('rlr_active', 'Printers to cartridges', {
  status: 'active',
  relation_type: 'accessory',
  template_key: 'compatibility_table',
  edge_count: 1234,
  last_run: job('mjr_1'),
  warnings: ['same_leaf_category_allowed'],
});

const PREVIEW = {
  sources_matched: 42,
  targets_matched: 310,
  estimated_edges: 504,
  truncated: false,
  samples: [
    {
      source: { id: 'prd_suit', name: 'Navy suit' },
      source_variant_id: null,
      targets: [
        {
          product: { id: 'prd_tie', name: 'Silk tie' },
          variant_id: null,
          match_score: 0.8,
          reason_params: { color: 'navy' },
          conditions: [
            { kind: 'not_same_leaf_category', result: true, required: true },
            { kind: 'same_brand', result: false, required: false },
          ],
        },
      ],
    },
  ],
  warnings: [],
};

type Call = { method: string; url: string; body: unknown };

function render(path: string, calls: Call[], permissions = ALL) {
  return renderDashboard(`${BASE}${path}`, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
      if (
        url.startsWith('/env/api/relation-rule') ||
        url.startsWith('/env/api/merchandising-job')
      ) {
        calls.push({ method, url, body });
      }
      if (url.startsWith('/env/api/relation-rule/preview')) return json(200, PREVIEW);
      if (url.includes('/activate')) {
        return json(200, { rule: { ...DRAFT, status: 'active', version: 2 }, run: job('mjr_2') });
      }
      if (url.includes('/pause')) {
        return json(200, { rule: { ...ACTIVE, status: 'paused', version: 2 }, removed_edges: 7 });
      }
      if (url.includes('/merchandising-job/mjr_q/cancel')) {
        return json(200, job('mjr_q', { status: 'cancelled' }));
      }
      if (url.startsWith('/env/api/merchandising-job/mjr_q')) {
        return json(200, job('mjr_q', { status: 'queued', progress: 0, stats: {} }));
      }
      if (url.startsWith('/env/api/merchandising-job')) {
        return json(200, page([job('mjr_q', { status: 'queued', progress: 0 }), job('mjr_1')]));
      }
      if (url.startsWith('/env/api/relation-rule/rlr_draft') && method === 'GET') {
        return json(200, DRAFT);
      }
      if (url.startsWith('/env/api/relation-rule') && method === 'GET') {
        return json(200, page([ACTIVE, DRAFT]));
      }
      if (url.startsWith('/env/api/relation-rule') && method === 'POST') {
        return json(201, rule('rlr_new', 'New'));
      }
      if (url.startsWith('/env/api/product')) return json(200, page([]));
      if (url.startsWith('/env/api/promotion/validate-predicate')) {
        return json(200, { valid: true, errors: [], warnings: [] });
      }
      return undefined;
    },
  });
}

describe('relation rules list (F11 §12.4)', () => {
  it('lists the rules with status, edges and last run', async () => {
    render('/merchandising/rules', []);
    const table = await screen.findByRole('table', { name: 'Relation rules' });
    const active = within(table).getByRole('row', { name: /Printers to cartridges/ });
    expect(within(active).getByText('Active')).toBeTruthy();
    expect(within(active).getByText('Compatibility table')).toBeTruthy();
    expect(within(active).getByText('Accessories')).toBeTruthy();
    expect(within(active).getByText('1,234')).toBeTruthy();
    expect(within(active).getByText('Completed')).toBeTruthy();
    expect(within(active).getByText('Same leaf category allowed')).toBeTruthy();
    const draft = within(table).getByRole('row', { name: /Suits complete-the-look/ });
    expect(within(draft).getByText('Draft')).toBeTruthy();
    expect(within(draft).getByText('Never')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create rule' })).toBeTruthy();
  });

  it('activates a draft after the confirmation', async () => {
    const calls: Call[] = [];
    render('/merchandising/rules', calls);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Suits complete-the-look' }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Activate' }));
    const dialog = await screen.findByRole('dialog', { name: 'Activate Suits complete-the-look?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Activate' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith('/relation-rule/rlr_draft/activate'))).toBe(
        true,
      );
    });
    expect(await screen.findByText('Rule activated. Its edges are being created.')).toBeTruthy();
  });

  it('pauses an active rule and removes its edges when asked', async () => {
    const calls: Call[] = [];
    render('/merchandising/rules', calls);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Printers to cartridges' }),
    );
    expect(screen.queryByRole('menuitem', { name: 'Activate' })).toBeNull();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pause' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pause Printers to cartridges?' });
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Also remove the edges this rule created' }),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause rule' }));
    await waitFor(() => {
      const pause = calls.find((call) => call.url.endsWith('/relation-rule/rlr_active/pause'));
      expect(pause?.body).toEqual({ remove_edges: true });
    });
    expect(await screen.findByText('Rule paused, 7 edges removed.')).toBeTruthy();
  });

  it('deletes a rule only after the confirmation', async () => {
    const calls: Call[] = [];
    render('/merchandising/rules', calls);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Suits complete-the-look' }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Suits complete-the-look?' });
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete rule' }));
    await waitFor(() => {
      expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
    });
  });

  it('hides the write actions from a read-only member', async () => {
    render('/merchandising/rules', [], ['merchandising:read']);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Suits complete-the-look' }),
    );
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Activate' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create rule' })).toBeNull();
  });
});

describe('merchandising jobs (F11 §12.4 View runs)', () => {
  it('lists the jobs, opens one and cancels it while queued', async () => {
    const calls: Call[] = [];
    render('/merchandising/rules?tab=jobs', calls);
    const table = await screen.findByRole('table', { name: 'Jobs' });
    expect(within(table).getAllByText('Rule run')).toHaveLength(2);
    expect(within(table).getByText('Queued')).toBeTruthy();
    await userEvent.click(within(table).getByRole('button', { name: 'Open job mjr_q' }));
    const panel = await screen.findByRole('dialog', { name: 'Job run' });
    expect(await within(panel).findByText('Whole catalogue')).toBeTruthy();
    await userEvent.click(within(panel).getByRole('button', { name: 'Cancel job' }));
    const confirm = await screen.findByRole('dialog', { name: 'Cancel this job?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel job' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith('/merchandising-job/mjr_q/cancel'))).toBe(true);
    });
  });
});

describe('rule builder validation', () => {
  it('refuses more than 10 conditions', () => {
    const draft = {
      ...emptyRuleDraft(),
      name: 'Too many',
      conditions: Array.from({ length: 11 }, () => emptyCondition('same_brand')),
    };
    const issues = draftIssues(draft);
    expect(issues.map((issue) => issue.message.key)).toContain(
      'merch.rules.builder.issue.too_many_conditions',
    );
    expect(issues[0]?.params).toEqual({ max: 10, extra: 1 });
    expect(draftIssues({ ...draft, conditions: draft.conditions.slice(0, 10) })).toEqual([]);
  });

  it('checks weights in weighted mode and the price ratio range', () => {
    const base = { ...emptyRuleDraft(), name: 'Weighted', match_mode: 'weighted' as const };
    const heavy = { ...emptyCondition('same_brand'), weight: '1.5' };
    const inverted = { ...emptyCondition('price_ratio'), min: '2', max: '1' };
    const keys = draftIssues({ ...base, conditions: [heavy, inverted] }).map(
      (issue) => issue.message.key,
    );
    expect(keys).toContain('merch.rules.builder.issue.weight');
    expect(keys).toContain('merch.rules.builder.issue.ratio');
  });

  it('turns the add menu off at 10 conditions and lists the problems on save', async () => {
    const calls: Call[] = [];
    render('/merchandising/rules/new', calls);
    const conditions = await screen.findByRole('region', { name: 'Matching conditions' });
    for (let count = 1; count < 10; count += 1) {
      await userEvent.click(within(conditions).getByRole('button', { name: 'Add condition' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Same brand' }));
    }
    expect(within(conditions).getByText('10 of 10 conditions')).toBeTruthy();
    expect(within(conditions).getByRole('button', { name: 'Add condition' })).toBeDisabled();
    expect(within(conditions).getByText('A rule has at most 10 conditions.')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Fix these before saving')).toBeTruthy();
    expect(screen.getByText('Enter a name.')).toBeTruthy();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows weights in weighted mode and the same-leaf warning when the guard is off', async () => {
    render('/merchandising/rules/new', []);
    const conditions = await screen.findByRole('region', { name: 'Matching conditions' });
    expect(within(conditions).queryByLabelText('Weight (0–1)')).toBeNull();
    await userEvent.click(within(conditions).getByRole('radio', { name: 'Weighted score' }));
    expect(within(conditions).getByLabelText('Weight (0–1)')).toBeTruthy();
    await userEvent.click(
      within(conditions).getByRole('switch', {
        name: 'Allow targets from the same leaf category as the source',
      }),
    );
    expect(
      within(conditions).getByText(/may link products of the same leaf category/),
    ).toBeTruthy();
  });

  it('creates a draft with the contract body', async () => {
    const calls: Call[] = [];
    const { router } = render('/merchandising/rules/new', calls);
    await userEvent.type(await screen.findByLabelText('Name'), 'Suits to ties');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`${BASE}/merchandising/rules/rlr_new`);
    });
    const create = calls.find((call) => call.method === 'POST');
    expect(create?.body).toMatchObject({
      name: 'Suits to ties',
      relation_type: 'complementary',
      match_mode: 'all_required',
      match_conditions: [{ kind: 'not_same_leaf_category', required: true }],
      ranking: { order_by: [{ key: 'match_score', dir: 'desc' }] },
      max_targets_per_source: 12,
      source_selector: { field: 'is_published', op: 'eq', value: true },
    });
  });
});

describe('rule preview', () => {
  it('shows the counts, the targets with score and the per-condition results', async () => {
    const calls: Call[] = [];
    render('/merchandising/rules/rlr_draft', calls);
    const section = await screen.findByRole('region', { name: 'Preview' });
    await userEvent.click(within(section).getByRole('button', { name: 'Preview' }));
    const sample = await within(section).findByRole('region', { name: 'Source: Navy suit' });
    expect(within(section).getByText('42')).toBeTruthy();
    expect(within(section).getByText('504')).toBeTruthy();
    expect(within(sample).getByText('Silk tie')).toBeTruthy();
    expect(within(sample).getByText('80%')).toBeTruthy();
    expect(
      within(sample).getByLabelText('Different leaf category: matches (required)'),
    ).toBeTruthy();
    expect(within(sample).getByLabelText('Same brand: does not match')).toBeTruthy();
    const preview = calls.find((call) => call.url.endsWith('/relation-rule/preview'));
    expect(preview?.body).toMatchObject({ name: 'Suits complete-the-look', sample_size: 5 });
  });
});
