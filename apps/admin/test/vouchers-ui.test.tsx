import { voucherCreate, voucherUpdate } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  draftFromVoucher,
  generationPreview,
  parseCsvPreview,
  presetDraft,
  voucherCreatePayload,
  voucherDraftToPayload,
} from '../src/features/discounts';
import { renderDashboard } from './dashboard-fixture';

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

const VOUCHER = {
  id: 'vch_1',
  name: 'Welcome 10',
  description: null,
  type: 'entire_order',
  status: 'active',
  live_status: 'live',
  end_reason: null,
  starts_at: null,
  ends_at: '2027-12-31T23:00:00.000Z',
  started_at: '2026-11-01T00:00:00.000Z',
  ended_at: null,
  archived_at: null,
  source: 'manual',
  code_mode: 'unique',
  reward_value_type: 'percentage',
  reward_value: '10',
  item_application: 'each_unit',
  max_discounted_units: null,
  applicability_predicate: null,
  gift_variant_ids: [],
  gift_quantity: 1,
  promotion_id: null,
  shipping_country_codes: [],
  shipping_method_ids: [],
  usage_limit: 500,
  usage_count: 12,
  default_code_max_uses: 1,
  max_uses_per_customer: 1,
  new_customers_only: true,
  staff_only: false,
  requires_login: false,
  min_quantity: null,
  eligible_customer_group_ids: [],
  excluded_customer_group_ids: [],
  eligible_segment_ids: [],
  eligible_loyalty_tier_ids: [],
  combines_with_catalogue: true,
  combines_with_line: true,
  combines_with_order_promotions: true,
  combines_with_other_vouchers: false,
  combines_with_shipping: true,
  exclude_discounted_items: false,
  exclude_price_list_items: false,
  budget_amounts: {},
  budget_overflow: 'cap',
  discount_totals: { chn_pl_prod: '340.50' },
  priority: 0,
  personal_code_settings: null,
  show_in_customer_wallet: false,
  external_reference: null,
  channel_listings: [
    {
      channel_id: 'chn_pl_prod',
      currency: 'PLN',
      reward_value: null,
      max_discount_amount: '50',
      min_spent_amount: '100',
    },
  ],
  applicability: [],
  codes_count: 1204,
  used_codes_count: 12,
  code: null,
  metadata: {},
  private_metadata: {},
  version: 4,
  created_at: '2026-10-01T10:00:00.000Z',
  updated_at: '2026-11-01T10:00:00.000Z',
};

const CODE = {
  id: 'vcc_1',
  voucher_id: 'vch_1',
  code: 'WELCOME-7Q2K',
  state: 'available',
  is_active: true,
  max_uses: 1,
  use_count: 0,
  assigned_customer_id: null,
  assigned_email: 'ana@example.com',
  issued_source: 'generated',
  issue_reference: null,
  batch_id: 'dcb_1',
  starts_at: null,
  expires_at: null,
  first_used_at: null,
  last_used_at: null,
  deactivated_at: null,
  metadata: {},
  created_at: '2026-11-01T10:00:00.000Z',
};

const BATCH = {
  id: 'dcb_1',
  target: 'voucher_code',
  kind: 'import',
  voucher_id: 'vch_1',
  status: 'completed',
  params: {},
  requested_count: 3,
  created_count: 2,
  skipped_count: 1,
  errors: [{ row: 3, code: 'BAD CODE', error: 'invalid characters' }],
  started_at: '2026-11-01T10:00:00.000Z',
  completed_at: '2026-11-01T10:00:01.000Z',
  error: null,
  created_at: '2026-11-01T10:00:00.000Z',
};

const REDEMPTION = {
  id: 'vrd_1',
  voucher_id: 'vch_1',
  voucher_code_id: 'vcc_1',
  code: 'WELCOME-7Q2K',
  channel_id: 'chn_pl_prod',
  currency: 'PLN',
  checkout_id: null,
  order_id: 'ord_1',
  customer_id: null,
  customer_email: 'ana@example.com',
  discount_amount: '25.00',
  status: 'redeemed',
  reserved_until: null,
  redeemed_at: '2026-11-02T10:00:00.000Z',
  released_at: null,
  release_reason: null,
  is_draft_order: false,
  created_at: '2026-11-02T10:00:00.000Z',
};

const BASE = '/demo/webshop/production';
const ALL = [
  'discounts:read',
  'discounts:write',
  'discounts:publish',
  'discounts:delete',
  'discounts:export_codes',
  'imports:run',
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
      if (url.includes('/codes/generate')) {
        return json(200, { ...BATCH, kind: 'generate', status: 'completed', created_count: 50 });
      }
      if (url.includes('/codes/import')) return json(200, { ...BATCH, status: 'pending' });
      if (url.includes('/codes/export')) {
        return json(200, {
          format: 'csv',
          file_name: 'codes.csv',
          row_count: 1,
          content: 'code\nWELCOME-7Q2K\n',
        });
      }
      if (url.includes('bulk-deactivate') || url.includes('bulk_deactivate')) {
        return json(200, { results: [{ id: 'vcc_1', ok: true }], count: 1 });
      }
      if (url.includes('/codes')) return json(200, page([CODE]));
      if (url.includes('/release')) return json(200, { ...REDEMPTION, status: 'released' });
      if (url.includes('/redemptions')) return json(200, page([REDEMPTION]));
      if (url.includes('discount-code-batch') || url.includes('discount_code_batch')) {
        return json(200, page([BATCH]));
      }
      if (url === '/env/api/voucher' && method === 'POST') {
        return json(200, { ...VOUCHER, id: 'vch_new', code_mode: 'shared', code: 'WELCOME10' });
      }
      if (/^\/env\/api\/voucher\/vch_[a-z0-9]+(\?|$)/.test(url)) return json(200, VOUCHER);
      if (url.startsWith('/env/api/voucher')) return json(200, page([VOUCHER]));
      return undefined;
    },
  });
  return { ...view, calls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('voucher form model (F13.17)', () => {
  it('builds a valid voucher.create body from every preset', () => {
    for (const preset of ['welcome', 'free_shipping', 'influencer', 'blank'] as const) {
      const draft = { ...presetDraft(preset, ['chn_pl_prod']), name: 'Code' };
      const parsed = voucherCreate.input.safeParse(voucherCreatePayload(draft));
      expect(parsed.success, preset).toBe(true);
    }
    const welcome = voucherCreatePayload({ ...presetDraft('welcome', ['chn_pl_prod']), name: 'W' });
    expect(welcome.code).toBe('WELCOME10');
    expect(welcome.new_customers_only).toBe(true);
    expect(welcome.channel_listings).toEqual([
      {
        channel_id: 'chn_pl_prod',
        reward_value: null,
        max_discount_amount: null,
        min_spent_amount: null,
      },
    ]);
  });

  it('round-trips a voucher through the draft', () => {
    const payload = voucherDraftToPayload(draftFromVoucher(VOUCHER as never));
    expect(voucherUpdate.input.safeParse({ id: 'vch_1', ...payload }).success).toBe(true);
    expect(payload.reward_value).toBe('10');
    expect(payload.channel_listings[0]).toMatchObject({
      max_discount_amount: '50',
      min_spent_amount: '100',
    });
    expect(payload.usage_limit).toBe(500);
  });

  it('previews generated codes and checks the code space', () => {
    const preview = generationPreview(
      {
        quantity: 10,
        pattern: 'BF-####',
        prefix: '',
        suffix: '',
        length: 8,
        charset: 'digits',
      },
      () => 0,
    );
    expect(preview.sample).toBe('BF-0000');
    expect(preview.space).toBe(10_000);
    expect(preview.safe).toBe(true);
    expect(
      generationPreview({
        quantity: 1000,
        pattern: '',
        prefix: 'X',
        suffix: '',
        length: 3,
        charset: 'digits',
      }).safe,
    ).toBe(false);
  });

  it('reads the import preview', () => {
    const preview = parseCsvPreview('code,max_uses\nA1B2,1\nC3D4,2\n');
    expect(preview.hasCode).toBe(true);
    expect(preview.total).toBe(2);
    expect(preview.rows[1]).toEqual(['C3D4', '2']);
    expect(parseCsvPreview('email\nx@y.z').hasCode).toBe(false);
  });
});

describe('vouchers UI (F13.17)', () => {
  it('lists vouchers with their code count and usage', async () => {
    render(`${BASE}/vouchers`);
    expect(await screen.findByRole('link', { name: 'Welcome 10' })).toBeTruthy();
    expect(screen.getByText('1,204 codes')).toBeTruthy();
    expect(screen.getByText('12 / 500')).toBeTruthy();
  });

  it('creates a discount code from a preset', async () => {
    const { calls } = render(`${BASE}/vouchers/new`);
    await userEvent.click(await screen.findByRole('button', { name: '10 % welcome code' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Welcome');
    await userEvent.click(screen.getByRole('button', { name: 'Create discount code' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url === '/env/api/voucher' && call.method === 'POST')).toBe(
        true,
      );
    });
    const body = calls.find((call) => call.url === '/env/api/voucher' && call.method === 'POST')
      ?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      name: 'Welcome',
      code: 'WELCOME10',
      reward_value: '10',
      new_customers_only: true,
    });
  });

  it('saves edits with the expected version', async () => {
    const { calls } = render(`${BASE}/vouchers/vch_1`);
    const name = await screen.findByRole('textbox', { name: 'Name' });
    expect(screen.getByText('Used 12 of 500')).toBeTruthy();
    await userEvent.clear(name);
    await userEvent.type(name, 'Welcome 15');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls.some((call) => call.method === 'PATCH')).toBe(true);
    });
    const body = calls.find((call) => call.method === 'PATCH')?.body as Record<string, unknown>;
    expect(body.expected_version).toBe(4);
    expect(body.name).toBe('Welcome 15');
    // The type is locked after the first redemption.
    expect(body.type).toBeUndefined();
  });

  it('manages codes: list, bulk deactivate, export', async () => {
    const created = vi.fn(() => 'blob:codes');
    URL.createObjectURL = created;
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { calls } = render(`${BASE}/vouchers/vch_1?tab=codes`);
    expect(await screen.findByText('WELCOME-7Q2K')).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select WELCOME-7Q2K' }));
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate selected' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('deactivate'))).toBe(true);
    });
    expect(calls.find((call) => call.url.includes('deactivate'))?.body).toEqual({
      ids: ['vcc_1'],
    });
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => {
      expect(click).toHaveBeenCalled();
    });
    expect(created).toHaveBeenCalled();
  });

  it('generates codes with a live sample', async () => {
    const { calls } = render(`${BASE}/vouchers/vch_1?tab=codes`);
    await userEvent.click(await screen.findByRole('button', { name: 'Generate codes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Generate codes' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Pattern' }), 'bf-####');
    expect(within(dialog).getByText(/^Sample: BF-/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Generate' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('/codes/generate'))).toBe(true);
    });
    expect(calls.find((call) => call.url.includes('/codes/generate'))?.url).toContain('vch_1');
    expect(calls.find((call) => call.url.includes('/codes/generate'))?.body).toMatchObject({
      quantity: 100,
      pattern: 'BF-####',
      max_uses: 1,
    });
  });

  it('imports codes from CSV', async () => {
    const { calls } = render(`${BASE}/vouchers/vch_1?tab=codes`);
    await userEvent.click(await screen.findByRole('button', { name: 'Import CSV' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import codes' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: /^CSV/ }), 'code{enter}A1B2');
    expect(within(dialog).getByRole('table')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('/codes/import'))).toBe(true);
    });
    expect(calls.find((call) => call.url.includes('/codes/import'))?.body).toMatchObject({
      csv: 'code\nA1B2',
      mode: 'skip_duplicates',
    });
  });

  it('shows batches with rejected rows', async () => {
    render(`${BASE}/vouchers/vch_1?tab=batches`);
    expect(await screen.findByText('2 of 3 created, 1 skipped')).toBeTruthy();
    expect(screen.getByText('1 rejected row')).toBeTruthy();
  });

  it('releases a redemption after confirmation', async () => {
    const { calls } = render(`${BASE}/vouchers/vch_1?tab=redemptions`);
    await userEvent.click(await screen.findByRole('button', { name: 'Release' }));
    const dialog = await screen.findByRole('dialog', { name: 'Release this redemption?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Release' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('/release'))).toBe(true);
    });
    expect(calls.find((call) => call.url.includes('/release'))?.body).toEqual({
      reason: 'manual',
    });
  });

  it('hides write actions without discounts:write', async () => {
    render(`${BASE}/vouchers/vch_1?tab=codes`, ['discounts:read']);
    expect(await screen.findByText('WELCOME-7Q2K')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Generate codes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });
});
