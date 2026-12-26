import type { TaxExemption } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { json, page } from './products-fixture';
import { CLASSES, countryDetail, COUNTRIES, exemption } from './taxes-fixture';

const URL = '/demo/webshop/production/settings/taxes?tab=exemptions';
const STAFF = ['taxes:read', 'taxes:exempt', 'customers:read'];
const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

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
  tags: [],
  external_reference: null,
  last_login_at: null,
  stats: {
    orders_count: 0,
    ltv: { amount: '0', currency: null },
    aov: { amount: '0', currency: null },
    spend_by_currency: [],
    first_order_at: null,
    last_order_at: null,
    returns_count: 0,
    refunded: { amount: '0', currency: null },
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
const GROUP = {
  id: 'cgr_1',
  name: 'Resellers',
  slug: 'resellers',
  description: null,
  kind: 'static',
  rules: null,
  status: 'active',
  color: null,
  auto_assign_on_signup: false,
  is_storefront_visible: false,
  member_count: 3,
  recompute_status: 'idle',
  last_recomputed_at: null,
  last_recompute_error: null,
  rules_version: 1,
  metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

type Call = { method: string; path: string; body: Record<string, unknown> };

function render(rows: TaxExemption[], permissions = STAFF, path = URL) {
  const calls: Call[] = [];
  const find = (id: string) => rows.find((row) => row.id === id) ?? exemption({ id });
  renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const route = url.replace('/env/api', '').split('?')[0] ?? '';
      const body = JSON.parse((init?.body as string | undefined) ?? '{}') as Call['body'];
      if (route === '/tax-exemption/list') {
        calls.push({ method, path: route, body });
        return json(200, { items: rows });
      }
      if (route.startsWith('/tax-exemption')) {
        if (method === 'GET') return json(200, find(route.split('/')[2] ?? ''));
        calls.push({ method, path: route, body });
        const [, , id, verb] = route.split('/');
        if (id === undefined) return json(201, exemption({ id: 'txe_new' }));
        const status = { approve: 'active', reject: 'rejected', revoke: 'revoked' }[verb ?? ''];
        return json(200, {
          ...find(id),
          ...(status === undefined ? {} : { status }),
        });
      }
      if (route === '/tax-class/list') return json(200, CLASSES);
      if (route === '/tax-rate/list') return json(200, { items: [] });
      if (route === '/country') return json(200, COUNTRIES);
      if (route.startsWith('/country/')) return json(200, countryDetail(route.slice(9)));
      if (route === '/customer-group') return json(200, page([GROUP]));
      if (route === '/customer/cus_1') return json(200, CUSTOMER);
      if (route.startsWith('/customer/cus_1/')) return json(200, page([]));
      if (route === '/customer') return json(200, page([CUSTOMER]));
      return undefined;
    },
  });
  return calls;
}
const last = (calls: Call[], path: string) => calls.filter((call) => call.path === path).at(-1);

describe('tax exemptions (F12 §12.5)', () => {
  it('lists customers and groups with scope, validity and status', async () => {
    render([
      exemption({ valid_until: inDays(12) }),
      exemption({
        id: 'txe_2',
        subject_type: 'customer_group',
        customer_id: null,
        customer_group_id: 'cgr_1',
        reason: 'nonprofit',
        countries: [],
        subdivisions: [],
        status: 'pending_review',
      }),
    ]);
    const customer = (await screen.findByRole('button', { name: 'Anna Kowalska' })).closest('tr');
    expect(customer).toHaveTextContent('Resale');
    expect(customer).toHaveTextContent('TX-123');
    expect(customer).toHaveTextContent('ends in 12 days');
    await waitFor(() => {
      expect(customer).toHaveTextContent('United States, US-TX');
    });
    const group = screen.getByRole('button', { name: 'Resellers' }).closest('tr');
    expect(group).toHaveTextContent('All countries');
    expect(group).toHaveTextContent('Waiting for review');
  });

  it('asks the server for one state, and for those that end soon', async () => {
    const user = userEvent.setup();
    const calls = render([exemption()]);
    await user.click(await screen.findByRole('combobox', { name: 'Status' }));
    await user.click(await screen.findByRole('option', { name: 'Waiting for review' }));
    await user.click(screen.getByRole('combobox', { name: 'Ends within' }));
    await user.click(await screen.findByRole('option', { name: 'Ends within 30 days' }));
    await waitFor(() => {
      expect(last(calls, '/tax-exemption/list')?.body).toEqual({
        status: ['pending_review'],
        expiring_within_days: 30,
      });
    });
  });

  it('creates an exemption for a customer, limited to a region', async () => {
    const user = userEvent.setup();
    const calls = render([]);
    await user.click(await screen.findByRole('button', { name: 'Add exemption' }));
    const dialog = await screen.findByRole('dialog', { name: 'New tax exemption' });
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByRole('combobox', { name: 'Customer' }), 'anna');
    await user.click(await within(dialog).findByRole('option', { name: /Anna Kowalska/ }));
    await user.click(within(dialog).getByRole('combobox', { name: 'Reason' }));
    await user.click(await screen.findByRole('option', { name: 'Other' }));
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Note'), 'Letter of 2 May');
    await user.type(within(dialog).getByLabelText('Certificate number'), 'C-9');
    await user.type(within(dialog).getByRole('combobox', { name: 'Countries' }), 'united');
    await user.click(await within(dialog).findByRole('option', { name: 'United States' }));
    await user.type(await within(dialog).findByRole('combobox', { name: 'Regions' }), 'tex');
    await user.click(await within(dialog).findByRole('option', { name: 'Texas' }));
    await user.click(within(dialog).getByLabelText('Also applies to shipping'));
    await user.click(save);
    await waitFor(() => {
      expect(last(calls, '/tax-exemption')?.body).toEqual({
        subject_type: 'customer',
        customer_id: 'cus_1',
        kind: 'exempt',
        reason: 'other',
        reason_note: 'Letter of 2 May',
        certificate_number: 'C-9',
        certificate_asset_id: null,
        issuing_country: null,
        issuing_subdivision: null,
        countries: ['US'],
        subdivisions: ['US-TX'],
        tax_class_ids: [],
        applies_to_shipping: false,
        valid_until: null,
      });
    });
  });

  it('approves or rejects with a reason what a customer sent', async () => {
    const user = userEvent.setup();
    const calls = render([exemption({ status: 'pending_review' })]);
    await user.click(await screen.findByRole('button', { name: 'Anna Kowalska' }));
    const sheet = await screen.findByRole('dialog', { name: 'Anna Kowalska' });
    await user.click(await within(sheet).findByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(last(calls, '/tax-exemption/txe_1/approve')).toBeDefined();
    });
    await user.click(within(sheet).getByRole('button', { name: 'Reject' }));
    const reject = await screen.findByRole('dialog', { name: 'Reject exemption' });
    const confirm = within(reject).getByRole('button', { name: 'Reject' });
    expect(confirm).toBeDisabled();
    await user.type(within(reject).getByLabelText('Reason'), 'Unreadable scan');
    await user.click(confirm);
    await waitFor(() => {
      expect(last(calls, '/tax-exemption/txe_1/reject')?.body).toEqual({
        reason: 'Unreadable scan',
      });
    });
  });

  it('extends an expired exemption', async () => {
    const calls = render(
      [exemption({ status: 'expired', valid_until: '2026-06-30' })],
      STAFF,
      `${URL}&item=txe_1&edit=1`,
    );
    const user = userEvent.setup();
    const dialog = await screen.findByRole('dialog', { name: 'Edit tax exemption' });
    await user.click(within(dialog).getByRole('button', { name: 'Clear the end date' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const call = last(calls, '/tax-exemption/txe_1');
      expect(call?.method).toBe('PATCH');
      expect(call?.body).toMatchObject({ valid_until: null, expected_version: 2 });
    });
  });

  it('revokes the active ones of a selection and says what was left out', async () => {
    const user = userEvent.setup();
    const calls = render([exemption(), exemption({ id: 'txe_2', status: 'expired' })]);
    for (const box of await screen.findAllByRole('checkbox', { name: 'Select Anna Kowalska' })) {
      await user.click(box);
    }
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    const confirm = await screen.findByRole('dialog', { name: 'Revoke 2 exemptions?' });
    await user.click(within(confirm).getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText(/1 exemption changed · 1 exemption is/)).toBeInTheDocument();
    expect(last(calls, '/tax-exemption/txe_1/revoke')).toBeDefined();
    expect(last(calls, '/tax-exemption/txe_2/revoke')).toBeUndefined();
  });

  it('exports what is shown', async () => {
    const user = userEvent.setup();
    const saved: Blob[] = [];
    vi.spyOn(globalThis.URL, 'createObjectURL').mockImplementation((blob) => {
      saved.push(blob as Blob);
      return 'blob:x';
    });
    vi.spyOn(globalThis.URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render([exemption()]);
    await screen.findByRole('button', { name: 'Anna Kowalska' });
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(await saved[0]?.text()).toContain(
      'Anna Kowalska,customer,exempt,resale,TX-123,US,US-TX,2026-01-01,,active',
    );
    vi.restoreAllMocks();
  });

  it('only shows them to staff who cannot exempt', async () => {
    const user = userEvent.setup();
    render([exemption()], ['taxes:read', 'customers:read']);
    await user.click(await screen.findByRole('button', { name: 'Anna Kowalska' }));
    const sheet = await screen.findByRole('dialog', { name: 'Anna Kowalska' });
    expect(await within(sheet).findByText('TX-123')).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Revoke' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add exemption' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('the page of a customer lists theirs and adds one without asking whose it is', async () => {
    const user = userEvent.setup();
    const calls = render([exemption()], STAFF, '/demo/webshop/production/customers/cus_1');
    const card = (await screen.findByRole('heading', { name: 'Tax exemptions' })).closest(
      'section',
    );
    if (!card) throw new Error('no card');
    expect(await within(card).findByRole('button', { name: 'Resale' })).toBeInTheDocument();
    expect(last(calls, '/tax-exemption/list')?.body).toEqual({ customer_id: 'cus_1' });
    await user.click(within(card).getByRole('button', { name: 'Add exemption' }));
    const dialog = await screen.findByRole('dialog', { name: 'New tax exemption' });
    expect(within(dialog).queryByRole('radio')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(last(calls, '/tax-exemption')?.body).toMatchObject({ customer_id: 'cus_1' });
    });
  });
});
