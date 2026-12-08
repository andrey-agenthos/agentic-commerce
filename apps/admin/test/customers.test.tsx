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

const MONEY = { amount: '0', currency: null };

const CUSTOMER = {
  id: 'cus_1',
  email: 'anna@example.com',
  is_email_confirmed: true,
  first_name: 'Anna',
  last_name: 'Kowalska',
  phone: null,
  is_phone_confirmed: false,
  locale: null,
  birth_date: null,
  gender: null,
  status: 'active',
  disabled_reason: null,
  is_guest_profile: false,
  source: 'admin',
  signup_channel_id: null,
  customer_type_id: null,
  default_billing_address: null,
  default_shipping_address: null,
  company_name: null,
  vat_id: null,
  vat_id_status: 'unvalidated',
  note: null,
  tags: ['vip'],
  external_reference: null,
  last_login_at: null,
  stats: {
    orders_count: 0,
    ltv: MONEY,
    aov: MONEY,
    spend_by_currency: [],
    first_order_at: null,
    last_order_at: null,
    returns_count: 0,
    refunded: MONEY,
    rfm: { recency: null, frequency: null, monetary: null, segment: null },
    refreshed_at: null,
  },
  merged_into: null,
  deleted_at: null,
  erasure_scheduled_for: null,
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const SCORED = {
  ...CUSTOMER,
  stats: {
    ...CUSTOMER.stats,
    orders_count: 3,
    rfm: { recency: 5, frequency: 3, monetary: 4, segment: 'potential_loyalist' },
    refreshed_at: '2026-12-01T00:00:00.000Z',
  },
};

const BASE = '/demo/webshop/production';

function render(path: string, permissions: string[], calls: string[] = []) {
  return renderDashboard(path, {
    permissions,
    handle: (url) => {
      calls.push(url);
      if (url.startsWith('/env/api/customer/cus_1/stats-recompute')) return json(200, SCORED);
      if (url.startsWith('/env/api/customer/cus_1/addresses'))
        return json(200, { items: [], ...PAGE });
      if (url.startsWith('/env/api/customer/cus_1/notes')) return json(200, { items: [], ...PAGE });
      if (url.startsWith('/env/api/customer/cus_1/timeline'))
        return json(200, { items: [], ...PAGE });
      if (url.startsWith('/env/api/customer/cus_1')) return json(200, CUSTOMER);
      if (url.startsWith('/env/api/customer')) return json(200, { items: [CUSTOMER], ...PAGE });
      return undefined;
    },
  });
}

describe('customers', () => {
  it('lists customers', async () => {
    render(`${BASE}/customers`, ['customers:read', 'customers:write']);
    expect(await screen.findByText('Anna Kowalska')).toBeTruthy();
    expect(screen.getByText('anna@example.com')).toBeTruthy();
  });

  it('opens a customer with the activity tab', async () => {
    render(`${BASE}/customers/cus_1`, ['customers:read', 'customers:write']);
    expect(await screen.findByRole('heading', { name: 'Anna Kowalska' })).toBeTruthy();
    expect(screen.getByText('No notes yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Disable' })).toBeTruthy();
  });

  it('hides the actions without write permission', async () => {
    render(`${BASE}/customers/cus_1`, ['customers:read']);
    expect(await screen.findByRole('heading', { name: 'Anna Kowalska' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Disable' })).toBeNull();
  });

  it('shows the RFM segment and recomputes the stats (F14.6)', async () => {
    const calls: string[] = [];
    render(`${BASE}/customers/cus_1`, ['customers:read', 'customers:write'], calls);
    expect(await screen.findByText('Segment')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Recompute' }));
    expect(calls.some((url) => url.startsWith('/env/api/customer/cus_1/stats-recompute'))).toBe(
      true,
    );
  });

  it('hides the recompute action without write permission', async () => {
    render(`${BASE}/customers/cus_1`, ['customers:read']);
    expect(await screen.findByText('Segment')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Recompute' })).toBeNull();
  });
});
