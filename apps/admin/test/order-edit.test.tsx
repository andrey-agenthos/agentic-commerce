import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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

const STORE = {
  id: 'wh_1',
  type: 'collection_point',
  name: 'Store Banja Luka',
  description: null,
  price: { amount: '0.00', currency: 'BAM' },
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
        if (url.startsWith('/env/api/order-edit/oed_1/delivery-options'))
          return json(200, { options: [STORE] });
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

  const renderEdit = (permissions: string[], calls: Call[], edit: unknown = EDIT) =>
    renderDashboard(`${BASE}/order-edits/oed_1`, {
      permissions: ['orders:read', 'orders:edit', ...permissions],
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order-edit/oed_1/stage'))
          return json(200, { ...EDIT, preview: PREVIEW });
        if (url.startsWith('/env/api/order-edit/oed_1/delivery-options'))
          return json(200, { options: [STORE] });
        if (url.startsWith('/env/api/order-edit/oed_1')) return json(200, edit);
        if (url.startsWith('/env/api/order/ord_1')) return json(200, ORDER);
        return undefined;
      },
    });
  const lastStage = (calls: Call[]) =>
    JSON.parse(
      calls.filter((entry) => entry.url === '/env/api/order-edit/oed_1/stage').at(-1)?.body ?? '{}',
    ) as { operations: unknown[] };
  const inDialog = (name: string) =>
    [...screen.getByRole('dialog').querySelectorAll('button')].find(
      (button) => button.textContent === name,
    ) as HTMLButtonElement;

  it('stages a staff price and a manual order discount', async () => {
    const calls: Call[] = [];
    renderEdit(['draft_orders:override_price', 'discounts:apply_manual'], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Change price' }));
    const price = screen.getByLabelText('Unit price');
    await userEvent.clear(price);
    await userEvent.type(price, '45');
    await userEvent.type(screen.getByLabelText('Reason'), 'Price match');
    await userEvent.click(inDialog('Save'));
    expect(lastStage(calls).operations).toEqual([
      { op: 'override_price', order_line_id: 'orl_1', unit_price: '45', reason: 'Price match' },
    ]);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a manual discount' }));
    await userEvent.type(screen.getByLabelText('Value'), '5');
    await userEvent.type(screen.getByLabelText('Reason'), 'Delay');
    await userEvent.click(inDialog('Save'));
    expect(lastStage(calls).operations).toEqual([
      { op: 'override_price', order_line_id: 'orl_1', unit_price: '45', reason: 'Price match' },
      {
        op: 'add_manual_discount',
        scope: 'order',
        value_type: 'percentage',
        value: '5',
        reason: 'Delay',
      },
    ]);
  });

  it('changes the delivery, and takes the change back', async () => {
    const calls: Call[] = [];
    renderEdit([], calls);
    await userEvent.click(await screen.findByRole('radio', { name: /Store Banja Luka/ }));
    expect(lastStage(calls).operations).toEqual([{ op: 'set_delivery', option_id: 'wh_1' }]);
    // The options are asked for the order as it stands on the screen.
    await vi.waitFor(() => {
      const asked = calls.filter((entry) => entry.url.endsWith('/delivery-options')).at(-1);
      expect(JSON.parse(asked?.body ?? '{}')).toMatchObject({
        operations: [{ op: 'set_delivery', option_id: 'wh_1' }],
      });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(lastStage(calls).operations).toEqual([]);
  });

  it('stages a staff price for the delivery', async () => {
    const calls: Call[] = [];
    renderEdit(['draft_orders:override_price'], calls);
    await userEvent.click(await screen.findByRole('radio', { name: /Store Banja Luka/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Change delivery price' }));
    const dialog = within(screen.getByRole('dialog'));
    const [price, reason] = dialog.getAllByRole('textbox');
    await userEvent.clear(price as HTMLElement);
    await userEvent.type(price as HTMLElement, '4');
    await userEvent.type(reason as HTMLElement, 'Regular');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(lastStage(calls).operations).toEqual([
      { op: 'set_delivery', option_id: 'wh_1', price_override: '4', reason: 'Regular' },
    ]);
    expect(await screen.findByText(/New price .*: Regular/)).toBeTruthy();
  });

  it('stages a new email and keeps the changes of a resumed edit', async () => {
    const calls: Call[] = [];
    const resumed = {
      ...EDIT,
      operations: [
        { op: 'override_price', order_line_id: 'orl_1', unit_price: '45', reason: 'Price match' },
      ],
    };
    renderEdit([], calls, resumed);
    expect(await screen.findByText(/Price match/)).toBeTruthy();
    // Without the permissions there are no price or discount actions.
    expect(screen.queryByRole('button', { name: 'Change price' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a manual discount' })).toBeNull();
    const email = screen.getByLabelText('Email');
    await userEvent.clear(email);
    await userEvent.type(email, 'new@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Use this email' }));
    expect(lastStage(calls).operations).toEqual([
      { op: 'override_price', order_line_id: 'orl_1', unit_price: '45', reason: 'Price match' },
      { op: 'set_customer_email', email: 'new@example.com' },
    ]);
  });
});
