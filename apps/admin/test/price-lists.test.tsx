import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const PAGE = {
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: 1,
  total_count_is_estimate: false,
};

const LIST = {
  id: 'prl_1',
  name: 'Wholesale A',
  code: 'wholesale-a',
  description: null,
  storefront_label: null,
  channel_id: null,
  currency: 'BAM',
  type: 'override',
  adjust_percent: null,
  adjust_basis: 'price',
  adjust_scope: { all: true },
  rounding: 'none',
  tier_quantity_basis: 'variant',
  priority: 10,
  cap_at_base_price: true,
  allow_catalogue_promotions: false,
  promotion_policy: 'exclusive',
  allow_order_discounts: true,
  report_as_discount: false,
  compare_at_mode: 'base_price',
  is_consumer_facing: false,
  valid_from: null,
  valid_until: null,
  status: 'draft',
  effective_state: 'draft',
  entry_count: 1,
  assignment_summary: { customer_groups: 0, customers: 0, channel_audience: null },
  external_reference: null,
  version: 1,
  metadata: {},
  private_metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  assignments: [],
};

const ENTRY = {
  id: '01a00000-0000-7000-8000-000000000001',
  variant_id: 'var_1',
  product_id: null,
  sku: 'SUIT-42',
  product_name: 'Wool suit',
  variant_name: '42',
  min_quantity: 10,
  price_amount: '89.00',
  adjust_percent: null,
  compare_at_amount: null,
  currency: 'BAM',
  base_price: '120.00',
  effective_price: '89.00',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const BASE = '/demo/webshop/production';

function render(path: string, permissions: string[]) {
  const calls: { url: string }[] = [];
  renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (init?.method === 'POST') calls.push({ url });
      if (url.startsWith('/env/api/price-list/prl_1/entries'))
        return json(200, { items: [ENTRY], ...PAGE });
      if (url.startsWith('/env/api/price-list/prl_1/activate'))
        return json(200, { ...LIST, status: 'active', effective_state: 'live' });
      if (url.startsWith('/env/api/price-list/prl_1')) return json(200, LIST);
      if (url.startsWith('/env/api/price-list')) return json(200, { items: [LIST], ...PAGE });
      return undefined;
    },
  });
  return calls;
}

describe('price lists (F12.8)', () => {
  it('lists price lists', async () => {
    render(`${BASE}/price-lists`, ['price_lists:read', 'price_lists:write']);
    expect(await screen.findByText('Wholesale A')).toBeTruthy();
  });

  it('opens a draft list with its actions and tabs, and activates it', async () => {
    const calls = render(`${BASE}/price-lists/prl_1`, ['price_lists:read', 'price_lists:write']);
    expect(await screen.findByRole('heading', { name: 'Wholesale A' })).toBeTruthy();
    for (const tab of ['General', 'Assignments', 'Prices', 'Preview'])
      expect(screen.getByRole('tab', { name: tab })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Activate' }));
    expect(calls.some((call) => call.url.startsWith('/env/api/price-list/prl_1/activate'))).toBe(
      true,
    );
  });

  it('shows the prices with import, export and bulk adjust', async () => {
    render(`${BASE}/price-lists/prl_1?tab=prices`, ['price_lists:read', 'price_lists:write']);
    expect(await screen.findByText('SUIT-42')).toBeTruthy();
    expect(screen.getAllByText('89.00', { selector: 'td' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Import CSV' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Bulk adjust' }));
    expect(await screen.findByRole('dialog', { name: 'Adjust prices' })).toBeTruthy();
  });

  it('warns when nobody receives the list', async () => {
    render(`${BASE}/price-lists/prl_1?tab=assignments`, ['price_lists:read', 'price_lists:write']);
    expect(await screen.findByText('Nobody receives this price list.')).toBeTruthy();
  });

  it('is read-only without price_lists:write', async () => {
    render(`${BASE}/price-lists/prl_1`, ['price_lists:read']);
    expect(await screen.findByRole('heading', { name: 'Wholesale A' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
