import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { EVENT, json, ORDER, PAGE } from './order-fixture';

const BASE = '/demo/webshop/production';
const TOTALS = {
  subtotal: '100.00',
  discount: '0.00',
  shipping: '10.00',
  tax: '18.80',
  total: '110.00',
};

const EDIT = {
  id: 'oed_1',
  order_id: 'ord_1',
  status: 'open',
  base_order_version: 1,
  operations: [],
  reevaluate_discounts: false,
  recompute_shipping: false,
  reason: null,
  notify_customer: true,
  preview: null,
  balance_action: null,
  expires_at: '2026-12-02T12:15:00.000Z',
  committed_at: null,
  created_at: '2026-12-02T10:15:00.000Z',
  updated_at: '2026-12-02T10:15:00.000Z',
};
const PREVIEW = {
  lines: [
    {
      order_line_id: 'orl_1',
      variant_id: 'var_1',
      sku: 'SHIRT-M',
      product_name: 'Linen shirt',
      variant_name: 'M',
      change: 'changed',
      quantity_before: 2,
      quantity_after: 1,
      quantity_locked: 0,
      unit_price_before: '50.00',
      unit_price_after: '50.00',
      total_before: '100.00',
      total_after: '50.00',
      price_overridden: false,
    },
  ],
  totals_before: TOTALS,
  totals_after: { ...TOTALS, subtotal: '50.00', tax: '9.40', total: '60.00' },
  shipping_address_changed: false,
  billing_address_changed: false,
  delivery_changed: false,
  email_changed: false,
  stock_problems: [],
  tax_status: 'calculated',
  balance: '-50.00',
  suggested_balance_action: { type: 'refund', mode: 'auto_refund', amount: '50.00' },
};

type Call = { url: string; body?: string };

describe('edit order mode (F18.10, §12.7)', () => {
  it('opens an edit, lowers a quantity, and commits with a refund for review', async () => {
    const calls: Call[] = [];
    renderDashboard(`${BASE}/orders/ord_1`, {
      permissions: ['orders:read', 'orders:edit'],
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url === '/env/api/order/ord_1/edit') return json(200, EDIT);
        if (url.startsWith('/env/api/order/ord_1'))
          return json(200, { ...ORDER, available_actions: ['edit'] });
        if (url.startsWith('/env/api/order-edit/oed_1/stage'))
          return json(200, { ...EDIT, preview: PREVIEW });
        if (url.startsWith('/env/api/order-edit/oed_1/commit'))
          return json(200, { ...ORDER, edit_id: 'oed_1', refund_id: 'ref_1', payment_link: null });
        if (url.startsWith('/env/api/order-edit/oed_1')) return json(200, EDIT);
        return undefined;
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Edit order' }));
    expect(await screen.findByRole('heading', { name: 'Edit order #1042' })).toBeTruthy();
    const quantity = screen.getByLabelText('Quantity of Linen shirt');
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '1{Enter}');
    const stage = calls.find((entry) => entry.url === '/env/api/order-edit/oed_1/stage');
    expect(JSON.parse(stage?.body ?? '{}')).toMatchObject({
      operations: [{ op: 'update_quantity', order_line_id: 'orl_1', quantity: 1 }],
      replace: true,
    });
    expect(await screen.findByText(/Refund .*50/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Create a refund for review' }));
    const dialog = screen.getByRole('dialog');
    const submit = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'Commit changes',
    );
    await userEvent.click(submit as HTMLButtonElement);
    const commit = calls.find((entry) => entry.url === '/env/api/order-edit/oed_1/commit');
    expect(JSON.parse(commit?.body ?? '{}')).toMatchObject({
      balance_action: { type: 'refund', mode: 'grant_only' },
      notify_customer: true,
    });
  });
});
