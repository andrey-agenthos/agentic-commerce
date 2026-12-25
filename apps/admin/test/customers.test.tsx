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

function render(
  path: string,
  permissions: string[],
  calls: string[] = [],
  extra?: (url: string, init?: RequestInit) => Response | undefined,
) {
  return renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      calls.push(url);
      const handled = extra?.(url, init);
      if (handled) return handled;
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

const ACCOUNT = {
  id: 'sca_1',
  customer_id: 'cus_1',
  currency: 'PLN',
  balance: '66.00',
  status: 'active',
  lifetime_credited: '66.00',
  lifetime_debited: '0.00',
  next_expiry_at: '2027-06-30T23:59:59.000Z',
  last_activity_at: '2026-12-24T10:00:00.000Z',
  version: 3,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-24T10:00:00.000Z',
};

const ENTRY = {
  id: 'sct_1',
  account_id: 'sca_1',
  customer_id: 'cus_1',
  type: 'credit',
  source: 'return_resolution',
  amount: '66.00',
  currency: 'PLN',
  balance_after: '66.00',
  lot_expires_at: null,
  lot_remaining: '66.00',
  lot_allocations: [],
  reverses_transaction_id: null,
  order_id: null,
  checkout_id: null,
  order_refund_id: null,
  order_return_id: null,
  gift_card_id: null,
  reason_code: null,
  note: null,
  customer_visible_note: null,
  actor: null,
  occurred_at: '2026-12-24T10:00:00.000Z',
};

describe('store credit on the customer (F13.19, F13 §12.12)', () => {
  const posted: { url: string; body: unknown }[] = [];
  const credit =
    (status = 'active') =>
    (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url.startsWith('/env/api/store-credit')) {
        posted.push({ url, body: JSON.parse(init.body as string) as unknown });
        return json(200, url.includes('freeze') ? { ...ACCOUNT, status: 'frozen' } : ENTRY);
      }
      if (url.startsWith('/env/api/store-credit-account'))
        return json(200, { items: [{ ...ACCOUNT, status }], ...PAGE });
      if (url.startsWith('/env/api/store-credit-transaction'))
        return json(200, { items: [ENTRY], ...PAGE });
      return undefined;
    };
  const WRITE = ['customers:read', 'customers:write', 'store_credit:read', 'store_credit:write'];

  it('shows the balance per currency with its expiry and history', async () => {
    render(`${BASE}/customers/cus_1`, WRITE, [], credit());
    await userEvent.click(await screen.findByRole('tab', { name: 'Store credit' }));
    const card = await screen.findByRole('region', { name: 'Balance in PLN' });
    expect(card.textContent).toContain('66');
    expect(card.textContent).toContain('Earliest credit expires');
    await userEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByText('Return')).toBeTruthy();
  });

  it('adds credit and freezes an account', async () => {
    posted.length = 0;
    render(`${BASE}/customers/cus_1`, WRITE, [], credit());
    await userEvent.click(await screen.findByRole('tab', { name: 'Store credit' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add credit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add store credit' });
    const amount = within(dialog).getByLabelText('Amount');
    await userEvent.type(amount, 'abc');
    expect(within(dialog).getByText('Enter an amount like 25 or 25.50.')).toBeTruthy();
    await userEvent.clear(amount);
    await userEvent.type(amount, '25.50');
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'apology');
    await userEvent.click(within(dialog).getByRole('switch', { name: 'No expiry' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add credit' }));
    await waitFor(() => {
      expect(posted[0]?.body).toMatchObject({
        customer_id: 'cus_1',
        currency: 'PLN',
        amount: '25.50',
        reason_code: 'apology',
        expires_at: null,
        notify_customer: false,
      });
    });

    await userEvent.click(await screen.findByRole('button', { name: 'Freeze' }));
    const freeze = await screen.findByRole('dialog', { name: 'Freeze PLN store credit' });
    await userEvent.type(within(freeze).getByLabelText('Reason'), 'fraud review');
    await userEvent.click(within(freeze).getByRole('button', { name: 'Freeze' }));
    await waitFor(() => {
      expect(posted.at(-1)).toMatchObject({
        url: '/env/api/store-credit-account/sca_1/freeze',
        body: { reason: 'fraud review' },
      });
    });
  });

  it('shows a frozen account and only reads without write permission', async () => {
    render(
      `${BASE}/customers/cus_1`,
      ['customers:read', 'store_credit:read'],
      [],
      credit('frozen'),
    );
    await userEvent.click(await screen.findByRole('tab', { name: 'Store credit' }));
    expect(await screen.findByText('Frozen')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add credit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Adjust' })).toBeNull();
    expect(screen.getByRole('button', { name: 'History' })).toBeTruthy();
  });

  it('has no store credit tab without the permission', async () => {
    render(`${BASE}/customers/cus_1`, ['customers:read']);
    expect(await screen.findByRole('heading', { name: 'Anna Kowalska' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Store credit' })).toBeNull();
  });
});
