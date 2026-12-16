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
const NG = { net: '81.30', gross: '100.00' };
const ADDRESS = {
  first_name: 'Ana',
  last_name: 'Kovač',
  company_name: null,
  street_address_1: 'Kralja Petra I 1',
  street_address_2: null,
  city: 'Banja Luka',
  city_area: null,
  postal_code: '78000',
  country: 'BA',
  country_area: null,
  phone: null,
  vat_id: null,
};

const SUMMARY = {
  id: 'ord_1',
  number: '1042',
  status: 'unfulfilled',
  origin: 'checkout',
  placed_at: '2026-12-02T10:15:00.000Z',
  customer: { id: null, name: 'Ana Kovač', email: 'ana@example.com', is_guest: true },
  channel: { id: 'chn_1', code: 'BA', slug: 'ba', color: null },
  charge_status: 'none',
  authorize_status: 'none',
  refund_status: 'none',
  shipment_status: 'none',
  total: { amount: '110.00', currency: 'BAM' },
  items_quantity: 2,
  delivery_type: 'shipping',
  shipping_method_name: 'Courier',
  tags: ['vip'],
  risk_level: 'unknown',
  is_on_hold: false,
  is_test: false,
  promised_delivery_max_on: null,
  external_reference: null,
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:15:00.000Z',
  updated_at: '2026-12-02T10:15:00.000Z',
};

const ORDER = {
  id: 'ord_1',
  number: '1042',
  draft_number: null,
  status: 'unfulfilled',
  origin: 'checkout',
  reissue_reason: null,
  original_order_id: null,
  channel: { id: 'chn_1', slug: 'ba', code: 'BA', currency: 'BAM', color: null },
  customer: {
    id: null,
    email: 'ana@example.com',
    first_name: 'Ana',
    last_name: 'Kovač',
    is_guest: true,
  },
  customer_email: 'ana@example.com',
  customer_phone: null,
  customer_locale: 'bs',
  customer_note: 'Ring twice',
  billing_address: ADDRESS,
  shipping_address: ADDRESS,
  requires_shipping: true,
  currency: 'BAM',
  prices_entered_with_tax: true,
  display_gross_prices: true,
  lines: [
    {
      id: 'orl_1',
      sort: 0,
      variant_id: null,
      product_id: null,
      product_type_kind: 'standard',
      product_name: 'Linen shirt',
      variant_name: 'M',
      translated_product_name: null,
      translated_variant_name: null,
      sku: 'SHIRT-M',
      gtin: null,
      attributes: [],
      category_name: null,
      brand_name: null,
      thumbnail_asset_id: null,
      is_shipping_required: true,
      quantity: 2,
      quantity_cancelled: 0,
      quantity_fulfilled: 0,
      quantity_in_pending_fulfillments: 0,
      quantity_to_fulfill: 2,
      quantity_returned: 0,
      quantity_refunded: 0,
      quantity_allocated: 0,
      quantity_backordered: 0,
      undiscounted_unit_price: { net: '40.65', gross: '50.00' },
      unit_price: { net: '40.65', gross: '50.00' },
      unit_discount: null,
      line_subtotal: NG,
      order_discount_allocated: '0.00',
      total_price: NG,
      tax: { rate: '0.2300', amount: '18.70', class: null, country: null },
      is_gift: false,
      is_gift_card: false,
      is_preorder: false,
      preorder_ships_on: null,
      bundle_parent_line_id: null,
      fulfillment_status: 'unfulfilled',
      unit_cost: null,
      is_price_overridden: false,
      price_override_reason: null,
      metadata: {},
    },
  ],
  discounts: [],
  delivery: {
    type: 'shipping',
    method: { id: null, name: 'Courier' },
    collection_point_warehouse_id: null,
    snapshot: null,
    estimate: { min_date: null, max_date: null },
    total_weight_grams: '0.000',
  },
  totals: {
    undiscounted_subtotal: NG,
    subtotal: NG,
    order_discount: '0.00',
    line_discount: '0.00',
    shipping: {
      net: '8.13',
      gross: '10.00',
      undiscounted_gross: '10.00',
      tax_rate: '0.2300',
      tax: '1.87',
      discount: '0.00',
    },
    total: { net: '89.43', gross: '110.00' },
    undiscounted_total: { net: '89.43', gross: '110.00' },
    tax: '20.57',
    total_discount: '0.00',
  },
  payment: {
    charge_status: 'none',
    authorize_status: 'none',
    refund_status: 'none',
    total_authorized: '0.00',
    total_charged: '0.00',
    total_refunded: '0.00',
    total_refund_pending: '0.00',
    total_granted_refund: '0.00',
    gift_card_tender: '0.00',
    store_credit_tender: '0.00',
    charge_basis: '110.00',
    amount_due: '110.00',
    payment_method_summary: null,
    payment_due_at: null,
  },
  shipment_status: 'none',
  fulfillments: [],
  risk: { level: 'unknown', score: null, signals: [] },
  is_on_hold: false,
  hold: null,
  tags: ['vip'],
  is_test: false,
  public_token: 'tok',
  external_reference: null,
  lines_count: 1,
  items_quantity: 2,
  placed_at: '2026-12-02T10:15:00.000Z',
  confirmed_at: '2026-12-02T10:15:00.000Z',
  paid_at: null,
  fulfilled_at: null,
  delivered_at: null,
  cancelled_at: null,
  cancel_reason: null,
  cancel_note: null,
  expired_at: null,
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-12-02T10:15:00.000Z',
  updated_at: '2026-12-02T10:15:00.000Z',
  available_actions: ['add_note'],
};

const EVENT = {
  id: 'oev_1',
  order_id: 'ord_1',
  type: 'placed',
  occurred_at: '2026-12-02T10:15:00.000Z',
  actor: { type: 'system', id: null },
  message: null,
  is_customer_visible: false,
  data: {},
  fulfillment_id: null,
  refund_id: null,
  transaction_id: null,
  related_order_id: null,
  edited_at: null,
};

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

  it('shows the fulfillment card and approves it', async () => {
    const calls: { url: string; body?: string }[] = [];
    renderFulfillable(calls);
    expect(await screen.findByText('Fulfillment 1042-1')).toBeTruthy();
    expect(screen.getByText('Waiting for approval')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(calls.some((entry) => entry.url === '/env/api/fulfillment/ful_1/approve')).toBe(true);
  });
});
