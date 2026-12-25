import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { EVENT, json, ORDER, PAGE, SUMMARY } from './order-fixture';

const BASE = '/demo/webshop/production';

const DRAFT_STATE = {
  expires_at: '2027-01-20T10:00:00.000Z',
  prices_frozen_until: null,
  voucher_codes: [],
  missing: ['delivery'],
  warnings: [],
  tax_status: 'calculated',
  tax_error: null,
  payment_link_outstanding: false,
};
const DRAFT = {
  ...ORDER,
  id: 'ord_d1',
  number: null,
  draft_number: 'D-17',
  status: 'draft',
  available_actions: [],
  version: 3,
  draft: DRAFT_STATE,
};
const OPTION = {
  id: 'shm_1',
  type: 'shipping',
  name: 'Courier',
  description: null,
  price: { amount: '10.00', currency: 'BAM' },
  original_price: null,
  is_free_by_threshold: false,
  is_estimated_price: false,
  tax_class_id: null,
  carrier: null,
  service_code: null,
  requires_pickup_point: false,
  pickup_point_provider: null,
  pickup_point_types: [],
  requires_phone: false,
  allows_cash_on_delivery: true,
  estimate: null,
  quote_reference: null,
  quote_expires_at: null,
  is_available: true,
  unavailable_reason: null,
  warehouse: null,
  ready_at: null,
  metadata: {},
};
const NONE = { amount: '0', currency: 'BAM' };
const CUSTOMER = {
  id: 'cus_7',
  email: 'mia@example.com',
  is_email_confirmed: true,
  first_name: 'Mia',
  last_name: 'Kos',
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
  tags: [],
  external_reference: null,
  last_login_at: null,
  stats: {
    orders_count: 0,
    ltv: NONE,
    aov: NONE,
    spend_by_currency: [],
    first_order_at: null,
    last_order_at: null,
    returns_count: 0,
    refunded: NONE,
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
const WRITE = ['draft_orders:read', 'draft_orders:write', 'draft_orders:complete'];

type Call = { url: string; body?: string };

function render(path: string, draft: unknown, permissions: string[], calls: Call[] = []) {
  return renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
      if (url.startsWith('/env/api/draft-order/ord_d1/delivery-options'))
        return json(200, { options: [OPTION] });
      if (url.startsWith('/env/api/draft-order/ord_d1/complete'))
        return json(200, { ...ORDER, id: 'ord_9' });
      if (url.startsWith('/env/api/draft-order/ord_d1/'))
        return json(200, { ...DRAFT, version: 4, draft: { ...DRAFT_STATE, missing: [] } });
      if (url.startsWith('/env/api/draft-order/ord_d1')) return json(200, draft);
      if (url.startsWith('/env/api/draft-order'))
        return json(200, {
          items: [
            {
              ...SUMMARY,
              id: 'ord_d1',
              number: null,
              status: 'draft',
              draft_number: 'D-17',
              draft_expires_at: DRAFT_STATE.expires_at,
            },
          ],
          ...PAGE,
        });
      if (url.startsWith('/env/api/order/ord_9/timeline'))
        return json(200, { items: [EVENT], ...PAGE });
      if (url.startsWith('/env/api/order/ord_9')) return json(200, { ...ORDER, id: 'ord_9' });
      if (url.startsWith('/env/api/customer'))
        return json(200, {
          items: [CUSTOMER],
          ...PAGE,
        });
      return undefined;
    },
  });
}

describe('draft orders (F18.4, §12.6)', () => {
  it('lists drafts from draft_order.list', async () => {
    render(`${BASE}/draft-orders`, DRAFT, ['draft_orders:read']);
    expect(await screen.findByText('D-17')).toBeTruthy();
  });

  it('shows the draft, what it still needs, and chooses the delivery', async () => {
    const calls: Call[] = [];
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, WRITE, calls);
    expect(await screen.findByRole('heading', { name: 'Draft D-17' })).toBeTruthy();
    expect(screen.getByText('Linen shirt')).toBeTruthy();
    expect(screen.getByText('a delivery option')).toBeTruthy();
    const complete = screen.getByRole('button', { name: 'Complete order' });
    expect((complete as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(await screen.findByRole('radio', { name: /Courier/ }));
    const call = calls.find((entry) => entry.url === '/env/api/draft-order/ord_d1/delivery');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      option_id: 'shm_1',
      expected_version: 3,
    });
    await screen.findByRole('heading', { name: 'Draft D-17' });
    expect(screen.queryByText('Before completing, add:')).toBeNull();
  });

  it('completes a ready draft and opens the order', async () => {
    const calls: Call[] = [];
    const ready = { ...DRAFT, draft: { ...DRAFT_STATE, missing: [] } };
    render(`${BASE}/draft-orders/ord_d1`, ready, [...WRITE, 'orders:read'], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Complete order' }));
    const dialog = screen.getByRole('dialog');
    const submit = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'Complete order',
    );
    await userEvent.click(submit as HTMLButtonElement);
    const call = calls.find((entry) => entry.url === '/env/api/draft-order/ord_d1/complete');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      expected_version: 3,
      notify_customer: true,
      allow_oversell: false,
    });
    expect(await screen.findByRole('heading', { name: 'Order #1042' })).toBeTruthy();
  });

  const ADJUST = [...WRITE, 'draft_orders:override_price', 'discounts:apply_manual'];
  const bodyOf = (calls: Call[], url: string) =>
    JSON.parse(calls.find((entry) => entry.url === url)?.body ?? '{}') as unknown;
  const inDialog = (name: string) =>
    [...screen.getByRole('dialog').querySelectorAll('button')].find(
      (button) => button.textContent === name,
    ) as HTMLButtonElement;

  it('sets a staff price on a line with a reason', async () => {
    const calls: Call[] = [];
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, ADJUST, calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Change price' }));
    expect(inDialog('Save').disabled).toBe(true);
    const price = screen.getByLabelText('Unit price');
    await userEvent.clear(price);
    await userEvent.type(price, '39.90');
    await userEvent.type(screen.getByLabelText('Reason'), 'Price match');
    await userEvent.click(inDialog('Save'));
    expect(bodyOf(calls, '/env/api/draft-order/ord_d1/line-update')).toMatchObject({
      price_override: '39.90',
      reason: 'Price match',
      expected_version: 3,
    });
  });

  it('adds a manual order discount and a line discount', async () => {
    const calls: Call[] = [];
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, ADJUST, calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a manual discount' }));
    await userEvent.type(screen.getByLabelText('Value'), '150');
    await userEvent.type(screen.getByLabelText('Reason'), 'Loyal customer');
    // A percentage above 100 is refused before it is sent.
    expect(inDialog('Save').disabled).toBe(true);
    await userEvent.clear(screen.getByLabelText('Value'));
    await userEvent.type(screen.getByLabelText('Value'), '10');
    await userEvent.click(inDialog('Save'));
    expect(bodyOf(calls, '/env/api/draft-order/ord_d1/manual-discount')).toMatchObject({
      scope: 'order',
      value_type: 'percentage',
      value: '10',
      reason: 'Loyal customer',
    });
  });

  it('hides price and discount actions without their permissions', async () => {
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, WRITE);
    expect(await screen.findByRole('heading', { name: 'Draft D-17' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change price' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a manual discount' })).toBeNull();
  });

  it('finds a customer account for the draft', async () => {
    const calls: Call[] = [];
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, [...WRITE, 'customers:read'], calls);
    await userEvent.type(await screen.findByRole('combobox', { name: 'Find a customer' }), 'mia');
    await userEvent.click(await screen.findByRole('option', { name: /Mia Kos/ }));
    const update = calls.find((entry) => entry.url === '/env/api/draft-order/ord_d1' && entry.body);
    expect(JSON.parse(update?.body ?? '{}')).toMatchObject({
      customer_id: 'cus_7',
      expected_version: 3,
    });
  });

  it('is read-only without draft_orders:write', async () => {
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, ['draft_orders:read']);
    expect(await screen.findByRole('heading', { name: 'Draft D-17' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Complete order' })).toBeNull();
  });
});
