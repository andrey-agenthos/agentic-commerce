import { screen, waitFor } from '@testing-library/react';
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
  });

  it('offers the adjust action only with inventory:adjust', async () => {
    render(`${BASE}/inventory`, ['inventory:read']);
    expect(await screen.findByText('T-shirt')).toBeTruthy();
    expect(screen.queryByText('Adjust stock')).toBeNull();
  });
});

const GRID = {
  items: [
    {
      variant: {
        id: 'var_1',
        sku: 'TSHIRT-BLK-M',
        name: 'Black M',
        product_id: 'prd_1',
        product_name: 'T-shirt',
        track_inventory: true,
      },
      cells: [
        {
          stock_id: 'stk_1',
          quantity_on_hand: 12,
          quantity_allocated: 2,
          quantity_reserved: 0,
          quantity_available: 10,
          quantity_sellable: 10,
          quantity_incoming: 0,
          reorder_point: null,
          has_backordered: false,
          version: 1,
        },
        null,
      ],
      total_on_hand: 12,
      total_available: 10,
      total_incoming: 0,
    },
  ],
  warehouses: [
    { id: 'wh_1', name: 'Banja Luka main', city: null },
    { id: 'wh_2', name: 'Doboj', city: null },
  ],
  page_info: PAGE.page_info,
  total_count: 1,
  total_count_is_estimate: false,
};

describe('inventory grid', () => {
  it('stages a cell edit and saves it with one adjust call', async () => {
    const bodies: unknown[] = [];
    renderDashboard(`${BASE}/inventory`, {
      permissions: ['inventory:read', 'inventory:adjust'],
      handle: (url, init) => {
        if (url.startsWith('/env/api/stock/grid')) return json(200, GRID);
        if (url.startsWith('/env/api/stock')) return json(200, { items: [STOCK], ...PAGE });
        if (url.startsWith('/env/api/inventory-adjustment-reason'))
          return json(200, {
            items: [
              {
                id: 'iar_1',
                code: 'count_correction',
                name: 'Count correction',
                description: null,
                kind: 'correction',
                direction: 'both',
                requires_note: false,
                captures_unit_cost: false,
                is_system: true,
                is_active: true,
                sort: 1,
                version: 1,
                created_at: '2026-01-01T00:00:00.000Z',
                updated_at: '2026-01-01T00:00:00.000Z',
              },
            ],
            ...PAGE,
          });
        if (url === '/env/api/inventory/adjust') {
          bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
          return json(200, { batch_id: 'bat_1', results: [{ index: 0, stock: STOCK }] });
        }
        return undefined;
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Grid' }));
    await user.click(await screen.findByLabelText('TSHIRT-BLK-M in Banja Luka main: 12 on hand'));
    await user.type(await screen.findByLabelText('Quantity'), '20');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('1 unsaved changes')).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Reason' }));
    await user.click(await screen.findByRole('option', { name: 'Count correction' }));
    await user.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByText('TSHIRT-BLK-M · Banja Luka main: 12 → 20')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0]).toMatchObject({
      on_error: 'reject_failed_rows',
      items: [{ stock_id: 'stk_1', set_quantity: 20, reason_code: 'count_correction' }],
    });
  });

  it('is read-only without inventory:adjust', async () => {
    renderDashboard(`${BASE}/inventory`, {
      permissions: ['inventory:read'],
      handle: (url) => {
        if (url.startsWith('/env/api/stock/grid')) return json(200, GRID);
        if (url.startsWith('/env/api/stock')) return json(200, { items: [STOCK], ...PAGE });
        return undefined;
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Grid' }));
    expect(await screen.findByText('You can view stock but not change it.')).toBeTruthy();
  });
});
