import { parsePredicate, type GdprRequest } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const EXPORT: GdprRequest = {
  id: 'gdr_1',
  type: 'export',
  status: 'completed',
  source: 'customer',
  customer_id: 'cus_1',
  subject_email: 'ana@example.com',
  subject_email_hash: null,
  legal_basis_note: null,
  scheduled_for: null,
  is_waiting_for_orders: false,
  started_at: '2026-12-10T09:00:00.000Z',
  completed_at: '2026-12-10T09:02:00.000Z',
  sections: [
    {
      section: 'orders',
      module: 'F18',
      status: 'completed',
      records: 3,
      retained: 0,
      retained_reason: null,
    },
  ],
  is_downloadable: true,
  export_expires_at: '2026-12-17T09:02:00.000Z',
  download_count: 1,
  failure_reason: null,
  rejection_reason: null,
  version: 3,
  created_at: '2026-12-10T08:59:00.000Z',
  updated_at: '2026-12-10T09:02:00.000Z',
};
const ERASED: GdprRequest = {
  ...EXPORT,
  id: 'gdr_2',
  type: 'erasure',
  source: 'staff',
  subject_email: null,
  subject_email_hash: 'abcdef0123456789',
  legal_basis_note: 'Ticket 7',
  sections: [
    {
      section: 'orders',
      module: 'F18',
      status: 'completed',
      records: 3,
      retained: 2,
      retained_reason: 'accounting',
    },
  ],
  is_downloadable: false,
  export_expires_at: null,
};
const FAILED: GdprRequest = {
  ...ERASED,
  id: 'gdr_3',
  status: 'failed',
  subject_email: 'marko@example.com',
  subject_email_hash: null,
  completed_at: null,
  failure_reason: 'section:payments',
  sections: [
    {
      section: 'payments',
      module: 'F16',
      status: 'failed',
      records: 0,
      retained: 0,
      retained_reason: null,
    },
  ],
};
const WAITING: GdprRequest = {
  ...FAILED,
  id: 'gdr_4',
  status: 'scheduled',
  failure_reason: null,
  scheduled_for: '2026-12-11T09:00:00.000Z',
  is_waiting_for_orders: true,
  sections: [],
};
const ALL = [EXPORT, ERASED, FAILED, WAITING];

const NO_PAGES = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};
const MONEY = { amount: '0', currency: null };

const CUSTOMER = {
  id: 'cus_1',
  email: 'anna@example.com',
  is_email_confirmed: true,
  first_name: 'Anna',
  last_name: 'Kowalska',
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
  tags: ['vip'],
  external_reference: null,
  last_login_at: null,
  stats: {
    orders_count: 0,
    ltv: MONEY,
    aov: MONEY,
    spend_by_currency: [],
    first_order_at: null,
    last_order_at: null,
    returns_count: 0,
    refunded: MONEY,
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

const BASE = '/demo/webshop/production/customers/gdpr-requests';
type Call = { url: string; method: string; body: Record<string, unknown> };

function render(
  path: string,
  options: { permissions?: string[]; late?: number; openOrders?: number } = {},
) {
  const calls: Call[] = [];
  renderDashboard(path, {
    permissions: options.permissions ?? ['customers:read', 'customers:export', 'customers:erase'],
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Call['body']) : {};
      calls.push({ url: decodeURIComponent(url), method, body });
      if (!url.startsWith('/env/api/gdpr-request')) return undefined;
      if (url.endsWith('/download-url'))
        return json(200, { url: 'https://media.test/x.zip', expires_at: EXPORT.created_at });
      if (url.endsWith('/reject'))
        return json(200, { ...WAITING, status: 'rejected', rejection_reason: body['reason'] });
      if (url.endsWith('/retry')) return json(200, { ...FAILED, status: 'processing' });
      if (method === 'POST') {
        if (options.openOrders !== undefined && body['force'] !== true)
          return json(409, {
            errors: [
              {
                code: 'ACTIVE_ORDERS',
                field: null,
                message: 'The customer has open orders.',
                message_key: 'errors.ACTIVE_ORDERS',
                details: { orders_count: options.openOrders },
              },
            ],
            request_id: 'req_1',
          });
        return json(201, body['type'] === 'export' ? { ...EXPORT, status: 'pending' } : WAITING);
      }
      const one = ALL.find((request) => url.endsWith(`/${request.id}`));
      if (one) return json(200, one);
      const filter = new URL(url, 'http://x.test').searchParams.get('filter') ?? '';
      // As the API does: a filter it would refuse fails the test.
      if (filter !== '') parsePredicate(JSON.parse(filter));
      const late = filter.includes('"lt"');
      return json(200, {
        items: late ? [] : ALL,
        page_info: NO_PAGES,
        total_count: late ? (options.late ?? 0) : ALL.length,
      });
    },
  });
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('data requests (F14.10, §12.5)', () => {
  it('lists the requests, an erased person only by hash, and warns about late ones', async () => {
    render(BASE, { late: 2 });
    expect(await screen.findByText('ana@example.com')).toBeTruthy();
    expect(screen.getByText('Erased person #abcdef01')).toBeTruthy();
    expect(
      await screen.findByText(
        '2 requests are open for more than 25 days. GDPR requests must be fulfilled within one month.',
      ),
    ).toBeTruthy();
  });

  it('opens an export and downloads the file', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const calls = render(BASE);
    await userEvent.click(await screen.findByRole('link', { name: 'gdr_1' }));
    const sheet = await screen.findByRole('dialog', { name: 'Export request' });
    expect(await within(sheet).findByText('Orders, returns and invoices')).toBeTruthy();
    expect(within(sheet).getByText('3 records')).toBeTruthy();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Download' }));
    await waitFor(() => {
      expect(open).toHaveBeenCalledWith('https://media.test/x.zip', '_blank', 'noopener');
    });
    expect(calls.some((call) => call.url.endsWith('/gdr_1/download-url'))).toBe(true);
  });

  it('says what an erasure kept and why', async () => {
    render(`${BASE}?item=gdr_2`);
    expect(await screen.findByText('2 records kept: accounting law')).toBeTruthy();
    expect(screen.getByText('Ticket 7')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
  });

  it('names the section that failed and tries again', async () => {
    const calls = render(`${BASE}?item=gdr_3`);
    expect(
      await screen.findByText('It stopped at "Payments". Try again; it goes on from there.'),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith('/gdr_3/retry'))).toBe(true);
    });
  });

  it('explains a wait for open orders and rejects with a reason', async () => {
    const calls = render(`${BASE}?item=gdr_4`);
    expect(await screen.findByText(/^Waits until the open orders/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject this request?' });
    await userEvent.type(within(dialog).getByLabelText('Reason for rejecting'), 'Not the owner');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.endsWith('/gdr_4/reject'))?.body).toMatchObject({
        reason: 'Not the owner',
      });
    });
  });

  it('erases by email after the typed word, and offers force only for open orders', async () => {
    const calls = render(BASE, { openOrders: 2 });
    await userEvent.click(await screen.findByRole('link', { name: 'New request' }));
    const dialog = await screen.findByRole('dialog', { name: 'New data request' });
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Erasure' }));
    await userEvent.type(within(dialog).getByLabelText('Email of the person'), 'ana@example.com');
    await userEvent.type(within(dialog).getByLabelText('Reason (for your records)'), 'Ticket 9');
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Erase now, without the grace period' }),
    );
    const submit = within(dialog).getByRole('button', { name: 'Erase data' });
    expect(submit).toHaveProperty('disabled', true);
    await userEvent.type(within(dialog).getByLabelText('Type ERASE to confirm'), 'ERASE');
    expect(within(dialog).queryByRole('checkbox', { name: /open orders/ })).toBeNull();
    await userEvent.click(submit);
    await userEvent.click(
      await within(dialog).findByRole('checkbox', { name: 'Erase despite open orders' }),
    );
    expect(within(dialog).getByText(/^2 orders are still open/)).toBeTruthy();
    await userEvent.click(submit);
    expect(await screen.findByRole('dialog', { name: 'Erasure request' })).toBeTruthy();
    expect(calls.filter((call) => call.url.endsWith('/gdpr-request')).at(-1)?.body).toEqual({
      type: 'erasure',
      subject_email: 'ana@example.com',
      legal_basis_note: 'Ticket 9',
      immediate: true,
      force: true,
    });
  });

  it('asks for an export on the page of the customer', async () => {
    const calls: Call['body'][] = [];
    const page = '/demo/webshop/production/customers/cus_1';
    renderDashboard(page, {
      permissions: ['customers:read', 'customers:export'],
      handle: (url, init) => {
        if (url.startsWith('/env/api/gdpr-request')) {
          if (init?.method === 'POST' && typeof init.body === 'string') {
            calls.push(JSON.parse(init.body) as Call['body']);
            return json(201, { ...EXPORT, id: 'gdr_9', status: 'pending', sections: [] });
          }
          if (url.endsWith('/gdr_9')) return json(200, { ...EXPORT, sections: [] });
          return json(200, { items: [ERASED], page_info: NO_PAGES });
        }
        if (!url.startsWith('/env/api/customer/cus_1')) return undefined;
        return url === '/env/api/customer/cus_1'
          ? json(200, CUSTOMER)
          : json(200, { items: [], page_info: NO_PAGES });
      },
    });
    expect(await screen.findByRole('button', { name: /^Erasure, / })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Erase data' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Request export' }));
    const dialog = await screen.findByRole('dialog', { name: 'Export the data of this person' });
    await userEvent.type(
      within(dialog).getByLabelText('Reason (for your records)'),
      'Asked by phone',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Request export' }));
    expect(await screen.findByRole('dialog', { name: 'Export request' })).toBeTruthy();
    expect(calls).toEqual([
      { type: 'export', customer_id: 'cus_1', legal_basis_note: 'Asked by phone' },
    ]);
  });

  it('shows no actions without the permissions', async () => {
    render(`${BASE}?item=gdr_1`, { permissions: ['customers:read'] });
    expect(await screen.findByText('3 records')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'New request' })).toBeNull();
  });
});
