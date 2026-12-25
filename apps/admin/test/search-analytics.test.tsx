import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { json } from './products-fixture';

const PATH = '/demo/webshop/production/analytics/search';
const READER = ['analytics:read'];

const kpis = (searches: number, zero: number) => ({
  searches,
  unique_sessions: Math.round(searches / 2),
  zero_result_searches: zero,
  zero_result_rate: searches === 0 ? null : zero / searches,
  avg_results: searches === 0 ? null : 12,
  redirects: 0,
  ctr: null,
});

const stat = (query: string, searches: number, zero: number, actions: string[]) => ({
  query,
  searches,
  unique_sessions: searches,
  zero_result_searches: zero,
  zero_result_rate: zero / searches,
  avg_results: zero === searches ? 0 : 8,
  ctr: null,
  last_seen: '2026-12-24',
  suggested_actions: actions,
});

function render(permissions = READER) {
  const sent: { path: string; body: unknown }[] = [];
  renderDashboard(PATH, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const path = url.slice('/env/api'.length).split('?')[0] ?? '';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      sent.push({ path, body });
      if (path === '/search-analytics/summary') {
        return json(200, {
          from: '2026-11-25',
          to: '2026-12-24',
          totals: kpis(240, 30),
          previous: kpis(200, 40),
          top_queries: [
            stat('patike', 120, 0, ['create_rule']),
            stat('tegovi', 40, 30, ['add_synonym', 'add_redirect']),
          ],
          zero_result_queries: [stat('tegovi', 40, 30, ['add_synonym', 'add_redirect'])],
          low_ctr_queries: [],
        });
      }
      return undefined;
    },
  });
  return sent;
}

describe('search insights (F22 §12.7)', () => {
  it('shows the totals against the previous period and the top queries', async () => {
    render();
    const table = await screen.findByRole('table', { name: 'Top queries' });
    expect(within(table).getByText('patike')).toBeTruthy();
    const totals = screen.getByRole('list', { name: 'Search insights' });
    expect(within(totals).getByText('240')).toBeTruthy();
    expect(within(totals).getByText('Previous period: 200')).toBeTruthy();
    expect(within(totals).getByText('Counted once result clicks are tracked')).toBeTruthy();
    // Fixing needs search_settings:write.
    expect(within(table).queryByRole('link', { name: 'Create rule' })).toBeNull();
  });

  it('lists zero-result queries with links to fix them', async () => {
    const user = userEvent.setup();
    render([...READER, 'search_settings:read', 'search_settings:write']);
    await screen.findByRole('table', { name: 'Top queries' });
    await user.click(screen.getByRole('tab', { name: 'Zero results' }));
    const table = await screen.findByRole('table', { name: 'Zero results' });
    const synonym = within(table).getByRole('link', { name: 'Add synonym' });
    expect(synonym.getAttribute('href')).toContain('/settings/search');
    expect(synonym.getAttribute('href')).toContain('tab=synonyms');
    expect(synonym.getAttribute('href')).toContain('q=tegovi');
  });

  it('asks for the chosen period and explains the empty low-CTR list', async () => {
    const user = userEvent.setup();
    const sent = render();
    await screen.findByRole('table', { name: 'Top queries' });
    expect(sent.find((entry) => entry.path === '/search-analytics/summary')?.body).toMatchObject({
      days: 30,
    });
    await user.click(screen.getByRole('tab', { name: 'Low CTR' }));
    expect(await screen.findByText(/once result clicks are tracked\./)).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Period' }));
    await user.click(await screen.findByRole('option', { name: 'Last 7 days' }));
    await waitFor(() => {
      expect(sent.some((entry) => (entry.body as { days?: number } | null)?.days === 7)).toBe(true);
    });
  });
});
