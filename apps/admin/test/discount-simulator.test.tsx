import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyForm, formProblems, toSimulateInput } from '../src/features/discounts';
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
const BASE = '/demo/webshop/production';

const VARIANT = {
  id: 'var_1',
  product_id: 'prd_1',
  sku: 'SHIRT-M',
  name: 'M',
  display_name: 'Linen shirt · M',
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

const PROMOTION = {
  id: 'prm_1',
  name: 'Black Friday suits',
  description: null,
  storefront_label: null,
  near_miss_template: null,
  type: 'catalogue',
  template_key: null,
  status: 'draft',
  live_status: 'inactive',
  end_reason: null,
  starts_at: null,
  ends_at: null,
  started_at: null,
  ended_at: null,
  archived_at: null,
  priority: 10,
  is_code_gated: false,
  is_exclusive: false,
  combines_with_catalogue: true,
  combines_with_line: true,
  combines_with_order: true,
  combines_with_voucher: true,
  combines_with_shipping: true,
  eligible_customer_group_ids: [],
  excluded_customer_group_ids: [],
  eligible_segment_ids: [],
  eligible_loyalty_tier_ids: [],
  first_order_only: false,
  requires_login: false,
  max_redemptions: null,
  max_redemptions_per_customer: null,
  max_applications_per_order: null,
  budget_amounts: {},
  budget_overflow: 'cap',
  discount_totals: {},
  exclude_discounted_items: false,
  exclude_price_list_items: false,
  exclude_predicate: null,
  near_miss_enabled: true,
  show_on_storefront: true,
  external_reference: null,
  redemption_count: 0,
  rules: [],
  translations: [],
  channel_ids: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const DISCOUNT = {
  id: 'dsc_1',
  scope: 'order',
  line_id: null,
  source: 'promotion',
  source_id: 'prm_2',
  promotion_rule_id: null,
  voucher_code: null,
  voucher_code_id: null,
  name: 'Spend 200, save 10 %',
  reason: 'order_promotion',
  value_type: 'percentage',
  value: '10',
  amount: '20.00',
  currency: 'PLN',
  allocations: [],
  discount_class: 'order',
  promotion_type: 'order',
  quantity_affected: null,
  application_count: null,
  is_gift_reward: false,
  unit_amounts: [],
};

const SIMULATION = {
  config_version: 'dcv_1',
  input_hash: 'h',
  currency: 'PLN',
  lines: [
    {
      line_id: 'l1',
      price_source: 'price_list',
      base_unit_price: '100.00',
      catalogue_unit_price: '100.00',
      catalogue_discount_id: null,
      line_offer_amount: '0.00',
      order_discount_amount: '20.00',
      subtotal_before_order: '200.00',
      total: '180.00',
      units_consumed_by: [],
    },
  ],
  applied_discounts: [DISCOUNT],
  gift_lines: [],
  discounted_subtotal: '180.00',
  shipping_discount: null,
  voucher_code_states: [
    { code: 'WELCOME10', status: 'invalid', error_code: 'NOT_A_REAL_CODE', params: {} },
  ],
  reservations_required: [],
  scenarios: null,
  trace: [
    {
      source: { type: 'promotion', id: 'prm_2', name: 'Spend 200, save 10 %', type_of: 'order' },
      status: 'applied',
      amount: '20.00',
      reasons: [],
    },
    {
      source: {
        type: 'promotion',
        id: 'prm_1',
        name: 'Black Friday suits',
        type_of: 'catalogue',
        simulated_status: 'draft',
      },
      status: 'not_applied',
      amount: null,
      reasons: [{ code: 'NO_ELIGIBLE_ITEMS', detail: 'no line matches the rule' }],
    },
  ],
  hints: [],
  totals: { subtotal: '200.00', discounts: '20.00', shipping: '0.00', discounted_total: '180.00' },
};

type Call = { url: string; body?: string };

function render(path: string, permissions: string[], calls: Call[]) {
  return renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
      if (url.startsWith('/env/api/discount/simulate')) return json(200, SIMULATION);
      if (url.startsWith('/env/api/variant')) return json(200, { items: [VARIANT], ...PAGE });
      if (url.startsWith('/env/api/promotion/prm_1')) return json(200, PROMOTION);
      return undefined;
    },
  });
}

const simulateBody = (calls: Call[]) =>
  JSON.parse(
    calls.find((entry) => entry.url === '/env/api/discount/simulate')?.body ?? '{}',
  ) as Record<string, unknown>;

describe('discount simulator (F13 §12.6, slice F13.18)', () => {
  it('builds the simulate input from the cart builder', () => {
    const form = {
      ...emptyForm('chn_1'),
      email: 'jan@example.com',
      lines: [{ variant_id: 'var_1', name: 'Shirt', quantity: '2', price: '79.90' }],
      country: 'ba',
      shippingPrice: '10',
      codes: ['WELCOME10'],
      only: { id: 'prm_1', name: 'BF' },
    };
    expect(formProblems(form)).toEqual([]);
    expect(toSimulateInput(form)).toEqual({
      channel: 'chn_1',
      customer_email: 'jan@example.com',
      customer_group_ids: [],
      lines: [{ variant_id: 'var_1', quantity: 2, base_unit_price_override: '79.90' }],
      shipping: { country: 'BA', price_override: '10' },
      voucher_codes: ['WELCOME10'],
      include_drafts: false,
      ignore_limits: false,
      promotion_ids_only: ['prm_1'],
    });
    expect(
      formProblems({
        ...form,
        email: 'nope',
        country: 'BIH',
        shippingPrice: '-1',
        lines: [{ variant_id: 'var_1', name: 'Shirt', quantity: '0', price: '1,5' }],
      }),
    ).toEqual(['lines.0.quantity', 'lines.0.price', 'email', 'country', 'shipping']);
    expect(formProblems(emptyForm('chn_1'))).toEqual(['lines']);
  });

  it('runs a cart and explains what applied and what did not', async () => {
    const calls: Call[] = [];
    render(`${BASE}/promotions/simulator`, ['discounts:read'], calls);
    const run = await screen.findByRole('button', { name: 'Simulate' });
    expect((run as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByRole('combobox', { name: 'Add a product' }), 'shirt');
    await userEvent.click(await screen.findByRole('option', { name: /Linen shirt · M/ }));
    const quantity = screen.getByLabelText('Quantity of Linen shirt · M');
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '2');
    await userEvent.type(screen.getByLabelText('Code'), 'welcome 10{Enter}');
    await userEvent.click(run);
    expect(simulateBody(calls)).toMatchObject({
      channel: 'chn_pl_prod',
      lines: [{ variant_id: 'var_1', quantity: 2 }],
      voucher_codes: ['WELCOME10'],
      include_drafts: false,
      promotion_ids_only: [],
    });
    expect(await screen.findByText('Applied discounts')).toBeTruthy();
    expect(screen.getAllByText('Spend 200, save 10 %').length).toBeGreaterThan(0);
    expect(screen.getByText('Not valid')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Why not?' }));
    expect(await screen.findByText('No product in the cart qualifies.')).toBeTruthy();
    expect(screen.getByText('Draft')).toBeTruthy();
  });

  it('tests one promotion, its draft counted as live', async () => {
    const calls: Call[] = [];
    render(`${BASE}/promotions/simulator?promotion=prm_1`, ['discounts:read'], calls);
    expect(await screen.findByText('Only this promotion: Black Friday suits')).toBeTruthy();
    await userEvent.type(screen.getByRole('combobox', { name: 'Add a product' }), 'shirt');
    await userEvent.click(await screen.findByRole('option', { name: /Linen shirt · M/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Simulate' }));
    expect(simulateBody(calls)).toMatchObject({
      include_drafts: true,
      promotion_ids_only: ['prm_1'],
    });
  });

  it('opens the simulator from a promotion', async () => {
    const calls: Call[] = [];
    const { router } = render(`${BASE}/promotions/prm_1`, ['discounts:read'], calls);
    await userEvent.click(await screen.findByRole('button', { name: 'Test' }));
    expect(router.state.location.pathname).toBe(`${BASE}/promotions/simulator`);
    expect(router.state.location.search).toEqual({ promotion: 'prm_1' });
  });
});
