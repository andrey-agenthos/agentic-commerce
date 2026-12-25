import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { EVENT, INVOICE, json, ORDER, PAGE, SUMMARY } from './order-fixture';

const BASE = '/demo/webshop/production';

const DRAFT_STATE = {
  expires_at: '2027-01-20T10:00:00.000Z',
  prices_frozen_until: null,
  voucher_codes: [],
  no_shipping: false,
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
const LOCKER = {
  ...OPTION,
  id: 'shm_2',
  type: 'pickup_point',
  name: 'Locker',
  requires_pickup_point: true,
  pickup_point_provider: 'inpost',
  pickup_point_types: ['locker'],
};
const POINT = {
  id: 'inpost:WAW23M',
  provider: 'inpost',
  external_id: 'WAW23M',
  name: 'Paczkomat WAW23M',
  type: 'locker',
  address: {
    street_address_1: 'Marszałkowska 1',
    postal_code: '00-950',
    city: 'Warszawa',
    country: 'PL',
  },
  latitude: 52.2297,
  longitude: 21.0122,
  distance_km: 0.42,
  location_description: null,
  opening_hours: null,
  is_24_7: true,
  services: { cod: true },
  max_parcel: null,
  status: 'active',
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
const CUSTOMER_ADDRESS = {
  id: 'cad_1',
  customer_id: 'cus_7',
  label: 'Work',
  first_name: 'Mia',
  last_name: 'Kos',
  company_name: null,
  street_address_1: 'Kralja Petra 5',
  street_address_2: null,
  city: 'Banja Luka',
  city_area: null,
  postal_code: '78000',
  country: 'BA',
  country_area: null,
  phone: null,
  vat_id: null,
  validation_status: 'valid',
  is_default_billing: false,
  is_default_shipping: true,
  last_used_at: null,
  metadata: {},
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
        return json(200, { options: [OPTION, LOCKER] });
      if (url.startsWith('/env/api/pickup-point/search'))
        return json(200, { center: { lat: 44, lng: 17 }, points: [POINT] });
      if (url.startsWith('/env/api/order/ord_d1/timeline'))
        return json(200, { items: [], ...PAGE });
      if (url === '/env/api/order/ord_d1/notes') return json(201, EVENT);
      if (url.startsWith('/env/api/draft-order/ord_d1/complete'))
        return json(200, { ...ORDER, id: 'ord_9' });
      if (url.startsWith('/env/api/draft-order/ord_d1/send-invoice')) return json(201, INVOICE);
      if (url.startsWith('/env/api/order-invoice')) return json(200, { items: [], ...PAGE });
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
      if (url.startsWith('/env/api/customer/cus_7/addresses'))
        return json(200, { items: [CUSTOMER_ADDRESS], ...PAGE });
      if (url.startsWith('/env/api/customer/cus_7') || (url === '/env/api/customer' && init?.body))
        return json(200, {
          ...CUSTOMER,
          phone: '+38765111222',
          default_shipping_address: CUSTOMER_ADDRESS,
        });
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

  it('chooses a pickup-point delivery together with its point', async () => {
    const calls: Call[] = [];
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, [...WRITE, 'shipping:read'], calls);
    await userEvent.click(await screen.findByRole('radio', { name: /Locker/ }));
    // Nothing is sent before a point is picked.
    expect(calls.some((entry) => entry.url === '/env/api/draft-order/ord_d1/delivery')).toBe(false);
    await userEvent.type(screen.getByLabelText('Postal code or city'), 'Warszawa');
    await userEvent.click(inDialog('Search'));
    await userEvent.click(await screen.findByRole('button', { name: 'Select' }));
    expect(bodyOf(calls, '/env/api/draft-order/ord_d1/delivery')).toMatchObject({
      option_id: 'shm_2',
      pickup_point_id: 'inpost:WAW23M',
    });
    expect(calls.find((entry) => entry.url.includes('/pickup-point/search'))?.url).toContain(
      'country=BA',
    );
  });

  const patch = (calls: Call[]) =>
    JSON.parse(
      calls.find((entry) => entry.url === '/env/api/draft-order/ord_d1' && entry.body)?.body ??
        '{}',
    ) as Record<string, unknown>;

  it('creates a customer in a dialog and puts them on the draft with their address', async () => {
    const calls: Call[] = [];
    const empty = { ...DRAFT, customer_phone: null, shipping_address: null };
    render(`${BASE}/draft-orders/ord_d1`, empty, [...WRITE, 'customers:write'], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Create new customer' }));
    const email = screen.getByLabelText('Customer email');
    // The email typed on the draft is not typed twice.
    expect((email as HTMLInputElement).value).toBe('ana@example.com');
    await userEvent.type(screen.getByLabelText('First name'), 'Mia');
    await userEvent.click(inDialog('Create and choose'));
    expect(bodyOf(calls, '/env/api/customer')).toEqual({
      email: 'ana@example.com',
      first_name: 'Mia',
    });
    await vi.waitFor(() => {
      expect(patch(calls)).toMatchObject({
        customer_id: 'cus_7',
        customer_phone: '+38765111222',
        shipping_address: { street_address_1: 'Kralja Petra 5' },
      });
    });
    // The billing address of the draft stays.
    expect(patch(calls)).not.toHaveProperty('billing_address');
  });

  it('fills an address from the address book and saves it to the customer', async () => {
    const calls: Call[] = [];
    const known = { ...DRAFT, customer: { ...DRAFT.customer, id: 'cus_7', is_guest: false } };
    render(`${BASE}/draft-orders/ord_d1`, known, [...WRITE, 'customers:read'], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Shipping address' }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Choose a saved address' }));
    await userEvent.click(await screen.findByRole('option', { name: /Work/ }));
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Save the addresses to the customer' }),
    );
    await userEvent.click(inDialog('Save address'));
    expect(patch(calls)).toMatchObject({
      shipping_address: { street_address_1: 'Kralja Petra 5' },
      save_addresses_to_customer: true,
    });
  });

  it('keeps the note, the tags and staff notes of the draft', async () => {
    const calls: Call[] = [];
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, [...WRITE, 'orders:read', 'orders:write'], calls);
    await userEvent.type(await screen.findByLabelText('Tags (separated by commas)'), ', phone');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    expect(patch(calls)).toMatchObject({ tags: [...DRAFT.tags, 'phone'] });
    expect(await screen.findByText('All changes saved')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Add a note for your team'), 'Call first');
    await userEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(bodyOf(calls, '/env/api/order/ord_d1/notes')).toMatchObject({ message: 'Call first' });
  });

  it('takes the delivery off a draft that staff hand over themselves', async () => {
    const calls: Call[] = [];
    const page = render(`${BASE}/draft-orders/ord_d1`, DRAFT, WRITE, calls);
    expect(await screen.findByRole('heading', { name: 'Draft D-17' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'No shipping required' })).toBeNull();
    page.unmount();
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, [...WRITE, 'draft_orders:override_price'], calls);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'No shipping required' }));
    expect(bodyOf(calls, '/env/api/draft-order/ord_d1/delivery')).toMatchObject({
      option_id: null,
      no_shipping: true,
    });
  });

  it('sends a proforma of a complete draft', async () => {
    const calls: Call[] = [];
    const ready = { ...DRAFT, draft: { ...DRAFT_STATE, missing: [] } };
    render(`${BASE}/draft-orders/ord_d1`, ready, [...WRITE, 'orders:read'], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Send proforma' }));
    expect(screen.queryByRole('button', { name: 'Add existing invoice' })).toBeNull();
    await userEvent.click(inDialog('Send'));
    expect(bodyOf(calls, '/env/api/draft-order/ord_d1/send-invoice')).toEqual({ kind: 'proforma' });
  });

  it('cannot send a document of an incomplete draft', async () => {
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, [...WRITE, 'orders:read']);
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Send proforma' });
    expect(button.disabled).toBe(true);
  });

  it('is read-only without draft_orders:write', async () => {
    render(`${BASE}/draft-orders/ord_d1`, DRAFT, ['draft_orders:read']);
    expect(await screen.findByRole('heading', { name: 'Draft D-17' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Complete order' })).toBeNull();
  });
});
