import { parsePredicate } from '@commerce/contracts';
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
  total_count: 2,
};

const LABELLED = {
  id: 'lbl_1',
  kind: 'label',
  order: { id: 'ord_1', number: '1042' },
  fulfillment: { id: 'ful_1', number: '1042-1' },
  return_id: null,
  is_return: false,
  channel_id: 'chn_1',
  carrier: 'inpost',
  carrier_account: { id: 'cra_1', name: 'InPost main' },
  service_code: 'inpost_courier_standard',
  service_name: 'Kurier InPost',
  tracking_number: '6200',
  tracking_url: 'https://inpost.test/6200',
  parcels_count: 1,
  label_status: 'purchased',
  tracking_status: 'in_transit',
  last_update_at: '2026-12-10T09:00:00.000Z',
  is_stuck: true,
  estimated_delivery_on: '2026-12-12',
  delivered_at: null,
  cost: { amount: '14.50', currency: 'PLN' },
  has_label_file: false,
  created_at: '2026-12-09T09:00:00.000Z',
  updated_at: '2026-12-10T09:00:00.000Z',
};
const MANUAL = {
  ...LABELLED,
  id: 'ful_2',
  kind: 'manual',
  order: { id: 'ord_2', number: '1043' },
  fulfillment: { id: 'ful_2', number: '1043-1' },
  carrier: 'euroexpress',
  carrier_account: null,
  service_code: null,
  service_name: 'Dostava',
  tracking_number: '=BH77',
  tracking_url: null,
  parcels_count: null,
  label_status: null,
  tracking_status: null,
  is_stuck: false,
  estimated_delivery_on: null,
  cost: null,
};
const LABEL = {
  id: 'lbl_1',
  order_id: 'ord_1',
  fulfillment_id: 'ful_1',
  return_id: null,
  is_return: false,
  carrier_account: { id: 'cra_1', name: 'InPost main' },
  carrier: 'inpost',
  service_code: 'inpost_courier_standard',
  service_name: 'Kurier InPost',
  status: 'purchased',
  tracking_number: '6200',
  tracking_url: 'https://inpost.test/6200',
  parcels: [
    {
      index: 0,
      tracking_number: '6200',
      package_id: null,
      carrier_package_code: null,
      length_mm: null,
      width_mm: null,
      height_mm: null,
      weight_grams: 1500,
      billable_weight_grams: null,
      reference: null,
      items: [],
      label_page: null,
    },
  ],
  label_format: 'pdf',
  label_size: 'a6',
  has_label_file: false,
  return_code: null,
  pickup_point: null,
  sender_address: {},
  recipient_address: {
    first_name: 'Ana',
    last_name: 'Kovač',
    street_address_1: 'Gundulićeva 5',
    postal_code: '78000',
    city: 'Banja Luka',
  },
  recipient_email: null,
  recipient_phone: null,
  declared_value_amount: null,
  insurance_amount: null,
  cod_amount: '80.00',
  cost: { amount: '14.50', currency: 'PLN' },
  cost_breakdown: [],
  rate_reference: null,
  external_shipment_id: null,
  idempotency_key: 'k',
  purchased_at: '2026-12-09T09:00:00.000Z',
  voided_at: null,
  void_refund_status: 'not_applicable',
  error: null,
  tracking_status: 'in_transit',
  tracking_status_at: '2026-12-10T09:00:00.000Z',
  estimated_delivery_on: '2026-12-12',
  delivered_at: null,
  metadata: {},
  version: 1,
  created_at: '2026-12-09T09:00:00.000Z',
  updated_at: '2026-12-10T09:00:00.000Z',
};
const EVENT = {
  label_id: 'lbl_1',
  fulfillment_id: 'ful_1',
  return_id: null,
  order_id: 'ord_1',
  carrier: 'inpost',
  tracking_number: '6200',
  status: 'exception',
  exception_reason: 'refused',
  raw_status_code: 'avizo',
  raw_status_text: 'Odmowa',
  description: null,
  location: { city: 'Tuzla', country: 'BA' },
  occurred_at: '2026-12-10T09:00:00.000Z',
  received_at: '2026-12-10T09:01:00.000Z',
  source: 'poll',
  is_latest: true,
  created_by: null,
};

const BASE = '/demo/webshop/production/shipments';
type Call = { url: string; method: string; body: Record<string, unknown> };

function render(path: string, permissions = ['orders:read', 'orders:fulfill'], refresh = 200) {
  const calls: Call[] = [];
  renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      calls.push({
        url: decodeURIComponent(url),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Call['body']) : {},
      });
      if (url.startsWith('/env/api/shipment-tracking/events'))
        return json(200, { events: url.includes('lbl_1') ? [EVENT] : [] });
      if (url.startsWith('/env/api/shipment-tracking/refresh'))
        return refresh === 200
          ? json(200, { label: LABEL, ingested: 1, events: [EVENT] })
          : json(refresh, {
              errors: [
                {
                  code: 'CAPABILITY_NOT_SUPPORTED',
                  field: null,
                  message: 'x',
                  message_key: 'x',
                  details: null,
                },
              ],
              request_id: 'req_1',
            });
      if (url.startsWith('/env/api/shipment-tracking/add-event'))
        return json(200, { ...EVENT, label_id: null, fulfillment_id: 'ful_2', source: 'manual' });
      if (url.startsWith('/env/api/shipment-label/lbl_1')) return json(200, LABEL);
      if (url.startsWith('/env/api/shipment?') || url === '/env/api/shipment') {
        const filter = new URL(url, 'http://x.test').searchParams.get('filter') ?? '';
        // As the API does: a filter it would refuse fails the test.
        if (filter !== '') parsePredicate(JSON.parse(filter));
        const items = filter.includes('ful_2')
          ? [MANUAL]
          : filter.includes('lbl_1')
            ? [LABELLED]
            : [LABELLED, MANUAL];
        return json(200, { items, ...PAGE });
      }
      return undefined;
    },
  });
  return calls;
}

describe('shipments (F17.11, §12.10)', () => {
  it('lists labels and manual shipments, and the Stuck tab filters', async () => {
    const calls = render(BASE);
    expect(await screen.findByText('6200')).toBeTruthy();
    expect(screen.getByText('=BH77')).toBeTruthy();
    expect(screen.getByText('No update in 3+ days')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: /Stuck/ }));
    await waitFor(() => {
      expect(
        calls.some((call) => call.url.includes('include_total') && call.url.includes('is_stuck')),
      ).toBe(true);
    });
  });

  it('opens a label with its recipient, parcels and timeline, and refreshes it', async () => {
    const calls = render(BASE);
    await userEvent.click(await screen.findByRole('link', { name: '1042' }));
    const sheet = await screen.findByRole('dialog', { name: 'Shipment of order #1042' });
    expect(
      await within(sheet).findByText('Ana Kovač, Gundulićeva 5, 78000 Banja Luka'),
    ).toBeTruthy();
    expect(within(sheet).getByText('Parcel 1 · 6200')).toBeTruthy();
    expect(await within(sheet).findByText('Refused by the recipient')).toBeTruthy();
    expect(within(sheet).getByText('Tuzla, BA')).toBeTruthy();
    expect(within(sheet).queryByText('avizo')).toBeNull();
    await userEvent.click(within(sheet).getByRole('switch', { name: 'Show carrier codes' }));
    expect(within(sheet).getByText('avizo')).toBeTruthy();
    expect(
      within(sheet).getByRole('link', { name: 'Track at the carrier' }).getAttribute('href'),
    ).toBe('https://inpost.test/6200');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Refresh tracking' }));
    expect(await within(sheet).findByText('1 new update.')).toBeTruthy();
    expect(calls.find((call) => call.url.endsWith('/refresh'))?.body).toEqual({
      label_id: 'lbl_1',
    });
  });

  it('says so when the carrier cannot be asked', async () => {
    render(`${BASE}?item=lbl_1`, undefined, 422);
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh tracking' }));
    expect(
      await screen.findByText('This carrier cannot be asked for tracking. Add the status by hand.'),
    ).toBeTruthy();
  });

  it('adds a manual status to a shipment without a label', async () => {
    const calls = render(`${BASE}?item=ful_2`);
    await userEvent.click(await screen.findByRole('button', { name: 'Add status' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a tracking status' });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Exception' }));
    await userEvent.type(within(dialog).getByLabelText('Place (optional)'), 'Doboj');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add status' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.endsWith('/add-event'))?.body).toMatchObject({
        fulfillment_id: 'ful_2',
        status: 'exception',
        exception_reason: 'recipient_unavailable',
        location: { city: 'Doboj' },
      });
    });
  });

  it('shows the timeline without actions that need orders:fulfill', async () => {
    render(`${BASE}?item=ful_2`, ['orders:read']);
    expect(await screen.findByText('No tracking updates yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add status' })).toBeNull();
  });

  it('refreshes the labels of a selection and skips the others', async () => {
    const calls = render(BASE);
    await screen.findByText('6200');
    await userEvent.click(screen.getAllByRole('checkbox')[0] as HTMLElement);
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh tracking' }));
    const dialog = await screen.findByRole('dialog', { name: 'Refresh 1 shipment?' });
    expect(within(dialog).getByText('1 shipment has no label and is skipped.')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Refresh tracking' }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url.endsWith('/refresh'))).toHaveLength(1);
    });
  });
});
