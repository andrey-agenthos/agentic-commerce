import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fromOpeningHours, parseIntervals, toOpeningHours } from '../src/features/warehouses';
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

const WAREHOUSE = {
  id: 'wh_1',
  name: 'Banja Luka main',
  slug: 'banja-luka-main',
  description: null,
  address: {
    street_address_1: 'Kralja Petra I 12',
    city: 'Banja Luka',
    postal_code: '78000',
    country: 'BA',
  },
  country: 'BA',
  country_area: null,
  postal_code: '78000',
  latitude: null,
  longitude: null,
  email: null,
  phone: null,
  is_active: true,
  is_private: false,
  is_shipping_enabled: true,
  click_and_collect_option: 'local_stock',
  pickup_instructions: null,
  pickup_ready_minutes: 120,
  pickup_hold_days: 7,
  opening_hours: { regular: { mon: [{ open: '09:00', close: '17:00' }] } },
  timezone: 'Europe/Sarajevo',
  fulfillment_cutoff_time: null,
  processing_days: 1,
  business_days: [1, 2, 3, 4, 5],
  holidays: [{ date: '2026-12-25', name: 'Christmas Day' }],
  external_reference: null,
  translations: [],
  readiness: { warnings: [] },
  stock_summary: { sku_count: 0, units_on_hand: 0, units_allocated: 0 },
  channels: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  deleted_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const BASE = '/demo/webshop/production';

function render(path: string, permissions: string[]) {
  return renderDashboard(path, {
    permissions,
    handle: (url) => {
      if (url.startsWith('/env/api/warehouse/wh_1')) return json(200, WAREHOUSE);
      if (url.startsWith('/env/api/warehouse')) return json(200, { items: [WAREHOUSE], ...PAGE });
      return undefined;
    },
  });
}

describe('warehouses', () => {
  it('lists warehouses', async () => {
    render(`${BASE}/settings/warehouses`, ['warehouses:read', 'warehouses:write']);
    expect(await screen.findByText('Banja Luka main')).toBeTruthy();
  });

  it('opens a warehouse with its form, hours and holidays', async () => {
    render(`${BASE}/settings/warehouses/wh_1`, ['warehouses:read', 'warehouses:write']);
    expect(await screen.findByRole('heading', { name: 'Banja Luka main' })).toBeTruthy();
    expect(screen.getByDisplayValue('09:00-17:00')).toBeTruthy();
    expect(screen.getByText(/Christmas Day/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeTruthy();
  });

  it('hides the actions and the save button without write permission', async () => {
    render(`${BASE}/settings/warehouses/wh_1`, ['warehouses:read']);
    expect(await screen.findByRole('heading', { name: 'Banja Luka main' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('opens the create form', async () => {
    render(`${BASE}/settings/warehouses/new`, ['warehouses:read', 'warehouses:write']);
    expect(await screen.findByRole('heading', { name: 'New warehouse' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });
});

describe('opening hours text', () => {
  it('parses and formats intervals', () => {
    expect(parseIntervals('09:00-13:00, 14:00-18:00')).toEqual([
      { open: '09:00', close: '13:00' },
      { open: '14:00', close: '18:00' },
    ]);
    expect(parseIntervals('')).toEqual([]);
    expect(parseIntervals('9-5')).toBeUndefined();
  });

  it('keeps exceptions and note when the weekday lines change', () => {
    const lines = { ...fromOpeningHours({}), mon: '09:00-17:00' };
    const hours = toOpeningHours(lines, { note: 'Courtyard', exceptions: [] });
    expect(hours).toEqual({
      note: 'Courtyard',
      exceptions: [],
      regular: { mon: [{ open: '09:00', close: '17:00' }] },
    });
    expect(toOpeningHours({ ...lines, tue: 'bad' }, {})).toBeUndefined();
  });
});
