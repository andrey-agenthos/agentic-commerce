import { parsePredicate } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { suggestionFilter } from '../src/features/merchandising';
import { allOf } from '../src/shared/list';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/merchandising/suggestions';
const WRITER = ['merchandising:read', 'merchandising:write'];
const summary = (id: string, name: string) => ({ id, name, slug: id, status: 'active' });

function suggestion(id: string, target: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    source_product: summary('prd_suit', 'Navy suit'),
    source_variant_id: null,
    target_product: summary(`prd_${target}`, target),
    target_variant_id: null,
    relation_type: 'frequently_bought_together',
    origin: 'algorithm',
    origin_detail: 'copurchase',
    origin_scores: { copurchase: 0.8 },
    status: 'suggested',
    score: '0.8',
    confidence: null,
    sort_order: null,
    is_pinned: false,
    reason_code: null,
    reason_params: {},
    rule_id: null,
    inverse_relation_id: null,
    channel_ids: [],
    valid_from: null,
    valid_until: null,
    suggested_quantity: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    rejection_reason_code: null,
    conflict: false,
    conflicts: [],
    performance_factor: '1',
    version: 1,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    ...extra,
  };
}

const EVIDENCE = {
  copurchase: {
    signal: 'co_purchase',
    level: 'product',
    antecedent_id: 'prd_suit',
    consequent_id: 'prd_tie',
    window_days: 365,
    pair_count: '120.0000',
    pair_count_raw: 120,
    antecedent_count: '400.0000',
    consequent_count: '900.0000',
    total_count: '10000.0000',
    support: '0.01200000',
    confidence: '0.300000',
    lift: '3.3333',
    score: '0.520000',
    seasonal_factor: null,
    substitution_index: null,
    classification: 'complement',
    computed_at: '2026-12-01T10:00:00.000Z',
  },
  coview: null,
  cocart: null,
  view_then_buy: null,
  classification: 'complement',
  rules_matching: ['rlr_1'],
  embedding_cosine: null,
  llm: null,
};

type Call = { method: string; path: string; url: string; body: unknown };

function render(items: unknown[], permissions = WRITER) {
  const calls: Call[] = [];
  let filterCalls = 0;
  renderDashboard(PATH, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      const path = url.slice('/env/api'.length).split('?')[0] ?? '';
      calls.push({ method, path, url, body });
      if (path === '/relation' && method === 'GET') {
        return json(200, {
          items,
          total_count: items.length,
          page_info: {
            has_next_page: false,
            has_previous_page: false,
            start_cursor: null,
            end_cursor: null,
          },
        });
      }
      if (path.endsWith('/approve') || path.endsWith('/reject')) {
        // By filter, two calls: the first leaves some.
        if ((body as { filter?: unknown }).filter !== undefined) {
          filterCalls += 1;
          return json(200, {
            results: [{ id: `rel_f${String(filterCalls)}`, relation: null, error: null }],
            remaining: filterCalls === 1 ? 1 : 0,
          });
        }
        const ids = (body as { ids: string[] }).ids;
        return json(200, {
          results: ids.map((id) => ({ id, relation: null, error: null })),
          remaining: 0,
        });
      }
      if (path === '/relation-review-stats') {
        return json(200, {
          sources: [{ origin_detail: 'copurchase', suggested: 2, approved: 3, rejected: 1 }],
          held_buckets: 1,
        });
      }
      if (path === '/relation-evidence') return json(200, EVIDENCE);
      if (method === 'PATCH') return json(200, { ...(items[0] as object), ...(body as object) });
      return undefined;
    },
  });
  return calls;
}

describe('suggestions inbox (F11.12, §12.3)', () => {
  it('filters each tab to the suggested links of its source', () => {
    expect(suggestionFilter({})).toEqual({ status: { eq: 'suggested' } });
    expect(suggestionFilter({ source: 'coview', min_score: 0.5 })).toEqual({
      status: { eq: 'suggested' },
      origin_detail: { eq: 'coview' },
      score: { gte: 0.5 },
    });
    expect(suggestionFilter({ source: 'rules', type: 'accessory' })).toEqual({
      status: { eq: 'suggested' },
      origin: { eq: 'rule' },
      relation_type: { eq: 'accessory' },
    });
  });

  it('sends several conditions in a form the API accepts', () => {
    const conditions = suggestionFilter({ source: 'rules', min_score: 0.5 });
    expect(allOf(conditions)).toEqual({
      and: [{ status: { eq: 'suggested' } }, { origin: { eq: 'rule' } }, { score: { gte: 0.5 } }],
    });
    expect(() => parsePredicate(allOf(conditions))).not.toThrow();
    expect(allOf({ status: { eq: 'draft' } })).toEqual({ status: { eq: 'draft' } });
    expect(allOf({})).toBeUndefined();
  });

  it('approves the selected suggestions in one call', async () => {
    const user = userEvent.setup();
    const calls = render([suggestion('rel_1', 'Silk tie'), suggestion('rel_2', 'Belt')]);
    const table = await screen.findByRole('table', { name: 'Suggestions' });
    expect(within(table).getAllByText('Navy suit')).toHaveLength(2);
    await user.click(within(table).getByRole('checkbox', { name: 'Select Navy suit → Silk tie' }));
    await user.click(within(table).getByRole('checkbox', { name: 'Select Navy suit → Belt' }));
    await user.click(screen.getByRole('button', { name: 'Approve selected' }));
    await waitFor(() => {
      expect(calls.find((call) => call.path.endsWith('/approve'))?.body).toEqual({
        ids: ['rel_1', 'rel_2'],
      });
    });
  });

  it('rejects one suggestion with the chosen reason', async () => {
    const user = userEvent.setup();
    const calls = render([suggestion('rel_1', 'Silk tie')]);
    const table = await screen.findByRole('table', { name: 'Suggestions' });
    await user.click(within(table).getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => {
      expect(calls.find((call) => call.path.endsWith('/reject'))?.body).toMatchObject({
        ids: ['rel_1'],
        rejection_reason_code: 'not_complementary',
      });
    });
  });

  it('asks the list for the co-view tab', async () => {
    const user = userEvent.setup();
    const calls = render([]);
    await screen.findByText('No suggestions to review');
    await user.click(screen.getByRole('tab', { name: 'Co-view (alternatives)' }));
    await waitFor(() => {
      expect(
        calls.some((call) =>
          decodeURIComponent(call.url).includes('"origin_detail":{"eq":"coview"}'),
        ),
      ).toBe(true);
    });
  });

  it('shows no actions without merchandising:write', async () => {
    render([suggestion('rel_1', 'Silk tie')], ['merchandising:read']);
    const table = await screen.findByRole('table', { name: 'Suggestions' });
    expect(within(table).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(table).queryByRole('checkbox')).toBeNull();
  });

  it('asks for conflicts of any status, and for categories and recent suggestions', () => {
    expect(suggestionFilter({ source: 'conflicts' })).toEqual({ conflict: { eq: true } });
    const filter = suggestionFilter(
      { source_category: 'cat_a', target_category: 'cat_b', days: 7 },
      new Date('2026-12-20T15:30:00'),
    );
    expect(filter).toEqual({
      status: { eq: 'suggested' },
      source_category_id: { eq: 'cat_a' },
      target_category_id: { eq: 'cat_b' },
      created_at: { gte: new Date('2026-12-13T00:00:00').toISOString() },
    });
  });

  it('approves everything that matches after a confirmation, call by call', async () => {
    const user = userEvent.setup();
    const calls = render([suggestion('rel_1', 'Silk tie')]);
    await screen.findByRole('table', { name: 'Suggestions' });
    await user.click(screen.getByRole('button', { name: 'Approve all 1' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      const approvals = calls.filter((call) => call.path.endsWith('/approve'));
      expect(approvals.map((call) => call.body)).toEqual([
        { filter: { status: { eq: 'suggested' } } },
        { filter: { status: { eq: 'suggested' } } },
      ]);
    });
    expect(await screen.findByText('2 links are live now.')).toBeTruthy();
  });

  it('works from the keyboard on the row in focus and shows the evidence', async () => {
    const user = userEvent.setup();
    const calls = render([suggestion('rel_1', 'Silk tie'), suggestion('rel_2', 'Belt')]);
    const table = await screen.findByRole('table', { name: 'Suggestions' });
    const [first, second] = within(table).getAllByRole('row').slice(1);
    first?.focus();
    await user.keyboard('j');
    expect(document.activeElement).toBe(second);
    await user.keyboard(' ');
    expect(screen.getByText('1 selected')).toBeTruthy();
    await user.keyboard('k');
    expect(document.activeElement).toBe(first);
    await user.keyboard('e');
    const dialog = await screen.findByRole('dialog', { name: 'Navy suit → Silk tie' });
    expect(
      await within(dialog).findByText(/120 orders with both\. 30\s?% of the buyers/),
    ).toBeTruthy();
    expect(within(dialog).getByText('They go together')).toBeTruthy();
    expect(within(dialog).getByText('1 relation rule links the two.')).toBeTruthy();
    await user.keyboard('{Escape}');
    first?.focus();
    await user.keyboard('a');
    await waitFor(() => {
      expect(calls.find((call) => call.path.endsWith('/approve'))?.body).toEqual({
        ids: ['rel_1'],
      });
    });
  });

  it('links a substitute as an alternative when it is rejected', async () => {
    const user = userEvent.setup();
    const calls = render([suggestion('rel_1', 'Silk tie')]);
    const table = await screen.findByRole('table', { name: 'Suggestions' });
    await user.click(within(table).getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: /Reason/ }));
    await user.click(await screen.findByRole('option', { name: /substitute|alternative/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => {
      expect(calls.find((call) => call.path.endsWith('/reject'))?.body).toEqual({
        ids: ['rel_1'],
        rejection_reason_code: 'substitute_not_complement',
        create_alternative: true,
      });
    });
  });

  it('changes the type of a suggestion with its version', async () => {
    const user = userEvent.setup();
    const calls = render([suggestion('rel_1', 'Silk tie')]);
    const table = await screen.findByRole('table', { name: 'Suggestions' });
    await user.click(within(table).getByRole('combobox', { name: 'Type of Navy suit → Silk tie' }));
    await user.click(await screen.findByRole('option', { name: 'Accessories' }));
    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({
        expected_version: 1,
        relation_type: 'accessory',
      });
    });
  });

  it('shows why links conflict, groups by product and says what reviews taught', async () => {
    const user = userEvent.setup();
    render([
      suggestion('rel_1', 'Silk tie', { status: 'active', conflicts: ['substitute'] }),
      suggestion('rel_2', 'Belt'),
    ]);
    const table = await screen.findByRole('table', { name: 'Suggestions' });
    expect(within(table).getByText('Customers buy one instead of the other')).toBeTruthy();
    // A live link can only be rejected.
    expect(within(table).getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    expect(screen.getByText(/Co-purchase: 75\s?% approved of 4/)).toBeTruthy();
    expect(screen.getByText(/New links of 1 category pair wait/)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Group by product' }));
    expect(await screen.findByRole('rowheader', { name: 'Navy suit' })).toBeTruthy();
  });
});
