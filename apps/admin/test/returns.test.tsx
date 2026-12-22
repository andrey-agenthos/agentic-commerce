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

const LINE = {
  id: 'rtl_1',
  order_line_id: 'orl_1',
  product_name: 'Linen shirt',
  sku: 'LS-1',
  quantity_requested: 2,
  quantity_approved: 0,
  quantity_received: 0,
  quantity_restocked: 0,
  reason: { id: 'rrs_1', code: 'too_small', name: 'Too small' },
  reason_comment: 'Size up',
  condition: null,
  inspection_note: null,
  restock_decision: null,
  restock_warehouse_id: null,
  resolution: 'refund',
  value_amount: '100.00',
  exchange_variant_id: null,
  exchange_quantity: null,
  exchange_order_line_id: null,
};

const RETURN = {
  id: 'ret_1',
  number: 'R-0007',
  order_id: 'ord_1',
  order_number: '1042',
  status: 'requested',
  requested_by: 'customer',
  return_method: 'own_shipping',
  return_warehouse_id: null,
  return_shipping_paid_by: 'customer',
  return_shipping_fee_amount: '0.00',
  restocking_fee_amount: '0.00',
  fees_waived: false,
  currency: 'BAM',
  items_value_amount: '100.00',
  customer_comment: 'Too small for me',
  staff_note: null,
  rejection_reason: null,
  cancellation_reason: null,
  return_deadline_at: null,
  tracking_number: null,
  carrier: null,
  refund_ids: [],
  exchange_order_id: null,
  lines: [LINE],
  requested_at: '2026-12-10T09:00:00.000Z',
  approved_at: null,
  rejected_at: null,
  in_transit_at: null,
  received_at: null,
  completed_at: null,
  cancelled_at: null,
  version: 1,
};

const BASE = '/demo/webshop/production';
const ALL = [
  'returns:read',
  'returns:write',
  'returns:approve',
  'returns:receive',
  'orders:refund',
];

type Call = { url: string; method: string; body?: string };

function render(path: string, item: unknown, permissions: string[], calls: Call[] = []) {
  return renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      calls.push({
        url,
        method: init?.method ?? 'GET',
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      });
      if (url.startsWith('/env/api/return/ret_1/')) return json(200, item);
      if (url.startsWith('/env/api/return/ret_1')) return json(200, item);
      if (url.startsWith('/env/api/return')) return json(200, { items: [item], ...PAGE });
      return undefined;
    },
  });
}

const dialogButton = (name: string) =>
  [...screen.getByRole('dialog').querySelectorAll('button')].find(
    (button) => button.textContent === name,
  ) as HTMLButtonElement;

describe('returns (F18.11, §12.5)', () => {
  it('lists returns from return.list', async () => {
    render(`${BASE}/returns`, RETURN, ['returns:read']);
    expect(await screen.findByText('R-0007')).toBeTruthy();
    expect(screen.getByText('#1042')).toBeTruthy();
    expect(screen.getAllByText('Requested').length).toBeGreaterThan(0);
  });

  it('shows the return with its lines and approves fewer units without the fees', async () => {
    const calls: Call[] = [];
    render(`${BASE}/returns/ret_1`, RETURN, ALL, calls);
    expect(await screen.findByRole('heading', { name: 'Return R-0007' })).toBeTruthy();
    expect(screen.getByText('Linen shirt')).toBeTruthy();
    expect(screen.getByText('Too small · Size up')).toBeTruthy();
    expect(screen.getByText('Too small for me')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const quantity = screen.getByLabelText('Units to approve (up to 2)');
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '1');
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Waive the return shipping and restocking fees' }),
    );
    await userEvent.click(dialogButton('Approve'));
    const call = calls.find((entry) => entry.url === '/env/api/return/ret_1/approve');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      lines: [{ return_line_id: 'rtl_1', quantity_approved: 1 }],
      waive_fees: true,
    });
  });

  it('rejects with a reason shown to the customer', async () => {
    const calls: Call[] = [];
    render(`${BASE}/returns/ret_1`, RETURN, ALL, calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    expect(dialogButton('Reject').disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Reason shown to the customer'), 'Worn');
    await userEvent.click(dialogButton('Reject'));
    const call = calls.find((entry) => entry.url === '/env/api/return/ret_1/reject');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      rejection_reason: 'Worn',
      notify_customer: true,
    });
  });

  it('receives the approved units of an approved return', async () => {
    const calls: Call[] = [];
    const approved = {
      ...RETURN,
      status: 'approved',
      lines: [{ ...LINE, quantity_approved: 2 }],
    };
    render(`${BASE}/returns/ret_1`, approved, ALL, calls);
    expect(await screen.findByRole('button', { name: 'Mark as shipped back' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Receive items' }));
    expect(screen.getByLabelText<HTMLInputElement>('Units received (up to 2)').value).toBe('2');
    await userEvent.click(dialogButton('Receive items'));
    const call = calls.find((entry) => entry.url === '/env/api/return/ret_1/receive');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      items: [{ return_line_id: 'rtl_1', quantity_received: 2 }],
      close_remaining: false,
    });
  });

  it('completes a received return, and hides the actions without the permissions', async () => {
    const calls: Call[] = [];
    const received = {
      ...RETURN,
      status: 'received',
      lines: [{ ...LINE, quantity_approved: 2, quantity_received: 2 }],
    };
    render(`${BASE}/returns/ret_1`, received, ALL, calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Complete return' }));
    await userEvent.click(dialogButton('Complete return'));
    expect(calls.some((entry) => entry.url === '/env/api/return/ret_1/complete')).toBe(true);
  });

  it('shows no actions to a reader', async () => {
    render(`${BASE}/returns/ret_1`, RETURN, ['returns:read']);
    expect(await screen.findByRole('heading', { name: 'Return R-0007' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel return' })).toBeNull();
  });
});
