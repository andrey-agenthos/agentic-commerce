import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';

const ASSET = 'ast_0000000000000000000001';

const SUMMARY = {
  items: [
    {
      variant_id: 'var_1',
      product_id: 'prd_1',
      product_name: 'Runner',
      variant_name: 'Size 42',
      sku: 'SNK-42',
      thumbnail: ASSET,
      channel_id: 'chn_pl_prod',
      pending_count: 3,
      oldest_at: '2026-12-01T10:00:00.000Z',
      state: 'in_stock',
      quantity_sellable: 12,
    },
  ],
  email_delivery: 'ready',
};
const REQUEST = {
  id: 'snr_1',
  variant_id: 'var_1',
  product_id: 'prd_1',
  product_name: 'Runner',
  variant_name: 'Size 42',
  sku: 'SNK-42',
  channel_id: 'chn_pl_prod',
  customer_id: 'cus_1',
  customer_name: 'Ana Horvat',
  email: 'ana@example.com',
  phone: null,
  delivery_channel: 'email',
  locale: 'pl',
  status: 'pending',
  source: 'storefront',
  marketing_opt_in: false,
  expires_at: '2027-03-01T10:00:00.000Z',
  queued_at: null,
  notified_at: null,
  message_id: 'msg_1',
  attempts: 0,
  last_error: null,
  created_at: '2026-12-01T10:00:00.000Z',
};

const VARIANT = {
  id: 'var_1',
  product_id: 'prd_1',
  sku: 'SNK-42',
  name: 'Size 42',
  display_name: 'Runner, Size 42',
  sort_order: 0,
  is_default: true,
  selection_signature: null,
  gtin: null,
  gtin_format: null,
  isbn: null,
  isbn13: null,
  mpn: null,
  weight_grams: null,
  effective_weight_grams: '0',
  dimensions_mm: { length: null, width: null, height: null },
  track_inventory: true,
  quantity_limits: { min_per_order: 1, max_per_order: null, increment: 1, max_per_customer: null },
  preorder: { enabled: false, end_at: null, global_threshold: null, ships_on: null },
  is_shipping_required: null,
  is_open_amount: false,
  external_reference: null,
  deleted_at: null,
  channel_listings: [],
  media: [],
  thumbnail: null,
  attributes: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const NO_MORE = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

function render(
  permissions: string[],
  calls: { url: string; body: unknown }[] = [],
  summary: unknown = SUMMARY,
) {
  return renderDashboard(`${BASE}/inventory/notify-me`, {
    permissions,
    handle: (url, init) => {
      if (url.startsWith('/env/api/asset/preview-urls'))
        return json(200, {
          items: [{ id: ASSET, url: 'https://media.test/runner.jpg', width: 64, height: 64 }],
        });
      if (url.startsWith('/env/api/variant'))
        return json(200, {
          items: [VARIANT],
          page_info: NO_MORE,
        });
      if (!url.startsWith('/env/api/stock-notification-request')) return undefined;
      calls.push({
        url,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
      if (url.includes('/summary')) return json(200, summary);
      if (url.includes('/dispatch-now'))
        return json(200, { wave_id: 'wav_1', queued: 3, failed: 0, pending: 0 });
      if (url.includes('/cancel'))
        return json(200, { results: [{ id: 'snr_1', status: 'cancelled', error: null }] });
      return json(200, {
        items: [REQUEST],
        page_info: NO_MORE,
      });
    },
  });
}

describe('notify-me requests (F10 §12.12)', () => {
  it('summarizes waiting shoppers and notifies them after a confirmation', async () => {
    const calls: { url: string; body: unknown }[] = [];
    render(['inventory:read', 'inventory:write_notifications'], calls);
    const summary = await screen.findByTestId('notify-me-summary');
    expect(within(summary).getByRole('link', { name: 'Runner' }).getAttribute('href')).toBe(
      `${BASE}/products/prd_1`,
    );
    expect(within(summary).getByText('Size 42 · SNK-42')).toBeTruthy();
    expect(within(summary).getByText('In stock')).toBeTruthy();
    await waitFor(() => {
      expect(summary.querySelector('img')?.getAttribute('src')).toBe(
        'https://media.test/runner.jpg',
      );
    });
    await userEvent.click(within(summary).getByRole('button', { name: 'Notify now' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Up to 3 shoppers');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Notify now' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.includes('/dispatch-now'))?.body).toEqual({
        variant_id: 'var_1',
        channel_id: 'chn_pl_prod',
      });
    });
  });

  it('lists the requests of a variant and cancels the selected ones', async () => {
    const calls: { url: string; body: unknown }[] = [];
    render(['inventory:read', 'inventory:write_notifications', 'customers:read'], calls);
    const summary = await screen.findByTestId('notify-me-summary');
    await userEvent.click(within(summary).getByRole('button', { name: 'View requests' }));
    const requests = await screen.findByTestId('notify-me-requests');
    expect(within(requests).getByText('ana@example.com')).toBeTruthy();
    expect(calls.some((call) => call.url.includes('variant_id=var_1'))).toBe(true);
    await userEvent.click(within(requests).getByRole('checkbox', { name: 'Select request' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel 1 request' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel 1 request' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.includes('/cancel'))?.body).toEqual({ ids: ['snr_1'] });
    });
  });

  it('says why the emails wait and offers no manual notification for an item that is still out', async () => {
    render(['inventory:read', 'inventory:write_notifications'], [], {
      items: [{ ...SUMMARY.items[0], state: 'out_of_stock', quantity_sellable: 0 }],
      email_delivery: 'not_configured',
    });
    const summary = await screen.findByTestId('notify-me-summary');
    expect(within(summary).queryByRole('button', { name: 'Notify now' })).toBeNull();
    expect(screen.getByText(/No email provider with a verified sender/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open messaging settings' }).getAttribute('href')).toBe(
      `${BASE}/settings/messaging`,
    );
  });

  it('links a request to its customer and its message', async () => {
    render(['inventory:read', 'customers:read', 'messages:read']);
    const summary = await screen.findByTestId('notify-me-summary');
    await userEvent.click(within(summary).getByRole('button', { name: 'View requests' }));
    const requests = await screen.findByTestId('notify-me-requests');
    expect(within(requests).getByRole('link', { name: 'Ana Horvat' }).getAttribute('href')).toBe(
      `${BASE}/customers/cus_1`,
    );
    expect(within(requests).getByRole('link', { name: 'Open message' }).getAttribute('href')).toBe(
      `${BASE}/messages?message=msg_1`,
    );
  });

  it('creates an SMS request for a variant found by name', async () => {
    const calls: { url: string; body: unknown }[] = [];
    render(['inventory:read', 'inventory:write_notifications'], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Create request' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Variant' }), 'runner');
    await userEvent.click(await screen.findByRole('option', { name: /Runner, Size 42/ }));
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Notify by' }));
    await userEvent.click(await screen.findByRole('option', { name: 'SMS' }));
    await userEvent.type(
      within(dialog).getByLabelText('Phone, with the country code'),
      '+38761234567',
    );
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Consent source' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Customer asked by phone' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(calls.find((call) => (call.body as { phone?: string } | null)?.phone)?.body).toEqual(
        expect.objectContaining({
          variant_id: 'var_1',
          phone: '+38761234567',
          delivery_channel: 'sms',
        }),
      );
    });
  });

  it('keeps customers and actions out of reach without their permissions', async () => {
    render(['inventory:read']);
    const summary = await screen.findByTestId('notify-me-summary');
    expect(within(summary).queryByRole('button', { name: 'Notify now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create request' })).toBeNull();
    await userEvent.click(within(summary).getByRole('button', { name: 'View requests' }));
    const requests = await screen.findByTestId('notify-me-requests');
    expect(within(requests).queryByText('Ana Horvat')).toBeNull();
    expect(within(requests).queryByRole('checkbox')).toBeNull();
  });
});
