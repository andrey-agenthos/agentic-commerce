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

describe('merchandising overview (F11 §12.9, light)', () => {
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
  });
});
