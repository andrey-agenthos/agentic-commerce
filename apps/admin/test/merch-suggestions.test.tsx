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
    performance_factor: '1',
    version: 1,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    ...extra,
  };
}

type Call = { method: string; path: string; url: string; body: unknown };

function render(items: unknown[], permissions = WRITER) {
  const calls: Call[] = [];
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
        const ids = (body as { ids: string[] }).ids;
        return json(200, {
          results: ids.map((id) => ({ id, relation: null, error: null })),
        });
      }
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
});
