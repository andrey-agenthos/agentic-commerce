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

const SYNONYM = {
  id: 'syn_1',
  type: 'one_way',
  locale: null,
  terms: null,
  input_terms: ['tegovi'],
  synonyms: ['bucice'],
  is_enabled: true,
  source: 'manual',
  note: null,
  version: 1,
  created_at: '2026-12-24T10:00:00.000Z',
  updated_at: '2026-12-24T10:00:00.000Z',
};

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
      if (path === '/search-analytics/query') {
        return json(200, {
          query: 'tegovi',
          from: '2026-12-23',
          to: '2026-12-24',
          totals: kpis(40, 30),
          days: [
            { date: '2026-12-23', searches: 10, zero_result_searches: 8 },
            { date: '2026-12-24', searches: 30, zero_result_searches: 22 },
          ],
          filters: [
            { key: 'price', searches: 5 },
            { key: 'boja', searches: 2 },
          ],
          rules: [{ id: 'smr_1', name: 'Zimska akcija', searches: 4 }],
          corrected_to: [{ query: 'teg', searches: 3 }],
        });
      }
      if (path === '/search-analytics/browse') {
        return json(200, {
          from: '2026-11-25',
          to: '2026-12-24',
          sample_rate: 0.5,
          contexts: [
            {
              type: 'category',
              id: 'cat_1',
              name: 'Obuća',
              views: 90,
              filtered_views: 30,
              zero_result_views: 4,
              top_filters: [{ key: 'price', searches: 20 }],
            },
            {
              type: 'all',
              id: null,
              name: null,
              views: 12,
              filtered_views: 0,
              zero_result_views: 0,
              top_filters: [],
            },
          ],
          zero_result_filters: [
            {
              type: 'category',
              id: 'cat_1',
              name: 'Obuća',
              filters: [
                { key: 'boja', values: ['Plava', 'Crvena'] },
                { key: 'on_sale', values: ['true'] },
              ],
              views: 4,
              last_seen: '2026-12-20',
            },
          ],
        });
      }
      if (path === '/search-synonym' && init?.method === 'POST') return json(201, SYNONYM);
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

  it('fixes a zero-result query with a synonym without leaving the page (BR-F25-56)', async () => {
    const user = userEvent.setup();
    const sent = render([...READER, 'search_settings:read', 'search_settings:write']);
    await screen.findByRole('table', { name: 'Top queries' });
    await user.click(screen.getByRole('tab', { name: 'Zero results' }));
    const table = await screen.findByRole('table', { name: 'Zero results' });
    await user.click(within(table).getByRole('checkbox', { name: 'Select tegovi' }));
    await user.click(screen.getByRole('button', { name: 'Create synonyms (1)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('tegovi')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Also search for'), 'bucice{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save synonym' }));
    expect(await screen.findByText('Synonyms saved.')).toBeTruthy();
    expect(sent.find((entry) => entry.path === '/search-synonym')?.body).toMatchObject({
      type: 'one_way',
      input_terms: ['tegovi'],
      synonyms: ['bucice'],
    });
    expect(screen.queryByRole('button', { name: /Create synonyms/ })).toBeNull();
    await user.click(within(table).getByRole('button', { name: 'Add redirect' }));
    expect(within(await screen.findByRole('dialog')).getByDisplayValue('tegovi')).toBeTruthy();
  });

  it('opens the details of a query', async () => {
    const user = userEvent.setup();
    const sent = render();
    await screen.findByRole('table', { name: 'Top queries' });
    await user.click(screen.getByRole('button', { name: 'Details of tegovi' }));
    const sheet = await screen.findByRole('dialog', { name: 'Search “tegovi”' });
    const filters = await within(sheet).findByRole('region', { name: 'Filters used' });
    expect(within(filters).getByText('Price')).toBeTruthy();
    expect(within(filters).getByText('boja')).toBeTruthy();
    expect(within(sheet).getByRole('link', { name: 'Zimska akcija' })).toBeTruthy();
    expect(within(sheet).getByText('teg')).toBeTruthy();
    expect(
      within(sheet).getByRole('button', { name: /With results 8, Zero results 22/ }),
    ).toBeTruthy();
    expect(sent.find((entry) => entry.path === '/search-analytics/query')?.body).toEqual({
      days: 30,
      query: 'tegovi',
    });
  });

  it('shows the listings, their filters and the combinations without products', async () => {
    const user = userEvent.setup();
    render();
    await screen.findByRole('table', { name: 'Top queries' });
    await user.click(screen.getByRole('tab', { name: 'Browse' }));
    const listings = await screen.findByRole('table', { name: 'Listings opened' });
    expect(within(listings).getByText('Obuća')).toBeTruthy();
    expect(within(listings).getByText('All products')).toBeTruthy();
    expect(within(listings).getByText('Price (20)')).toBeTruthy();
    const empty = screen.getByRole('table', { name: 'Filter combinations without products' });
    expect(within(empty).getByText('boja: Plava, Crvena · On sale')).toBeTruthy();
    expect(screen.getByText(/^Counted from 50\s?% of the opened listings/)).toBeTruthy();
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

  it('takes fixed dates and a language', async () => {
    const user = userEvent.setup();
    const sent = render();
    await screen.findByRole('table', { name: 'Top queries' });
    await user.click(screen.getByRole('combobox', { name: 'Period' }));
    await user.click(await screen.findByRole('option', { name: 'Custom dates' }));
    await waitFor(() => {
      expect(sent.at(-1)?.body).toMatchObject({ from: '2026-11-25', to: '2026-12-24' });
    });
    expect(screen.getByLabelText('From')).toBeTruthy();
    expect(screen.getByLabelText('To')).toBeTruthy();
  });
});
