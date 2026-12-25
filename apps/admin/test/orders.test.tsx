import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { wholeBundleQuantities, workLines } from '../src/features/orders';
import { renderDashboard } from './dashboard-fixture';
import { EVENT, json, ORDER, PAGE, SUMMARY, INVOICE } from './order-fixture';

const BASE = '/demo/webshop/production';

function render(path: string, permissions: string[], calls: { url: string; body?: string }[] = []) {
  return renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
      if (url.startsWith('/env/api/order/ord_1/notes'))
        return json(201, { ...EVENT, type: 'note_added' });
      if (url.startsWith('/env/api/order/ord_1/timeline'))
        return json(200, { items: [EVENT], ...PAGE });
      if (url.startsWith('/env/api/order/ord_1')) return json(200, ORDER);
      if (url.startsWith('/env/api/order')) return json(200, { items: [SUMMARY], ...PAGE });
      return undefined;
    },
  });
}

describe('orders (F18.1)', () => {
  it('lists orders from order.list', async () => {
    render(`${BASE}/orders`, ['orders:read']);
    expect(await screen.findByText('Ana Kovač')).toBeTruthy();
    expect(screen.getAllByText('Unfulfilled').length).toBeGreaterThan(0);
  });

  it('shows the order with its lines, totals and timeline', async () => {
    render(`${BASE}/orders/ord_1`, ['orders:read', 'orders:write']);
    expect(await screen.findByRole('heading', { name: 'Order #1042' })).toBeTruthy();
    expect(screen.getByText('Linen shirt')).toBeTruthy();
    expect(screen.getByText('Ring twice')).toBeTruthy();
    expect(screen.getByText('Sretan rođendan!')).toBeTruthy();
    expect(screen.getByText('PO-77')).toBeTruthy();
    expect(await screen.findByText('Order placed')).toBeTruthy();
  });

  it('adds a note', async () => {
    const calls: { url: string; body?: string }[] = [];
    render(`${BASE}/orders/ord_1`, ['orders:read', 'orders:write'], calls);
    const box = await screen.findByLabelText('Add a note for your team');
    await userEvent.type(box, 'Call first');
    await userEvent.click(screen.getByRole('button', { name: 'Add note' }));
    const note = calls.find((call) => call.url.startsWith('/env/api/order/ord_1/notes'));
    expect(note?.body).toContain('Call first');
  });

  it('hides the note composer without orders:write', async () => {
    render(`${BASE}/orders/ord_1`, ['orders:read']);
    expect(await screen.findByText('Order placed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull();
  });
});

describe('order cancellation (F18.5, §12.8)', () => {
  const cancellable = { ...ORDER, available_actions: ['add_note', 'cancel', 'cancel_items'] };
  function renderCancellable(calls: { url: string; body?: string }[]) {
    return renderDashboard(`${BASE}/orders/ord_1`, {
      permissions: ['orders:read', 'orders:write', 'orders:cancel', 'orders:refund'],
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/order/ord_1/cancel'))
          return json(200, { ...cancellable, status: 'cancelled', available_actions: [] });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, cancellable);
        return undefined;
      },
    });
  }

  it('cancels items with the removed share and the refund choice', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderCancellable(calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel items' }));
    await userEvent.type(screen.getByLabelText('Units to cancel (up to 2)'), '1');
    expect(screen.getByText(/Removed from the order/).textContent).toContain('50');
    await userEvent.click(screen.getByRole('radio', { name: 'Create a refund for review' }));
    const dialog = screen.getByRole('dialog');
    const submit = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'Cancel items',
    );
    await userEvent.click(submit as HTMLButtonElement);
    const call = calls.find((entry) => entry.url.startsWith('/env/api/order/ord_1/cancel-lines'));
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      lines: [{ order_line_id: 'orl_1', quantity: 1 }],
      refund: 'grant',
    });
  });

  it('cancels the order with a reason', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderCancellable(calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel order' }));
    const dialog = screen.getByRole('dialog');
    const submit = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'Cancel order',
    );
    await userEvent.click(submit as HTMLButtonElement);
    const call = calls.find((entry) => entry.url === '/env/api/order/ord_1/cancel');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      reason: 'customer_request',
      refund: 'auto',
    });
  });
});

describe('unpaid orders (F18.14, §12.2 banners)', () => {
  function renderOrder(order: unknown, calls: { url: string; body?: string }[] = []) {
    return renderDashboard(`${BASE}/orders/ord_1`, {
      permissions: ['orders:read', 'orders:write'],
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/order/ord_1/reactivate'))
          return json(200, { ...ORDER, available_actions: ['add_note'] });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, order);
        return undefined;
      },
    });
  }

  it('shows the due date and the reminders sent', async () => {
    const due = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000 + 60_000).toISOString();
    renderOrder({
      ...ORDER,
      payment: { ...ORDER.payment, payment_due_at: due, payment_reminders_sent: 2 },
    });
    expect(await screen.findByText(/Payment due .*2 reminders sent\./)).toBeTruthy();
  });

  it('reactivates an expired order after a late payment', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderOrder(
      {
        ...ORDER,
        status: 'expired',
        expired_at: '2026-12-09T10:15:00.000Z',
        payment: { ...ORDER.payment, charge_status: 'overcharged' },
        available_actions: ['add_note', 'reactivate'],
      },
      calls,
    );
    expect(await screen.findByText(/A payment arrived after the order expired/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reactivate order' }));
    expect(calls.some((call) => call.url === '/env/api/order/ord_1/reactivate')).toBe(true);
  });
});

describe('holds and risk (F18.15, §12.2)', () => {
  function renderHold(
    order: unknown,
    permissions: string[],
    calls: { url: string; body?: string }[],
  ) {
    return renderDashboard(`${BASE}/orders/ord_1`, {
      permissions,
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (
          url.startsWith('/env/api/order/ord_1/place-hold') ||
          url.startsWith('/env/api/order/ord_1/release-hold')
        )
          return json(200, ORDER);
        if (url.startsWith('/env/api/order/ord_1')) return json(200, order);
        return undefined;
      },
    });
  }

  it('puts the order on hold with a note', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderHold(
      { ...ORDER, available_actions: ['add_note', 'hold'] },
      ['orders:read', 'orders:write'],
      calls,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Put on hold' }));
    await userEvent.type(screen.getByLabelText('Note (optional)'), 'Check address');
    const dialog = screen.getByRole('dialog');
    const submit = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'Put on hold',
    );
    await userEvent.click(submit as HTMLButtonElement);
    const call = calls.find((entry) => entry.url === '/env/api/order/ord_1/place-hold');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      reason: 'manual',
      note: 'Check address',
    });
  });

  it('shows the hold and the risk signals, and releases the hold', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderHold(
      {
        ...ORDER,
        is_on_hold: true,
        hold: { reason: 'risk_review', note: null, held_at: null, held_by: null },
        risk: {
          level: 'medium',
          score: '35.00',
          signals: [{ code: 'velocity_email', label: 'x', severity: 'high', source: 'built_in' }],
        },
        available_actions: ['add_note', 'release_hold'],
      },
      ['orders:read', 'orders:write', 'orders:release_hold'],
      calls,
    );
    expect(await screen.findByText(/On hold: Risk review/)).toBeTruthy();
    expect(screen.getByText('Medium risk')).toBeTruthy();
    expect(
      screen.getByText('More than 3 orders from this email address in the last hour.'),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Release hold' }));
    expect(calls.some((call) => call.url === '/env/api/order/ord_1/release-hold')).toBe(true);
  });
});

describe('fulfillment (F18.6, §12.3)', () => {
  const FULFILLMENT = {
    id: 'ful_1',
    order_id: 'ord_1',
    number: '1042-1',
    sequence: 1,
    status: 'waiting_for_approval',
    warehouse: { id: 'wh_1', name: 'Banja Luka' },
    delivery_type: 'shipping',
    source: 'manual',
    lines: [{ order_line_id: 'orl_1', quantity: 1, quantity_returned: 0 }],
    carrier: null,
    tracking_number: null,
    tracking_url: null,
    shipping_method_name: 'Courier',
    pickup_code_hint: null,
    picked_up_by_name: null,
    notify_customer: true,
    stock_exceeded: false,
    approved_at: null,
    fulfilled_at: null,
    shipped_at: null,
    ready_for_pickup_at: null,
    delivered_at: null,
    cancelled_at: null,
    cancel_reason: null,
    external_reference: null,
    created_at: '2026-12-02T10:15:00.000Z',
    version: 1,
  };
  const fulfillable = {
    ...ORDER,
    available_actions: ['add_note', 'fulfill'],
    fulfillments: [FULFILLMENT],
  };
  function renderFulfillable(calls: { url: string; body?: string }[]) {
    return renderDashboard(`${BASE}/orders/ord_1`, {
      permissions: ['orders:read', 'orders:write', 'orders:fulfill'],
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/order/ord_1/fulfill'))
          return json(200, { fulfillments: [FULFILLMENT], order: fulfillable });
        if (url.startsWith('/env/api/fulfillment/ful_1/approve'))
          return json(200, { ...FULFILLMENT, status: 'fulfilled' });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, fulfillable);
        return undefined;
      },
    });
  }

  it('fulfils the chosen units with tracking', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderFulfillable(calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Fulfill items' }));
    const quantity = screen.getByLabelText('Units to fulfill (up to 2)');
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '1');
    await userEvent.type(screen.getByLabelText('Tracking number'), 'RR123456789BA');
    await userEvent.click(screen.getByRole('button', { name: 'Fulfill' }));
    const call = calls.find((entry) => entry.url === '/env/api/order/ord_1/fulfill');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      lines: [{ order_line_id: 'orl_1', quantity: 1 }],
      tracking_number: 'RR123456789BA',
    });
  });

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

  it('asks for the warehouse when no stock is allocated', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderDashboard(`${BASE}/orders/ord_1`, {
      permissions: ['orders:read', 'orders:fulfill', 'warehouses:read'],
      handle: (url, init) => {
        const body = typeof init?.body === 'string' ? init.body : undefined;
        calls.push({ url, ...(body ? { body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/warehouse')) return json(200, { items: [WAREHOUSE], ...PAGE });
        if (url.startsWith('/env/api/order/ord_1/fulfill'))
          return body?.includes('warehouse_id')
            ? json(200, { fulfillments: [FULFILLMENT], order: fulfillable })
            : json(422, {
                errors: [
                  {
                    code: 'REQUIRED',
                    field: 'warehouse_id',
                    message: 'A value is required.',
                    message_key: 'errors.REQUIRED',
                  },
                ],
                request_id: 'req_1',
                documentation_url: 'https://docs.test',
              });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, fulfillable);
        return undefined;
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Fulfill items' }));
    await userEvent.click(screen.getByRole('button', { name: 'Fulfill' }));
    expect(await screen.findByText(/Choose the warehouse they leave from/)).toBeTruthy();
    await userEvent.click(screen.getByRole('combobox', { name: 'Warehouse' }));
    await userEvent.click(await screen.findByRole('option', { name: WAREHOUSE.name }));
    await userEvent.click(screen.getByRole('button', { name: 'Fulfill' }));
    const sent = calls.filter((entry) => entry.url === '/env/api/order/ord_1/fulfill').at(-1);
    expect(JSON.parse(sent?.body ?? '{}')).toMatchObject({ warehouse_id: WAREHOUSE.id });
  });

  it('fulfils a set by its items, together unless staff splits it (BR-F18-41)', async () => {
    const line = ORDER.lines[0] as (typeof ORDER.lines)[number];
    const set = {
      ...fulfillable,
      fulfillments: [],
      lines: [
        { ...line, id: 'orl_set', product_name: 'Home gym set' },
        { ...line, id: 'orl_bench', product_name: 'Bench', bundle_parent_line_id: 'orl_set' },
        { ...line, id: 'orl_bar', product_name: 'Bar', bundle_parent_line_id: 'orl_set' },
      ],
    };
    const calls: { url: string; body?: string }[] = [];
    renderDashboard(`${BASE}/orders/ord_1`, {
      permissions: ['orders:read', 'orders:write', 'orders:fulfill'],
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/order/ord_1/fulfill'))
          return json(200, { fulfillments: [FULFILLMENT], order: set });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, set);
        return undefined;
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Fulfill items' }));
    const dialog = within(screen.getByRole('dialog'));
    // The set itself has no units to fulfil; its items do.
    expect(dialog.getAllByLabelText('Units to fulfill (up to 2)')).toHaveLength(2);
    expect(dialog.getAllByText('In Home gym set')).toHaveLength(2);
    await userEvent.click(
      dialog.getByRole('checkbox', { name: 'Fulfill the items of a set separately' }),
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Fulfill' }));
    const call = calls.find((entry) => entry.url === '/env/api/order/ord_1/fulfill');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      lines: [
        { order_line_id: 'orl_bench', quantity: 2 },
        { order_line_id: 'orl_bar', quantity: 2 },
      ],
      allow_partial_bundle: true,
    });
  });

  it('shows the fulfillment card and approves it', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderFulfillable(calls);
    expect(await screen.findByText('Fulfillment 1042-1')).toBeTruthy();
    expect(screen.getByText('Waiting for approval')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(calls.some((entry) => entry.url === '/env/api/fulfillment/ful_1/approve')).toBe(true);
  });
});

describe('refunds (F18.9, §12.4)', () => {
  const REFUND = {
    id: 'rfd_1',
    order_id: 'ord_1',
    status: 'failed',
    method: 'original_payment',
    currency: 'BAM',
    lines_amount: '50.00',
    shipping_amount: '0.00',
    fees_amount: '0.00',
    adjustment_amount: '0.00',
    amount: '50.00',
    amount_net: '40.65',
    tax_amount: '9.35',
    store_credit_bonus_amount: '0.00',
    is_settlement: false,
    reason: null,
    reason_code: 'return',
    reason_customer_visible: false,
    lines: [],
    transaction_allocations: [],
    gift_card_id: null,
    store_credit_transaction_id: null,
    manual_reference: null,
    notify_customer: true,
    requested_at: null,
    completed_at: null,
    failure_reason: 'declined',
    created_by: null,
    created_at: '2026-12-02T10:15:00.000Z',
    updated_at: '2026-12-02T10:15:00.000Z',
    version: 1,
  };
  const CALCULATION = {
    currency: 'BAM',
    lines: [
      {
        order_line_id: 'orl_1',
        quantity: 1,
        amount: '50.00',
        net: '40.65',
        tax: '9.35',
        is_amount_overridden: false,
        remaining: '50.00',
      },
    ],
    shipping: '0.00',
    fees: '0.00',
    adjustment: '0.00',
    amount: '50.00',
    net: '40.65',
    tax: '9.35',
    store_credit_bonus: '0.00',
    allocations: [
      {
        instrument: { type: 'transaction', transaction_id: 'txn_1', name: 'Visa •4242' },
        amount: '50.00',
        available: '110.00',
      },
    ],
    caps: {
      remaining_refundable: '110.00',
      refundable_shipping: '10.00',
      original_payment_available: '110.00',
    },
    warnings: ['ITEMS_NOT_RETURNED'],
  };
  const paid = {
    ...ORDER,
    status: 'fulfilled',
    lines: ORDER.lines.map((line) => ({ ...line, quantity_fulfilled: 2, quantity_to_fulfill: 0 })),
    payment: {
      ...ORDER.payment,
      charge_status: 'full',
      total_charged: '110.00',
      amount_due: '0.00',
    },
    available_actions: ['add_note', 'refund'],
    refunds: [REFUND],
  };
  function renderPaid(calls: { url: string; body?: string }[], permissions: string[]) {
    return renderDashboard(`${BASE}/orders/ord_1`, {
      permissions,
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/order-refund/calculate')) return json(200, CALCULATION);
        if (url.startsWith('/env/api/order-refund/rfd_1/retry'))
          return json(200, { ...REFUND, status: 'succeeded' });
        if (url === '/env/api/order-refund') return json(201, { ...REFUND, status: 'succeeded' });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, paid);
        return undefined;
      },
    });
  }

  it('previews and refunds fulfilled units to the original payment', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderPaid(calls, ['orders:read', 'orders:refund']);
    await userEvent.click(await screen.findByRole('button', { name: 'Refund' }));
    await userEvent.type(screen.getByLabelText('Units to refund (up to 2)'), '1');
    expect(await screen.findByText(/Visa •4242/)).toBeTruthy();
    expect(screen.getByText('These items have not been returned.')).toBeTruthy();
    const preview = calls.findLast((entry) => entry.url === '/env/api/order-refund/calculate');
    expect(JSON.parse(preview?.body ?? '{}')).toMatchObject({
      order_id: 'ord_1',
      lines: [{ order_line_id: 'orl_1', quantity: 1 }],
      method: 'original_payment',
    });
    await userEvent.click(screen.getByRole('button', { name: /^Refund .*50/ }));
    const created = calls.find((entry) => entry.url === '/env/api/order-refund');
    expect(JSON.parse(created?.body ?? '{}')).toMatchObject({
      lines: [{ order_line_id: 'orl_1', quantity: 1 }],
      reason_code: 'return',
      execute: true,
    });
  });

  it('lists refunds and retries a failed one', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderPaid(calls, ['orders:read', 'orders:refund']);
    expect(await screen.findByText('Refunds')).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(calls.some((entry) => entry.url === '/env/api/order-refund/rfd_1/retry')).toBe(true);
  });

  it('hides refund actions without orders:refund', async () => {
    renderPaid([], ['orders:read']);
    expect(await screen.findByText('Refunds')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull();
  });
});

describe('shipping labels on a fulfillment (F17.10, §12.7)', () => {
  const FULFILLED = {
    id: 'ful_2',
    order_id: 'ord_1',
    number: '1042-1',
    sequence: 1,
    status: 'fulfilled',
    warehouse: { id: 'wh_1', name: 'Banja Luka' },
    delivery_type: 'shipping',
    source: 'manual',
    lines: [{ order_line_id: 'orl_1', quantity: 2, quantity_returned: 0 }],
    carrier: null,
    tracking_number: null,
    tracking_url: null,
    shipping_method_name: 'Courier',
    pickup_code_hint: null,
    picked_up_by_name: null,
    notify_customer: true,
    stock_exceeded: false,
    approved_at: null,
    fulfilled_at: '2026-12-02T10:15:00.000Z',
    shipped_at: null,
    ready_for_pickup_at: null,
    delivered_at: null,
    cancelled_at: null,
    cancel_reason: null,
    external_reference: null,
    created_at: '2026-12-02T10:15:00.000Z',
    version: 1,
  };
  const PARCEL = {
    index: 1,
    tracking_number: '620012345678',
    package_id: null,
    carrier_package_code: null,
    length_mm: null,
    width_mm: null,
    height_mm: null,
    weight_grams: 500,
    billable_weight_grams: null,
    reference: '#1042-1/1',
    items: [{ order_line_id: 'orl_1', quantity: 2 }],
    label_page: 1,
  };
  const LABEL = {
    id: 'lbl_1',
    order_id: 'ord_1',
    fulfillment_id: 'ful_2',
    return_id: null,
    is_return: false,
    carrier_account: { id: 'cra_1', name: 'InPost' },
    carrier: 'inpost',
    service_code: 'courier',
    service_name: 'Kurier',
    status: 'purchased',
    tracking_number: '620012345678',
    tracking_url: null,
    parcels: [PARCEL],
    label_format: 'pdf',
    label_size: 'a6',
    has_label_file: true,
    return_code: null,
    pickup_point: null,
    sender_address: {},
    recipient_address: {},
    recipient_email: null,
    recipient_phone: null,
    declared_value_amount: null,
    insurance_amount: null,
    cod_amount: null,
    cost: { amount: '14.50', currency: 'BAM' },
    cost_breakdown: [],
    rate_reference: null,
    external_shipment_id: 'shp-1',
    idempotency_key: 'k',
    purchased_at: '2026-12-02T10:15:00.000Z',
    voided_at: null,
    void_refund_status: 'not_applicable',
    error: null,
    tracking_status: 'label_created',
    tracking_status_at: null,
    estimated_delivery_on: null,
    delivered_at: null,
    metadata: {},
    version: 1,
    created_at: '2026-12-02T10:15:00.000Z',
    updated_at: '2026-12-02T10:15:00.000Z',
  };
  const QUOTE = {
    carrier_account: { id: 'cra_1', name: 'InPost', carrier: 'inpost' },
    service_code: 'courier',
    service_name: 'Kurier',
    amount: '14.50',
    currency: 'BAM',
    transit_days_min: 1,
    transit_days_max: 2,
    estimated_delivery_on: null,
    rate_reference: 'rate-1',
  };
  const order = {
    ...ORDER,
    status: 'fulfilled',
    available_actions: ['add_note'],
    fulfillments: [FULFILLED],
  };
  function renderLabels(labels: unknown[], calls: { url: string; body?: string }[]) {
    return renderDashboard(`${BASE}/orders/ord_1`, {
      permissions: ['orders:read', 'orders:fulfill', 'shipping:labels'],
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, order);
        if (url.startsWith('/env/api/shipment-label/quote'))
          return json(200, {
            quotes: [QUOTE],
            failures: [],
            parcels: [PARCEL],
            suggested: null,
            customer_paid: { amount: '10.00', currency: 'BAM' },
          });
        if (url.startsWith('/env/api/shipment-label/purchase')) return json(200, LABEL);
        if (url.startsWith('/env/api/shipment-tracking/events')) return json(200, { events: [] });
        if (url.startsWith('/env/api/fulfillment/ful_2/set-tracking'))
          return json(200, { ...FULFILLED, tracking_number: 'BH1' });
        if (url.startsWith('/env/api/shipment-label/lbl_1/void'))
          return json(200, { ...LABEL, status: 'voided' });
        if (url.startsWith('/env/api/shipment-label'))
          return json(200, { items: labels, ...PAGE, total_count: labels.length });
        return undefined;
      },
    });
  }

  it('quotes the services and buys the chosen label', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderLabels([], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Buy shipping label' }));
    expect(await screen.findByText('InPost · Kurier')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /^Buy label for/ }));
    const call = calls.find((entry) => entry.url === '/env/api/shipment-label/purchase');
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      fulfillment_id: 'ful_2',
      carrier_account_id: 'cra_1',
      service_code: 'courier',
      rate_reference: 'rate-1',
      mark_as_shipped: true,
    });
  });

  it('lists a purchased label and voids it after confirmation', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderLabels([LABEL], calls);
    expect(await screen.findByText('Tracking 620012345678')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Buy another label' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Void label' }));
    const dialog = await screen.findByRole('dialog');
    const buttons = Array.from(dialog.querySelectorAll('button')).filter(
      (button) => button.textContent === 'Void label',
    );
    await userEvent.click(buttons[0] as HTMLElement);
    expect(calls.some((entry) => entry.url === '/env/api/shipment-label/lbl_1/void')).toBe(true);
  });

  it('tracks a label over the order page (F17.11)', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderLabels([LABEL], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Track' }));
    expect(await screen.findByText('No tracking updates yet.')).toBeTruthy();
    expect(calls.some((entry) => entry.url.includes('label_id=lbl_1'))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Add tracking number' })).toBeNull();
  });

  it('adds a tracking number to a fulfillment without a label (F17.11)', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderLabels([], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Add tracking number' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Tracking number' }), 'BH1');
    await userEvent.type(screen.getByRole('textbox', { name: 'Carrier' }), 'BH Pošta');
    await userEvent.type(screen.getByLabelText('Tracking page (optional)'), 'bhposta');
    expect(screen.getByText('Enter a full web address, starting with https://.')).toBeTruthy();
    await userEvent.clear(screen.getByLabelText('Tracking page (optional)'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const call = calls.find((entry) => entry.url.endsWith('/set-tracking'));
    expect(JSON.parse(call?.body ?? '{}')).toEqual({
      tracking_number: 'BH1',
      carrier: 'BH Pošta',
      notify_customer: true,
    });
  });
});

describe('create a return from the order (F18.11, §12.5)', () => {
  const returnable = {
    ...ORDER,
    status: 'fulfilled',
    available_actions: ['add_note', 'return'],
  };
  const REASON = {
    id: 'rrs_1',
    code: 'too_small',
    name: 'Too small',
    description: null,
    applies_to: 'both',
    fault: 'customer',
    requires_comment: false,
    requires_photo: false,
    default_restock_decision: 'restock',
    is_customer_selectable: true,
    is_active: true,
    translations: [],
    sort: 0,
    version: 1,
  };

  it('returns delivered units with a reason and opens the new return', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderDashboard(`${BASE}/orders/ord_1`, {
      permissions: ['orders:read', 'returns:read', 'returns:write'],
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, returnable);
        if (url.startsWith('/env/api/return/eligibility'))
          return json(200, {
            lines: [
              {
                order_line_id: 'orl_1',
                returnable_quantity: 2,
                window_ends_at: '2027-01-10T00:00:00.000Z',
                reasons_not_returnable: [],
              },
            ],
          });
        if (url.startsWith('/env/api/return-reason'))
          return json(200, { items: [REASON], ...PAGE });
        if (url === '/env/api/return' && init?.method === 'POST') return json(201, { id: 'ret_9' });
        return undefined;
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Return items' }));
    await userEvent.type(await screen.findByLabelText('Units to return (up to 2)'), '1');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Approve the return now' }));
    const dialog = screen.getByRole('dialog');
    const submit = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'Create return',
    );
    await userEvent.click(submit as HTMLButtonElement);
    const call = calls.find((entry) => entry.url === '/env/api/return' && entry.body);
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      order_id: 'ord_1',
      lines: [{ order_line_id: 'orl_1', quantity: 1, resolution: 'refund' }],
      approve_now: true,
    });
  });
});

describe('returns of a set (BR-F11-24)', () => {
  it('moves the items of a set that only comes back whole together', () => {
    const line = ORDER.lines[0] as (typeof ORDER.lines)[number];
    const order = {
      lines: [
        { ...line, id: 'orl_set', quantity: 2 },
        { ...line, id: 'orl_bench', quantity: 2, bundle_parent_line_id: 'orl_set' },
        { ...line, id: 'orl_plate', quantity: 8, bundle_parent_line_id: 'orl_set' },
        { ...line, id: 'orl_other', quantity: 1 },
      ],
    } as unknown as Parameters<typeof wholeBundleQuantities>[0];
    const [, bench, plate, other] = order.lines as [
      (typeof order.lines)[number],
      (typeof order.lines)[number],
      (typeof order.lines)[number],
      (typeof order.lines)[number],
    ];
    expect(workLines(order).map((entry) => entry.id)).toEqual([
      'orl_bench',
      'orl_plate',
      'orl_other',
    ]);
    expect(wholeBundleQuantities(order, bench, 1)).toEqual({ orl_bench: 1, orl_plate: 4 });
    expect(wholeBundleQuantities(order, plate, 4)).toEqual({ orl_bench: 1, orl_plate: 4 });
    expect(wholeBundleQuantities(order, other, 1)).toEqual({ orl_other: 1 });
  });
});

describe('invoices card (F18.13, §12.2)', () => {
  const CREDIT = {
    ...INVOICE,
    id: 'oin_2',
    kind: 'credit_note',
    number: 'K-2026-0003',
    corrects_invoice_id: 'oin_1',
    available_actions: ['download', 'send'],
  };

  function renderInvoices(
    calls: { url: string; body?: string }[],
    permissions: string[],
    items: object[] = [INVOICE, CREDIT],
  ) {
    return renderDashboard(`${BASE}/orders/ord_1`, {
      permissions,
      handle: (url, init) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        if (url.startsWith('/env/api/order/ord_1/timeline'))
          return json(200, { items: [EVENT], ...PAGE });
        if (url.startsWith('/env/api/order/ord_1')) return json(200, ORDER);
        if (url.startsWith('/env/api/order-invoice/oin_1/send'))
          return json(200, { ...INVOICE, sent_to: 'ana@example.com' });
        if (url.startsWith('/env/api/order-invoice/oin_1/download'))
          return json(422, {
            errors: [
              {
                code: 'ASSET_NOT_DELIVERABLE',
                message: 'The asset cannot be delivered.',
                message_key: 'errors.ASSET_NOT_DELIVERABLE',
              },
            ],
            request_id: 'req_1',
          });
        if (url === '/env/api/order-invoice/oin_1') return json(200, INVOICE);
        if (url.startsWith('/env/api/order-invoice/upload')) return json(201, INVOICE);
        if (url.startsWith('/env/api/order-invoice')) return json(200, { items, ...PAGE });
        return undefined;
      },
    });
  }

  it('lists the invoice with its credit note and sends it to the customer', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderInvoices(calls, ['orders:read', 'orders:write']);
    expect(await screen.findByText('F-2026-0042')).toBeTruthy();
    expect(screen.getByText('K-2026-0003')).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: 'Send' })[0] as HTMLElement);
    expect(screen.getByLabelText<HTMLInputElement>('Email').value).toBe('ana@example.com');
    const dialog = screen.getByRole('dialog');
    const submit = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'Send',
    );
    await userEvent.click(submit as HTMLButtonElement);
    const call = calls.find((entry) => entry.url.startsWith('/env/api/order-invoice/oin_1/send'));
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({ to_email: 'ana@example.com' });
  });

  it('adds an invoice issued elsewhere, by link', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderInvoices(calls, ['orders:read', 'orders:write']);
    await userEvent.click(await screen.findByRole('button', { name: 'Add existing invoice' }));
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
    await userEvent.type(screen.getByLabelText('Number'), 'R-15/2026');
    expect(save.disabled).toBe(true);
    await userEvent.click(screen.getByRole('radio', { name: 'Web link' }));
    await userEvent.type(
      screen.getByLabelText('Link to the document'),
      'https://books.example.com/15.pdf',
    );
    const total = screen.getByLabelText('Total with tax');
    await userEvent.clear(total);
    await userEvent.type(total, '110.00');
    await userEvent.click(save);
    const call = calls.find((entry) => entry.url.startsWith('/env/api/order-invoice/upload'));
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({
      order_id: 'ord_1',
      kind: 'invoice',
      number: 'R-15/2026',
      total_gross_amount: '110.00',
      external_url: 'https://books.example.com/15.pdf',
    });
  });

  it('completes a document the invoice app did not finish', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderInvoices(
      calls,
      ['orders:read', 'orders:write'],
      [
        {
          ...INVOICE,
          number: null,
          status: 'failed',
          provider: 'app',
          error_message: 'timeout',
          has_document: false,
          available_actions: ['retry', 'update'],
        },
      ],
    );
    expect(await screen.findByText('From the invoice app')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Enter manually' }));
    await userEvent.type(screen.getByLabelText('Number'), 'APP-9');
    await userEvent.click(screen.getByRole('radio', { name: 'Web link' }));
    await userEvent.type(screen.getByLabelText('Link to the document'), 'https://app.example/9');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const call = calls.find((entry) => entry.body?.includes('APP-9'));
    expect(call?.url).toBe('/env/api/order-invoice/oin_1');
    expect(JSON.parse(call?.body ?? '{}')).toEqual({
      status: 'issued',
      number: 'APP-9',
      external_url: 'https://app.example/9',
    });
  });

  it('says that a new file is still being checked', async () => {
    renderInvoices([], ['orders:read']);
    const [button] = await screen.findAllByRole('button', { name: 'Download' });
    await userEvent.click(button as HTMLElement);
    expect((await screen.findByRole('alert')).textContent).toContain('not ready yet');
  });

  it('offers only Download without orders:write', async () => {
    renderInvoices([], ['orders:read']);
    expect(await screen.findByText('F-2026-0042')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Download' }).length).toBe(2);
    expect(screen.queryByRole('button', { name: 'Void' })).toBeNull();
  });
});
