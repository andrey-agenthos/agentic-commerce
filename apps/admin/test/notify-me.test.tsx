import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';

const SUMMARY = {
  items: [
    {
      variant_id: 'var_1',
      sku: 'SNK-42',
      channel_id: 'chn_pl_prod',
      pending_count: 3,
      oldest_at: '2026-12-01T10:00:00.000Z',
    },
  ],
};
const REQUEST = {
  id: 'snr_1',
  variant_id: 'var_1',
  product_id: 'prd_1',
  channel_id: 'chn_pl_prod',
  customer_id: null,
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
  attempts: 0,
  last_error: null,
  created_at: '2026-12-01T10:00:00.000Z',
};

function render(permissions: string[], calls: { url: string; body: unknown }[] = []) {
  return renderDashboard(`${BASE}/inventory/notify-me`, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/stock-notification-request')) return undefined;
      calls.push({
        url,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
      if (url.includes('/summary')) return json(200, SUMMARY);
      if (url.includes('/dispatch-now'))
        return json(200, { wave_id: 'wav_1', queued: 3, failed: 0, pending: 0 });
      if (url.includes('/cancel'))
        return json(200, { results: [{ id: 'snr_1', status: 'cancelled', error: null }] });
      return json(200, {
        items: [REQUEST],
        page_info: {
          has_next_page: false,
          has_previous_page: false,
          start_cursor: null,
          end_cursor: null,
        },
      });
    },
  });
}

describe('notify-me requests (F10 §12.12)', () => {
  it('summarizes waiting shoppers and notifies them after a confirmation', async () => {
    const calls: { url: string; body: unknown }[] = [];
    render(['inventory:read', 'inventory:write_notifications'], calls);
    const summary = await screen.findByTestId('notify-me-summary');
    expect(within(summary).getByText('SNK-42')).toBeTruthy();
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

  it('hides the contact details without customers:read and the actions without write', async () => {
    render(['inventory:read']);
    const summary = await screen.findByTestId('notify-me-summary');
    expect(within(summary).queryByRole('button', { name: 'Notify now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create request' })).toBeNull();
    await userEvent.click(within(summary).getByRole('button', { name: 'View requests' }));
    expect(await screen.findByText(/customers:read/)).toBeTruthy();
  });
});
