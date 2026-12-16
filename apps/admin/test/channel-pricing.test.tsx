import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const RUN = {
  id: 'cpx_1',
  rule_id: 'cpr_1',
  trigger: 'manual',
  dry_run: true,
  status: 'completed',
  rate_used: '0.2372520000',
  rate_effective_from: null,
  variant_ids: null,
  counts: {
    evaluated: 1216,
    updated: 1204,
    unchanged: 0,
    created: 0,
    skipped_locked: 12,
    skipped_margin: 0,
    raised_to_margin: 0,
    flagged_margin: 3,
    skipped_no_source_price: 0,
    skipped_no_target: 0,
    errors: 0,
  },
  diff_asset_id: null,
  has_diff: true,
  errors: [],
  started_at: '2026-12-01T03:00:00.000Z',
  finished_at: '2026-12-01T03:00:02.000Z',
  created_at: '2026-12-01T03:00:00.000Z',
};

const RULE = {
  id: 'cpr_1',
  name: 'PL → EU',
  source_channel_id: 'chn_pl_prod',
  target_channel_id: 'chn_eu',
  source_currency: 'PLN',
  target_currency: 'EUR',
  rate_source: 'exchange_rate',
  fixed_rate: null,
  rate_adjust_percent: '2.0000',
  markup_percent: '5.0000',
  rounding: 'up_to_99',
  custom_ending: null,
  rounding_min_price: '0.0000',
  apply_to_compare_at: true,
  convert_cost: true,
  min_margin_percent: null,
  margin_policy: 'raise_to_min_margin',
  scope: { all: true },
  create_missing_listings: false,
  publish_created_listings: false,
  mode: 'auto_sync',
  sync_on: ['source_price_changed', 'exchange_rate_updated'],
  lock_on_manual_edit: true,
  max_rate_change_guard_percent: '10.0000',
  status: 'paused',
  paused_reason: 'RATE_GUARD',
  current_rate: '0.2615000000',
  last_rate: '0.2326000000',
  last_run_at: '2026-12-01T03:00:02.000Z',
  last_run: RUN,
  lock_count: 1,
  version: 2,
  created_at: '2026-11-30T10:00:00.000Z',
  updated_at: '2026-12-01T03:00:02.000Z',
};

const LOCK = {
  channel_id: 'chn_eu',
  variant_id: 'var_1',
  sku: 'SUIT-42',
  product_id: 'prd_1',
  product_name: 'Wool suit',
  reason: 'manual_edit',
  note: null,
  locked_at: '2026-12-01T03:00:00.000Z',
  locked_by: null,
};

const BASE = '/demo/webshop/production/price-lists/channel-pricing';

function render(path: string, permissions: string[]) {
  const calls: { url: string; body: unknown }[] = [];
  renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (init?.method === 'POST') {
        calls.push({
          url,
          body: JSON.parse(typeof init.body === 'string' ? init.body : '{}') as unknown,
        });
      }
      if (url.startsWith('/env/api/channel-price-rule/cpr_1/resume'))
        return json(200, { rule: { ...RULE, status: 'active', paused_reason: null }, run: RUN });
      if (url.startsWith('/env/api/channel-price-rule/cpr_1/runs'))
        return json(200, { items: [RUN] });
      if (url.startsWith('/env/api/channel-price-rule/preview'))
        return json(200, { items: [], rate: '0.2615000000' });
      if (url.startsWith('/env/api/channel-price-rule/cpr_1')) return json(200, RULE);
      if (url.startsWith('/env/api/channel-price-rule')) return json(200, { items: [RULE] });
      if (url.startsWith('/env/api/channel-price-lock')) return json(200, { items: [LOCK] });
      return undefined;
    },
  });
  return calls;
}

const WRITE = ['price_lists:read', 'price_lists:write', 'products:write'];

describe('channel pricing (F12 §12.10)', () => {
  it('lists the rules with their rate, status and last run', async () => {
    render(BASE, WRITE);
    expect(await screen.findByText('PL → EU')).toBeTruthy();
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.getByText('exchange rate moved')).toBeTruthy();
    expect(screen.getByText('1204 updated · 12 locked · 3 below margin')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create rule' })).toBeTruthy();
  });

  it('shows the rate-guard banner and resumes with the new rate', async () => {
    const calls = render(`${BASE}/cpr_1`, WRITE);
    expect(
      await screen.findByText(
        'Exchange rate moved since the last sync (0.2326000000 → 0.2615000000). Review and resume.',
      ),
    ).toBeTruthy();
    for (const tab of ['Rule', 'Locks', 'Runs'])
      expect(screen.getByRole('tab', { name: tab })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Resume with new rate' }));
    expect(
      await screen.findByText(
        'Run Completed: 1216 evaluated, 1204 updated, 12 locked, 3 below margin.',
      ),
    ).toBeTruthy();
    const resume = calls.find((call) =>
      call.url.startsWith('/env/api/channel-price-rule/cpr_1/resume'),
    );
    expect(resume?.body).toMatchObject({ confirm_rate: true });
  });

  it('shows locks and runs', async () => {
    render(`${BASE}/cpr_1?tab=locks`, WRITE);
    expect(await screen.findByText('SUIT-42')).toBeTruthy();
    expect(screen.getByText('Edited by hand')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unlock selected' })).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Runs' }));
    expect(await screen.findByText('Dry run', { selector: 'span *, span' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Diff' })).toBeTruthy();
  });

  it('is read-only without write permissions', async () => {
    render(`${BASE}/cpr_1`, ['price_lists:read']);
    expect(await screen.findByRole('heading', { name: 'PL → EU' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume with new rate' })).toBeNull();
  });
});
