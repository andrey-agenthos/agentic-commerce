import { channelList, channelOrderSettingsGet, returnReasonList } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CHANNEL } from './channel-fixture';
import { renderDashboard } from './dashboard-fixture';

/** F18.18: the channel Orders tab (§12.9), the overview (§12.9a) and the reasons (§12.10). */

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const PAGE = {
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
};

const SETTINGS = channelOrderSettingsGet.output.parse({
  channel_id: 'chn_1',
  auto_confirm_orders: true,
  auto_confirm_requires_payment: false,
  hold_risk_level: 'high',
  auto_fulfill_digital: true,
  auto_fulfill_gift_cards: true,
  auto_fulfill_services: false,
  fulfillment_requires_approval: false,
  use_pending_fulfillment_step: false,
  allow_unpaid_fulfillment: false,
  mark_shipped_on_label_purchase: true,
  capture_on_fulfillment: false,
  allow_mark_as_paid: true,
  allow_unpaid_orders: false,
  unpaid_order_expiry_minutes: 1440,
  unpaid_reminder_offsets_minutes: [60],
  delete_expired_orders_after_days: 60,
  draft_order_expiry_days: 30,
  draft_line_price_freeze_hours: 24,
  include_draft_order_in_voucher_usage: false,
  edit_window_minutes: null,
  allow_edit_after_payment: true,
  edit_additional_payment_mode: 'payment_link',
  edit_refund_mode: 'grant_only',
  customer_cancel_window_minutes: null,
  allow_customer_returns: true,
  return_window_days: 30,
  return_window_anchor: 'delivered',
  return_requires_approval: true,
  require_refund_reason: false,
  allowed_return_resolutions: ['refund', 'store_credit'],
  return_shipping_paid_by: 'by_reason',
  return_shipping_fee_amount: null,
  restocking_fee_percent: '0',
  return_label_mode: 'manual',
  return_ship_by_days: 14,
  store_credit_bonus_percent: '0',
  invoice_provider: 'none',
  invoice_app_id: null,
  invoice_integration_connection_id: null,
  auto_issue_invoice_on: 'never',
  auto_send_invoice: true,
  credit_note_on_refund: 'auto',
  proforma_for_unpaid: false,
  updated_at: null,
  version: 0,
});

const reason = (n: number, code: string, name: string, applies_to: string) => ({
  id: `0190a000-0000-7000-8000-00000000000${String(n)}`,
  code,
  name,
  description: null,
  applies_to,
  fault: 'customer',
  requires_comment: false,
  requires_photo: false,
  default_restock_decision: 'restock',
  is_customer_selectable: true,
  is_active: true,
  translations: [],
  sort: n,
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
});
const REASONS = returnReasonList.output.parse({
  items: [
    reason(1, 'changed_mind', 'Changed my mind', 'return'),
    reason(2, 'goodwill', 'Goodwill', 'refund'),
    {
      ...reason(3, 'other', 'Other', 'both'),
      translations: [
        {
          locale: 'bs',
          name: 'Ostalo',
          description: null,
          translated_by: 'human',
          status: 'published',
          is_outdated: true,
        },
      ],
    },
  ],
  ...PAGE,
});

type Call = { url: string; method: string; body: unknown };

function render(path: string, permissions: string[], calls: Call[] = []) {
  renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ url, method, body });
      if (url.startsWith('/env/api/channel/chn_1/order-settings')) {
        return method === 'PATCH'
          ? json(200, { ...SETTINGS, ...(body as object), version: 1 })
          : json(200, SETTINGS);
      }
      if (url.startsWith('/env/api/channel?') || url === '/env/api/channel') {
        return json(200, channelList.output.parse({ items: [CHANNEL], ...PAGE }));
      }
      if (url.startsWith('/env/api/channel/chn_1')) return json(200, CHANNEL);
      if (url.startsWith('/env/api/return-reason/0190a000-0000-7000-8000-000000000001')) {
        if (method === 'DELETE') {
          return json(409, {
            errors: [{ code: 'DEPENDENCY', message: 'Used', message_key: 'x' }],
            request_id: 'r',
            documentation_url: 'd',
          });
        }
        return json(200, { ...REASONS.items[0], ...(body as object), version: 2 });
      }
      if (url.endsWith('/translate')) return json(200, REASONS.items[2]);
      if (url.startsWith('/env/api/return-reason/') && method === 'PATCH') {
        return json(200, REASONS.items[2]);
      }
      if (url.startsWith('/env/api/return-reason')) {
        return method === 'POST'
          ? json(201, { ...REASONS.items[0], ...(body as object) })
          : json(200, REASONS);
      }
      return undefined;
    },
  });
  return calls;
}

describe('channel Orders tab (F18 §12.9)', () => {
  it('saves only the changed fields with the version it loaded', async () => {
    const user = userEvent.setup();
    const calls = render(`${BASE}/settings/channels/chn_1?tab=orders`, [
      'channels:read',
      'orders:settings',
    ]);
    const unpaid = await screen.findByRole('switch', { name: 'Allow fulfilling unpaid orders' });
    expect(unpaid).not.toBeChecked();
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    await user.click(unpaid);
    const window = screen.getByRole('textbox', { name: 'Return window (days)' });
    await user.clear(window);
    await user.type(window, '14');
    await user.click(save);
    await waitFor(() => {
      const patch = calls.find((call) => call.method === 'PATCH');
      expect(patch?.body).toEqual({
        allow_unpaid_fulfillment: true,
        return_window_days: 14,
      });
    });
    expect(await screen.findByText('Order settings saved.')).toBeInTheDocument();
  });

  it('refuses reminders that are not earlier than the expiry', async () => {
    const user = userEvent.setup();
    render(`${BASE}/settings/channels/chn_1?tab=orders`, ['channels:read', 'orders:settings']);
    const reminders = await screen.findByRole('textbox', {
      name: 'Reminders before expiry (minutes, comma-separated)',
    });
    await user.clear(reminders);
    await user.type(reminders, '60, 1440');
    expect(screen.getByText('Reminders must be earlier than the expiry time.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('is read-only without orders:settings', async () => {
    render(`${BASE}/settings/channels/chn_1?tab=orders`, ['channels:read']);
    expect(
      await screen.findByRole('switch', { name: 'Allow fulfilling unpaid orders' }),
    ).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('orders & fulfillment overview (F18 §12.9a)', () => {
  it('edits a cell per channel and saves the channel', async () => {
    const user = userEvent.setup();
    const calls = render(`${BASE}/settings/orders`, [
      'channels:read',
      'orders:settings',
      'returns:read',
    ]);
    const cell = await screen.findByRole('switch', {
      name: 'Bosnia shop: Allow fulfilling unpaid orders',
    });
    await user.click(cell);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const patch = calls.find((call) => call.method === 'PATCH');
      expect(patch?.url).toBe('/env/api/channel/chn_1/order-settings');
      expect(patch?.body).toEqual({ allow_unpaid_fulfillment: true });
    });
    // The reasons are the next tab of the same area.
    expect(screen.getByRole('tab', { name: 'Reasons' })).toBeInTheDocument();
  });
});

describe('return & refund reasons (F18 §12.10)', () => {
  it('filters by tab and creates a reason from the drawer', async () => {
    const user = userEvent.setup();
    const calls = render(`${BASE}/settings/orders/reasons`, ['returns:read', 'returns:settings']);
    expect(await screen.findByText('Changed my mind')).toBeInTheDocument();
    expect(screen.queryByText('Goodwill')).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Refund reasons' }));
    expect(await screen.findByText('Goodwill')).toBeInTheDocument();
    expect(screen.queryByText('Changed my mind')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add reason' }));
    const sheet = await screen.findByRole('dialog');
    await user.type(within(sheet).getByRole('textbox', { name: 'Code' }), 'too_big');
    await user.type(within(sheet).getByRole('textbox', { name: 'Name' }), 'Too big');
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const created = calls.find(
        (call) => call.method === 'POST' && call.url === '/env/api/return-reason',
      );
      expect(created?.body).toMatchObject({
        code: 'too_big',
        name: 'Too big',
        applies_to: 'return',
        fault: 'customer',
      });
    });
  });

  it('saves the translations of a reason and confirms an outdated one', async () => {
    const user = userEvent.setup();
    const calls = render(`${BASE}/settings/orders/reasons`, ['returns:read', 'returns:settings']);
    await user.click(await screen.findByRole('tab', { name: 'Refund reasons' }));
    const row = (await screen.findByText('Other')).closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit reason' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('Outdated')).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const call = calls.find((entry) => entry.url.endsWith('/translate'));
      expect(call?.body).toEqual({ locale: 'bs', name: 'Ostalo', description: null });
    });
  });

  it('offers to deactivate a reason that is in use instead of deleting it', async () => {
    const user = userEvent.setup();
    const calls = render(`${BASE}/settings/orders/reasons`, ['returns:read', 'returns:settings']);
    const row = (await screen.findByText('Changed my mind')).closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Delete' }));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('cannot be deleted');
    await user.click(within(alert).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => {
      const patch = calls.find((call) => call.method === 'PATCH');
      expect(patch?.body).toEqual({ is_active: false });
    });
  });

  it('shows the reasons without edit actions to readers', async () => {
    render(`${BASE}/settings/orders/reasons`, ['returns:read']);
    expect(await screen.findByText('Changed my mind')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add reason' })).toBeNull();
  });
});
