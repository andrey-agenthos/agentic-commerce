import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { page } from './products-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const T = '2026-12-20T10:00:00.000Z';

const JOB = {
  id: 'mjr_1',
  job_type: 'copurchase_mining',
  rule_id: null,
  trigger: 'schedule',
  scope: { full: true },
  status: 'failed',
  progress: 0.4,
  stats: {},
  cost: {},
  error: null,
  started_at: T,
  completed_at: T,
  created_at: T,
};

const summary = (id: string, name: string) => ({ id, name, slug: id, status: 'active' });
const HEALTH = {
  products: 40,
  with_complements: 10,
  without_relations: 12,
  unrelated: [{ product: summary('prd_suit', 'Navy suit'), units_30d: 9 }],
  opportunities: [
    {
      source_category: { id: 'cat_suits', name: 'Suits' },
      target_category: { id: 'cat_shirts', name: 'Shirts' },
      lift: '4.2134',
      orders: 80,
      products: 25,
      covered: 3,
    },
  ],
  orders: 120,
};

describe('merchandising overview (F11 §12.9)', () => {
  it('shows relations, suggestions, rules, placements and the latest job runs, with Merchandising tabs', async () => {
    const urls: string[] = [];
    renderDashboard(`${BASE}/merchandising`, {
      permissions: ['merchandising:read', 'merchandising:write'],
      handle: (url) => {
        if (url.startsWith('/env/api/relation?') || url.startsWith('/env/api/relation-rule?')) {
          urls.push(url);
        }
        if (url.startsWith('/env/api/relation?')) {
          return json(200, page([], url.includes('suggested') ? 7 : 120));
        }
        if (url.startsWith('/env/api/relation-rule')) return json(200, page([]));
        if (url.startsWith('/env/api/placement')) return json(200, page([]));
        if (url.startsWith('/env/api/merchandising-health')) return json(200, HEALTH);
        if (url.startsWith('/env/api/merchandising-job')) return json(200, page([JOB]));
        return undefined;
      },
    });
    const tiles = within(await screen.findByRole('list', { name: 'Merchandising' }));
    expect(tiles.getByText('120')).toBeTruthy();
    expect(tiles.getByText('7')).toBeTruthy();
    expect(tiles.getAllByText('0 of 0 active', { exact: false }).length).toBe(2);
    const jobs = within(screen.getByRole('region', { name: 'Latest job runs' }));
    expect(jobs.getByText('Failed')).toBeTruthy();
    expect(urls.some((url) => url.includes('include_total=true'))).toBe(true);
    const tabs = within(await screen.findByRole('tablist', { name: 'Pages of this area' }));
    expect(tabs.getByRole('tab', { name: 'Merchandising & recommendations' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(tabs.getByRole('tab', { name: 'Placements' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create placement' })).toBeTruthy();
    // §12.9 health: coverage, products without relations and opportunities, each with its action.
    const coverage = within(await screen.findByRole('region', { name: 'Coverage' }));
    expect(coverage.getByText(/^25\s?% of active products .* \(10 of 40\)\.$/)).toBeTruthy();
    expect(coverage.getByText(/few orders to learn from yet \(120\)/)).toBeTruthy();
    const unrelated = within(screen.getByRole('region', { name: 'Without related products' }));
    expect(unrelated.getByText('9 sold in 30 days')).toBeTruthy();
    expect(
      unrelated.getByRole('link', { name: 'Add related products to Navy suit' }),
    ).toHaveAttribute('href', `${BASE}/merchandising/relations?product=prd_suit`);
    const opportunities = within(screen.getByRole('region', { name: 'Opportunities' }));
    expect(opportunities.getByText(/Shirts, 4\.2 times .* on 3 of 25 products/)).toBeTruthy();
    const rule = opportunities.getByRole('link', { name: 'Create rule Suits → Shirts' });
    const href = new URL(rule.getAttribute('href') ?? '', 'http://x');
    expect(Object.fromEntries(href.searchParams)).toEqual({
      template: 'category_map',
      source_category: 'cat_suits',
      target_category: 'cat_shirts',
    });
  });
});
