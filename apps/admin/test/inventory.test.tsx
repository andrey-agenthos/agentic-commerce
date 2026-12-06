import { screen } from '@testing-library/react';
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

const STOCK = {
  id: 'stk_1',
  variant: {
    id: 'var_1',
    sku: 'TSHIRT-BLK-M',
    name: 'Black M',
    product_id: 'prd_1',
    product_name: 'T-shirt',
  },
  warehouse: { id: 'wh_1', name: 'Banja Luka main' },
  quantity_on_hand: 12,
  quantity_allocated: 2,
  quantity_reserved: 0,
  quantity_incoming: 0,
  quantity_available: 10,
  quantity_sellable: 10,
  safety_stock: 0,
  low_stock_threshold: null,
  reorder_point: null,
  reorder_quantity: null,
  allow_backorder: null,
  backorder_limit: null,
  quantity_backordered: 0,
  bin_location: 'A-01',
  low_stock_alert_state: 'ok',
  last_counted_at: null,
  last_movement_at: null,
  last_synced_at: null,
  metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const BASE = '/demo/webshop/production';

function render(path: string, permissions: string[]) {
  return renderDashboard(path, {
    permissions,
    handle: (url) => {
      if (url.startsWith('/env/api/stock')) return json(200, { items: [STOCK], ...PAGE });
      return undefined;
    },
  });
}

describe('inventory', () => {
  it('lists stock rows with their quantities', async () => {
    render(`${BASE}/inventory`, ['inventory:read', 'inventory:adjust']);
    expect(await screen.findByText('T-shirt')).toBeTruthy();
    expect(screen.getByText('A-01')).toBeTruthy();
  });

  it('offers the adjust action only with inventory:adjust', async () => {
    render(`${BASE}/inventory`, ['inventory:read']);
    expect(await screen.findByText('T-shirt')).toBeTruthy();
    expect(screen.queryByText('Adjust stock')).toBeNull();
  });
});
