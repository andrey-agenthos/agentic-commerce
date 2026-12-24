import { screen, waitFor, within } from '@testing-library/react';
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
    // The list is the only view: no list/grid switch (F10 §12.4).
    expect(screen.queryByRole('tab', { name: 'Grid' })).toBeNull();
  });

  it('opens the stock details on a row click and keeps the search', async () => {
    const lists: string[] = [];
    renderDashboard(`${BASE}/inventory?q=shirt`, {
      permissions: ['inventory:read'],
      handle: (url) => {
        if (url.startsWith('/env/api/stock/stk_1'))
          return json(200, {
            ...STOCK,
            allocations: { count: 1, quantity: 2, quantity_backordered: 0 },
            reservations: { count: 0, quantity: 0 },
          });
        if (url.startsWith('/env/api/stock')) {
          lists.push(url);
          return json(200, { items: [STOCK], ...PAGE });
        }
        return undefined;
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByText('T-shirt'));
    const sheet = await screen.findByRole('dialog', { name: 'TSHIRT-BLK-M · Banja Luka main' });
    await user.click(within(sheet).getByRole('tab', { name: 'Allocations' }));
    expect(within(sheet).getByText('1 allocations holding 2 units (0 backordered).')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('shirt');
    expect(lists.every((url) => url.includes('shirt'))).toBe(true);
  });

  it('says so when the stock row of the link cannot be loaded', async () => {
    renderDashboard(`${BASE}/inventory?item=stk_gone`, {
      permissions: ['inventory:read'],
      handle: (url) => {
        if (url.startsWith('/env/api/stock/stk_gone'))
          return json(404, { errors: [{ code: 'NOT_FOUND', message: 'Not found' }] });
        if (url.startsWith('/env/api/stock')) return json(200, { items: [STOCK], ...PAGE });
        return undefined;
      },
    });
    const sheet = await screen.findByRole('dialog');
    expect(await within(sheet).findByRole('alert', {}, { timeout: 4000 })).toBeTruthy();
  });

  it('offers the adjust action only with inventory:adjust', async () => {
    render(`${BASE}/inventory`, ['inventory:read']);
    expect(await screen.findByText('T-shirt')).toBeTruthy();
    expect(screen.queryByText('Adjust stock')).toBeNull();
  });
});
