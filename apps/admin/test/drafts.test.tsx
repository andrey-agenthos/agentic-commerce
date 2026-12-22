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

  it('is read-only without draft_orders:write', async () => {
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, ['draft_orders:read']);
    expect(await screen.findByRole('heading', { name: 'Draft D-17' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Complete order' })).toBeNull();
  });
});
