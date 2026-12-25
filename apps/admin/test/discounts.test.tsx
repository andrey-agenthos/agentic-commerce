import { screen } from '@testing-library/react';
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
  total_count: 1,
  total_count_is_estimate: false,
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

const SETTINGS = {
  max_codes_per_checkout: 1,
  voucher_reservation_ttl_minutes: 30,
  release_redemption_on_order_cancel: true,
  keep_inactive_codes_attached: true,
  near_miss_max_gap_percent: 50,
  near_miss_max_hints: 2,
  exclusive_scenario_limit: 8,
  catalogue_price_cache_enabled: true,
  gift_cards_discountable: false,
  gift_card_code_length: 16,
  gift_card_code_prefix: null,
  gift_card_code_group_size: 4,
  gift_card_require_pin: false,
  gift_card_expiry_type: 'never',
  gift_card_expiry_period_value: null,
  gift_card_expiry_period_unit: null,
  gift_card_expiry_fixed_date: null,
  gift_card_min_expiry_months: null,
  promotional_gift_card_expiry_months: null,
  gift_card_issue_on: 'payment',
  gift_card_open_amount_limits: {},
  gift_card_max_balance: {},
  gift_card_expiry_reminder_days: [],
  balance_check_rate_limit_per_ip_per_hour: 20,
  store_credit_enabled: true,
  store_credit_default_expiry_months: null,
  store_credit_refund_expiry_months: null,
  store_credit_reason_codes: [],
  store_credit_adjust_approval_threshold: {},
  updated_at: '2026-01-01T00:00:00.000Z',
  version: 1,
};

const BASE = '/demo/webshop/production';

function render(path: string, permissions: string[], promotion: object = PROMOTION) {
  return renderDashboard(path, {
    permissions,
    handle: (url) => {
      if (url.startsWith('/env/api/discount-settings')) return json(200, SETTINGS);
      if (url.startsWith('/env/api/promotion/prm_1')) return json(200, promotion);
      if (url.startsWith('/env/api/promotion')) return json(200, { items: [PROMOTION], ...PAGE });
      return undefined;
    },
  });
}

describe('discounts (F13)', () => {
  it('lists promotions', async () => {
    render(`${BASE}/promotions`, ['discounts:read', 'discounts:write']);
    expect(await screen.findByText('Black Friday suits')).toBeTruthy();
  });

  it('opens a draft promotion with its lifecycle actions', async () => {
    render(`${BASE}/promotions/prm_1`, ['discounts:read', 'discounts:write', 'discounts:publish']);
    expect(await screen.findByRole('heading', { name: 'Black Friday suits' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Activate' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeTruthy();
  });

  it('hides activation and saving without the permissions', async () => {
    render(`${BASE}/promotions/prm_1`, ['discounts:read']);
    expect(await screen.findByRole('heading', { name: 'Black Friday suits' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows a loyalty tier promotion read-only, managed by Loyalty (F20.7)', async () => {
    render(`${BASE}/promotions/prm_1`, ['discounts:read', 'discounts:write', 'discounts:publish'], {
      ...PROMOTION,
      external_reference: 'loyalty_tier_free_shipping:ltr_gold',
    });
    expect(await screen.findByTestId('managed-by-loyalty')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows the discount settings', async () => {
    render(`${BASE}/settings/discounts`, ['discounts:read', 'discounts:write']);
    expect(await screen.findByRole('heading', { name: 'Discounts' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Prices and gift cards' })).toBeTruthy();
    // The save bar is there only while something is changed.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
