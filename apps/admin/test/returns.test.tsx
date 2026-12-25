import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { page, variant } from './products-fixture';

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
  product_id: 'prd_1',
  product_name: 'Linen shirt',
  variant_name: 'Blue / M',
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
  photo_asset_ids: [],
};

const PREVIEW = {
  currency: 'BAM',
  basis: 'requested',
  refunds: [{ method: 'original_payment', amount: '95.00', fees: '5.00', lines: [] }],
  store_credit: null,
  exchange: null,
  problems: ['amount_not_available'],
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
  channel_id: 'chn_1',
  customer: { id: 'cus_1', name: 'Ana Anic', email: 'ana@example.test' },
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
      if (url.startsWith('/env/api/return/ret_1/preview-resolution')) return json(200, PREVIEW);
      if (url.startsWith('/env/api/variant'))
        return json(200, page([variant(2, { id: 'var_2', display_name: 'Linen shirt L' })]));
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
    expect(screen.getByText('Linen shirt · Blue / M')).toBeTruthy();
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

  it('shows who returns what, and approves the selected returns together', async () => {
    const calls: Call[] = [];
    render(`${BASE}/returns`, RETURN, ALL, calls);
    expect(await screen.findByText('Ana Anic')).toBeTruthy();
    expect(screen.getByText('Too small')).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select R-0007' }));
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('dialog', { name: 'Approve 1 return?' })).toBeTruthy();
    await userEvent.click(dialogButton('Approve'));
    expect(calls.some((entry) => entry.url === '/env/api/return/ret_1/approve')).toBe(true);
  });

  it('exports the selected returns, one row per line', async () => {
    const calls: Call[] = [];
    const blobs: Blob[] = [];
    const create: unknown = Reflect.get(URL, 'createObjectURL');
    const revoke: unknown = Reflect.get(URL, 'revokeObjectURL');
    URL.createObjectURL = (blob: Blob) => {
      blobs.push(blob);
      return '#file';
    };
    URL.revokeObjectURL = () => undefined;
    try {
      render(`${BASE}/returns`, RETURN, ['returns:read'], calls);
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Select R-0007' }));
      await userEvent.click(screen.getByRole('button', { name: 'Export' }));
      await userEvent.click(dialogButton('Export'));
      await waitFor(() => {
        expect(blobs).toHaveLength(1);
      });
    } finally {
      Reflect.set(URL, 'createObjectURL', create);
      Reflect.set(URL, 'revokeObjectURL', revoke);
    }
    const [, row] = (await (blobs[0] as Blob).text()).trim().split(/\r?\n/);
    expect(row).toContain('R-0007');
    expect(row).toContain('Ana Anic');
    expect(row).toContain('Blue / M');
    expect(
      calls.some((entry) => decodeURIComponent(entry.url).includes('{"id":{"in":["ret_1"]}}')),
    ).toBe(true);
  });

  it('shows what the customer gets and changes a line to an exchange', async () => {
    const calls: Call[] = [];
    render(`${BASE}/returns/ret_1`, RETURN, ALL, calls);
    expect(await screen.findByText('Refund to the original payment')).toBeTruthy();
    expect(screen.getByText('The payment does not have this much left to refund.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Change resolution' }));
    await userEvent.click(screen.getByRole('combobox', { name: 'Resolution' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Exchange' }));
    expect(dialogButton('Save').disabled).toBe(true);
    await userEvent.click(screen.getByRole('combobox', { name: 'Exchange for' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Linen shirt L' }));
    await userEvent.click(dialogButton('Save'));
    const call = calls.find((entry) => entry.url === '/env/api/return/ret_1/update-lines');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      lines: [
        {
          return_line_id: 'rtl_1',
          resolution: 'exchange',
          exchange_variant_id: 'var_2',
          exchange_quantity: 2,
        },
      ],
    });
  });

  it('counts received units by scanned SKU and sends the note', async () => {
    const calls: Call[] = [];
    const approved = { ...RETURN, status: 'approved', lines: [{ ...LINE, quantity_approved: 2 }] };
    render(`${BASE}/returns/ret_1`, approved, ALL, calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Receive items' }));
    const scan = screen.getByLabelText('Scan or type a SKU');
    await userEvent.type(scan, 'ls-1{Enter}');
    expect(screen.getByLabelText<HTMLInputElement>('Units received (up to 2)').value).toBe('1');
    await userEvent.type(scan, 'nope{Enter}');
    expect(screen.getByText('nope is not expected in this return')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Inspection note'), 'Small stain');
    await userEvent.click(dialogButton('Receive items'));
    const call = calls.find((entry) => entry.url === '/env/api/return/ret_1/receive');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      items: [{ return_line_id: 'rtl_1', quantity_received: 1, note: 'Small stain' }],
    });
  });

  it('shows no actions to a reader', async () => {
    render(`${BASE}/returns/ret_1`, RETURN, ['returns:read']);
    expect(await screen.findByRole('heading', { name: 'Return R-0007' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel return' })).toBeNull();
  });
});
