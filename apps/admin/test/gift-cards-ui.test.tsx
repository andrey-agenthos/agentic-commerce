import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const BASE = '/demo/webshop/production';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const page = (items: unknown[]) => ({
  items,
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: items.length,
  total_count_is_estimate: false,
});

const CARD = {
  id: 'gc_1',
  masked_code: '•••• •••• •••• K7QX',
  code_last4: 'K7QX',
  code_prefix: 'GC',
  currency: 'PLN',
  initial_balance: '100.0000',
  current_balance: '70.0000',
  status: 'active',
  is_promotional: false,
  expires_at: '2028-12-31T23:59:59.000Z',
  source: 'manual',
  source_order_id: null,
  bought_in_channel_id: null,
  usable_channel_ids: [],
  issued_to_customer_id: null,
  issued_to_email: 'ana@example.com',
  recipient_name: null,
  recipient_email: null,
  sender_name: null,
  personal_message: null,
  send_at: null,
  delivery_status: 'not_required',
  has_pin: false,
  batch_id: null,
  activated_at: '2026-12-01T10:00:00.000Z',
  deactivated_at: null,
  deactivation_reason: null,
  last_used_at: null,
  locked_until: null,
  external_reference: null,
  tags: ['xmas'],
  metadata: {},
  private_metadata: {},
  version: 3,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};
const EVENT = {
  id: 'gce_1',
  gift_card_id: 'gc_1',
  type: 'balance_adjusted',
  balance_delta: '-30.0000',
  balance_after: '70.0000',
  currency: 'PLN',
  order_id: null,
  checkout_id: null,
  order_refund_id: null,
  actor: { type: 'user', id: 'usr_1' },
  reason: 'Broken card',
  note: null,
  data: {},
  occurred_at: '2026-12-02T10:00:00.000Z',
};

const ALL = [
  'gift_cards:read',
  'gift_cards:write',
  'gift_cards:adjust_balance',
  'gift_cards:reveal_code',
  'gift_cards:delete',
  'gift_cards:export',
  'analytics:read',
];

type Call = { url: string; method: string; body: unknown };

function render(path: string, permissions = ALL) {
  const calls: Call[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      if (!url.startsWith('/env/api/')) return undefined;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ url, method, body });
      if (url.startsWith('/env/api/gift-card-liability')) {
        return json(200, {
          as_of: '2026-12-22T00:00:00.000Z',
          rows: [
            {
              currency: 'PLN',
              is_promotional: false,
              source: 'manual',
              issue_month: '2026-12',
              cards_count: 2,
              issued_amount: '150.0000',
              redeemed_amount: '30.0000',
              expired_amount: '0.0000',
              outstanding_amount: '120.0000',
              estimated_breakage: '0.0000',
            },
          ],
        });
      }
      if (url === '/env/api/gift-card/bulk-create') {
        return json(200, {
          batch_id: 'dcb_1',
          created_count: 3,
          file_name: 'gift-cards-dcb_1.csv',
          content: 'code,balance,currency,expires_at\n',
        });
      }
      if (url.includes('/events')) return json(200, page([EVENT]));
      if (url.includes('/resend')) {
        return json(200, {
          queued: true,
          outcome: 'queued',
          gift_card: { ...CARD, recipient_email: 'marko@example.com', delivery_status: 'pending' },
        });
      }
      if (url.includes('/adjust-balance')) return json(200, { ...CARD, version: 4 });
      if (url.includes('/reveal-code')) return json(200, { code: 'GC-AAAA-BBBB-K7QX' });
      if (url === '/env/api/gift-card' && method === 'POST') {
        return json(201, { ...CARD, id: 'gc_new', code: 'GC-NEW0-CODE-1234', pin: null });
      }
      if (/^\/env\/api\/gift-card\/gc_[a-z0-9]+(\?|$)/.test(url)) {
        return json(200, { ...CARD, recent_events: [EVENT] });
      }
      if (url.startsWith('/env/api/gift-card')) return json(200, page([CARD]));
      return undefined;
    },
  });
  return { ...view, calls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('gift cards (F13.19)', () => {
  it('lists cards with the masked code and the balance left', async () => {
    render(`${BASE}/gift-cards`);
    expect(await screen.findByText('•••• •••• •••• K7QX')).toBeTruthy();
    expect(screen.getByText('PLN 70.00 of PLN 100.00')).toBeTruthy();
    expect(screen.getByText('ana@example.com')).toBeTruthy();
  });

  it('issues a card and shows its code once', async () => {
    const { calls } = render(`${BASE}/gift-cards/new`);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Amount' }), '50');
    await userEvent.type(screen.getByRole('textbox', { name: 'Recipient name' }), 'Mia');
    await userEvent.click(screen.getByRole('button', { name: 'Issue' }));
    expect(await screen.findByText('GC-NEW0-CODE-1234')).toBeTruthy();
    const body = calls.find((call) => call.url === '/env/api/gift-card' && call.method === 'POST')
      ?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      currency: 'PLN',
      initial_balance: '50',
      source: 'manual',
      recipient_name: 'Mia',
      require_pin: false,
    });
    expect(body.code).toBeUndefined();
  });

  it('refuses a custom code shorter than 10 characters', async () => {
    render(`${BASE}/gift-cards/new`);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Amount' }), '50');
    await userEvent.click(screen.getByRole('radio', { name: 'Use my own code' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Code' }), 'SHORT');
    expect(screen.getByRole('button', { name: 'Issue' })).toHaveProperty('disabled', true);
  });

  it('shows the ledger and adjusts the balance with a reason', async () => {
    const { calls } = render(`${BASE}/gift-cards/gc_1`);
    const ledger = await screen.findByRole('region', { name: 'Ledger' });
    expect(await within(ledger).findByText('Broken card')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Adjust balance' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Subtract' }));
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Amount' }), '80');
    expect(within(dialog).getByRole('alert').textContent).toBe('The balance cannot be negative.');
    await userEvent.clear(within(dialog).getByRole('textbox', { name: 'Amount' }));
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Amount' }), '20');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Goodwill');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Adjust' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('/adjust-balance'))).toBe(true);
    });
    expect(calls.find((call) => call.url.includes('/adjust-balance'))?.body).toEqual({
      expected_version: 3,
      delta: '-20',
      reason: 'Goodwill',
    });
  });

  it('reveals the code after a reason', async () => {
    render(`${BASE}/gift-cards/gc_1`);
    await userEvent.click(await screen.findByRole('button', { name: 'Reveal code' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Customer call');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal code' }));
    expect(await screen.findByText('GC-AAAA-BBBB-K7QX')).toBeTruthy();
  });

  it('sends the card again to another email (F13.13)', async () => {
    const { calls } = render(`${BASE}/gift-cards/gc_1`);
    await userEvent.click(await screen.findByRole('button', { name: 'Resend' }));
    const dialog = await screen.findByRole('dialog');
    const email = within(dialog).getByRole('textbox', { name: 'Send to' });
    expect((email as HTMLInputElement).value).toBe('ana@example.com');
    await userEvent.clear(email);
    await userEvent.type(email, 'marko@example.com');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    expect(
      await screen.findByText('The gift card is on its way to marko@example.com.'),
    ).toBeTruthy();
    const resend = calls.find((call) => call.url.includes('/resend'));
    expect(resend?.url).toBe('/env/api/gift-card/gc_1/resend');
    expect(resend?.body).toEqual({ email: 'marko@example.com' });
  });

  it('hides the actions a reader may not use', async () => {
    render(`${BASE}/gift-cards/gc_1`, ['gift_cards:read']);
    await screen.findByRole('region', { name: 'Ledger' });
    expect(screen.queryByRole('button', { name: 'Adjust balance' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reveal code' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).toBeNull();
  });

  it('shows the liability report with totals', async () => {
    render(`${BASE}/gift-cards/liability`);
    expect(await screen.findByText('2026-12')).toBeTruthy();
    expect(screen.getByText('Total PLN')).toBeTruthy();
    expect(screen.getAllByText('PLN 120.00').length).toBeGreaterThan(0);
  });

  it('issues cards in bulk and offers the codes file once', async () => {
    const { calls } = render(`${BASE}/gift-cards/bulk`);
    const count = await screen.findByRole('textbox', { name: 'Number of cards' });
    await userEvent.clear(count);
    await userEvent.type(count, '3');
    await userEvent.type(screen.getByRole('textbox', { name: 'Amount' }), '25');
    await userEvent.click(screen.getByRole('button', { name: 'Issue cards' }));
    expect(await screen.findByText('3 gift cards issued')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download codes (CSV)' })).toBeTruthy();
    const body = calls.find((call) => call.url === '/env/api/gift-card/bulk-create')?.body;
    expect(body).toMatchObject({ count: 3, currency: 'PLN', balance: '25', status: 'active' });
  });
});
