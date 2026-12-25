import { renderDashboard } from './dashboard-fixture';

// Fixtures of the loyalty dashboard tests (F20 §12): API rows and a fake API answering them.

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });
export const BASE = '/demo/webshop/production';

export const PROGRAM = {
  id: 'lpg_1',
  status: 'draft',
  name: 'Olymp Club',
  points_name: 'stars',
  points_name_singular: 'star',
  enrollment_mode: 'automatic',
  require_marketing_consent_to_enroll: false,
  allow_guest_earning_claim: true,
  guest_claim_lookback_days: 90,
  earn_basis_tax_mode: 'net',
  earn_include_shipping: false,
  earn_exclude_gift_card_tender: true,
  earn_exclude_store_credit_tender: false,
  earn_excluded_product_kinds: ['gift_card'],
  earn_trigger: 'order_paid',
  rounding_mode: 'floor',
  pending_mode: 'return_window',
  pending_days: 0,
  delivery_fallback_days: 14,
  expiry_policy: 'fixed_lot',
  expiry_months: 12,
  inactivity_months: null,
  inactivity_activity_types: ['earn_purchase', 'redeem'],
  expiry_warning_days: [30, 7],
  negative_balance_policy: 'allow_debt',
  max_points_per_order: null,
  max_balance: null,
  restore_points_on_order_cancel: true,
  restore_points_on_refund: true,
  restored_expired_grace_days: 30,
  tier_metric: 'points',
  tier_period: 'rolling_12_months',
  tier_count_adjustments: false,
  tier_spend_currency: null,
  tier_retention_months: 12,
  tier_grace_days: 30,
  tier_downgrade_mode: 'to_qualified',
  liability_currency: 'PLN',
  liability_point_value_amount: '0.0100',
  expected_breakage_percent: null,
  terms_url: null,
  description: null,
  launched_at: null,
  paused_at: null,
  channels: [
    {
      channel_id: 'chn_pl_prod',
      currency: 'PLN',
      is_enabled: true,
      is_redemption_enabled: true,
      earn_points_per_unit: '12.0000',
      point_value_amount: '0.0100',
      min_redeem_points: 0,
      redeem_step_points: 1,
      max_redeem_percent_of_order: '100.0000',
      min_order_amount_for_redeem: null,
      return_rate_percent: '12.00',
      version: 1,
      updated_at: '2026-12-20T10:00:00.000Z',
    },
  ],
  member_counts: { active: 2, suspended: 0, opted_out: 1, closed: 0 },
  metadata: {},
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};
export const MEMBER = {
  id: 'lmb_1',
  customer_id: 'cus_1',
  customer: { email: 'ana@example.com', first_name: 'Ana', last_name: 'Kovač' },
  status: 'active',
  enrolled_at: '2026-12-20T10:00:00.000Z',
  enrollment_source: 'auto_signup',
  suspended_reason: null,
  opted_out_at: null,
  closed_at: null,
  balance_available: 120,
  balance_pending: 30,
  balance_held: 0,
  points_debt: 0,
  lifetime_points_earned: 150,
  lifetime_points_redeemed: 0,
  lifetime_points_expired: 0,
  tier_id: null,
  tier_achieved_at: null,
  tier_valid_until: null,
  tier_grace_until: null,
  tier_locked_until: null,
  tier_qualifying_value: '0',
  next_expiry_on: null,
  next_expiry_points: null,
  last_activity_at: null,
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};
export const PAGE_INFO = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

export const RULE = {
  id: 'ler_1',
  name: 'purchase',
  description: null,
  rule_type: 'purchase',
  award_mode: 'per_currency_unit',
  points_fixed: null,
  points_per_unit_override: null,
  multiplier: null,
  scope: 'order',
  conditions: {},
  stacking: 'max',
  priority: 100,
  is_active: true,
  starts_at: null,
  ends_at: null,
  cap_count_per_member: null,
  cap_points_per_member: null,
  cap_period: null,
  budget_points_total: null,
  awarded_points_total: 1200,
  awarded_count: 3,
  pending_override: 'program_default',
  expiry_months_override: null,
  show_in_storefront: true,
  storefront_action: null,
  is_system: true,
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};

export const TIER = {
  id: 'ltr_1',
  program_id: 'lpg_1',
  name: 'Base',
  description: null,
  rank: 0,
  threshold_value: '0',
  retention_threshold_value: null,
  is_invite_only: false,
  earn_multiplier: '1.000',
  benefits: {},
  color_hex: null,
  icon_asset_id: null,
  free_shipping_promotion_id: null,
  status: 'active',
  member_count: 12,
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};

export const REWARD = {
  id: 'lrw_1',
  name: 'Majica',
  description: null,
  reward_type: 'custom',
  points_cost: 300,
  value_by_currency: null,
  percent_value: null,
  max_discount_by_currency: null,
  free_product_variant_ids: [],
  voucher_template_id: null,
  voucher_validity_days: 90,
  min_order_by_currency: null,
  redeem_in: 'account',
  channel_ids: null,
  tier_ids: null,
  min_tier_rank: null,
  max_per_member: null,
  limit_period: null,
  stock_total: 5,
  redeemed_count: 1,
  refund_points_on_expiry: false,
  status: 'active',
  starts_at: null,
  ends_at: null,
  sort: 0,
  fulfillment_instructions: null,
  image_asset_id: null,
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};

export const REDEMPTION = {
  id: 'lrd_1',
  member_id: 'lmb_1',
  customer_id: 'cus_1',
  reward_id: 'lrw_1',
  reward_name: 'Majica',
  redemption_type: 'custom',
  status: 'pending_fulfillment',
  points: 300,
  points_restored: 0,
  channel_id: null,
  currency: 'BAM',
  discount_amount: null,
  checkout_id: null,
  order_id: null,
  voucher_code_id: null,
  gift_card_id: null,
  store_credit_account_id: null,
  issued_expires_at: null,
  ledger_entry_id: 'lle_1',
  fulfilled_note: null,
  cancel_reason: null,
  created_at: '2026-12-21T10:00:00.000Z',
  updated_at: '2026-12-21T10:00:00.000Z',
};

export const REFERRAL_PROGRAM = {
  id: 'rfp_1',
  loyalty_program_id: 'lpg_1',
  status: 'active',
  referrer_reward: { type: 'points', points: 500 },
  referee_reward: { type: 'store_credit', amount_by_currency: { PLN: '5.00' } },
  referee_reward_timing: 'on_signup',
  min_order_by_currency: { PLN: '100.00' },
  require_return_window_passed: true,
  qualification_window_days: 60,
  new_customers_only: true,
  max_rewards_per_referrer: null,
  cap_period: null,
  fraud_settings: {
    block_disposable_email: true,
    normalize_email: true,
    checks: {},
    velocity: { max_referrals_per_referrer_per_day: 10 },
    weights: {},
    hold_threshold: 40,
    reject_threshold: 80,
    auto_reject: false,
  },
  code_prefix: null,
  code_length: 8,
  share_url_template: '{storefront_url}/?ref={code}',
  share_message: null,
  allow_invites_by_email: false,
  terms_url: null,
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};

export const REFERRAL = {
  id: 'rfl_1',
  code: 'ANNA7KQ2',
  referrer_customer_id: 'cus_1',
  referee_customer_id: 'cus_2',
  referrer: { first_name: 'Anna', last_name: 'Kos', email: 'anna@example.com' },
  referee: { first_name: null, last_name: null, email: 'nina@mailinator.com' },
  referee_email: 'nina@mailinator.com',
  source: 'code_at_signup',
  status: 'on_hold',
  qualifying_order_id: 'ord_1',
  qualifies_at: null,
  qualified_at: null,
  rewarded_at: null,
  rejected_at: null,
  expires_at: '2027-02-20T10:00:00.000Z',
  fraud_score: 30,
  fraud_signals: [{ signal: 'disposable_email', weight: 30, detail: 'mailinator.com' }],
  review_decision: null,
  review_note: null,
  rejected_reason: null,
  referrer_reward: { type: 'points', points: 500 },
  referee_reward: { type: 'none' },
  referee_reward_issued_at: null,
  referee_voucher_code_id: 'vcc_1',
  referrer_store_credit: null,
  referee_store_credit: null,
  version: 1,
  created_at: '2026-12-21T10:00:00.000Z',
  updated_at: '2026-12-21T10:00:00.000Z',
};

/** A registered customer as `customer.list` answers. */
export const CUSTOMER = {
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
    ltv: { amount: '0.00', currency: 'PLN' },
    aov: { amount: '0.00', currency: 'PLN' },
    spend_by_currency: [],
    first_order_at: null,
    last_order_at: null,
    returns_count: 0,
    refunded: { amount: '0.00', currency: 'PLN' },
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

export const REFERRAL_CODE = {
  id: 'rfc_1',
  customer_id: 'cus_1',
  customer: { first_name: 'Anna', last_name: 'Kos', email: 'anna@example.com' },
  code: 'ANNA7KQ2',
  is_vanity: false,
  status: 'active',
  click_count: 10,
  signup_count: 4,
  qualified_count: 2,
  rewarded_count: 1,
  last_click_at: null,
  created_at: '2026-12-20T10:00:00.000Z',
};

export const FLOW = {
  earned: 1200,
  earned_by_rule_type: { purchase: 1200 },
  reversed: 0,
  redeemed: 300,
  redeemed_by_type: {
    checkout_points: 0,
    checkout_reward: 0,
    account_voucher: 0,
    gift_card: 0,
    store_credit: 0,
    custom: 300,
  },
  expired: 100,
  adjusted: 0,
  written_off: 0,
  net_change: 800,
  breakage_rate: '25.00',
  redemption_rate: '25.00',
  members_enrolled: 2,
  active_members: 2,
};
export const MONEY = (amount: string) => ({ amount, currency: 'PLN' });
export const KPI = {
  from: '2026-11-25',
  to: '2026-12-24',
  members_total: 3,
  members_new: 2,
  active_members: 2,
  points_earned: 1200,
  points_redeemed: 300,
  redemption_rate: '25.00',
  breakage_rate: '25.00',
  points_cost: MONEY('12.00'),
  member_orders: 4,
  member_revenue: MONEY('300.00'),
  total_revenue: MONEY('400.00'),
  member_revenue_share: '75.00',
  repeat_rate_members: '50.00',
  repeat_rate_others: '20.00',
  currencies_without_rate: ['CHF'],
};
export const OVERVIEW = {
  period: '30d',
  current: KPI,
  previous: { ...KPI, from: '2026-10-26', to: '2026-11-24', points_redeemed: 0 },
  liability: {
    outstanding_points: 1_000_000,
    liability: MONEY('50000.00'),
    expected_liability: MONEY('40000.00'),
  },
  alerts: {
    referrals_on_hold: 1,
    custom_rewards_pending: 2,
    members_with_debt: 0,
    rules_budget_exhausted: 0,
  },
  top_rules: [{ rule_id: 'ler_1', name: 'purchase', rule_type: 'purchase', points: 1200 }],
  top_rewards: [{ reward_id: 'lrw_1', name: 'Majica', redemptions: 1, points: 300 }],
  referral_funnel: { clicks: 10, signups: 4, qualified: 2, rewarded: 1 },
  is_test_data: false,
};
export const LIABILITY = {
  as_of: '2026-12-24',
  as_of_time: '2026-12-24T10:00:00.000Z',
  outstanding_points: 1_000_000,
  pending_points: 0,
  available_points: 1_000_000,
  debt_points: 0,
  point_value: MONEY('0.0500'),
  liability: MONEY('50000.00'),
  expected_breakage_percent: '20.0000',
  expected_liability: MONEY('40000.00'),
  expiring: [{ month: '2026-12', points: 200, amount: '10.00' }],
  expiring_later_points: 999_800,
  never_expiring_points: 0,
  by_group: [] as unknown[],
  is_test_data: false,
};
export const GROUP = {
  key: 'ltr_1',
  label: 'Base',
  channel_ids: [],
  members: 1,
  outstanding_points: 1_000_000,
  pending_points: 0,
  available_points: 1_000_000,
  debt_points: 0,
  point_value: MONEY('0.0500'),
  liability: MONEY('50000.00'),
  expected_liability: MONEY('40000.00'),
};
export const BREAKDOWN = {
  from: '2026-01-01',
  to: '2026-12-24',
  granularity: 'month',
  series: [{ start: '2026-12-01', ...FLOW }],
  totals: FLOW,
};
export const TIER_REPORT = {
  as_of: '2026-12-24',
  tiers: [
    { tier_id: 'ltr_1', name: 'Base', rank: 0, status: 'active', members: 2 },
    { tier_id: 'ltr_2', name: 'Gold', rank: 1, status: 'active', members: 1 },
  ],
  members_without_tier: 0,
  movements: [
    { days: 30, upgrades: 1, downgrades: 0, matrix: [] },
    {
      days: 90,
      upgrades: 1,
      downgrades: 0,
      matrix: [{ from_tier_id: 'ltr_1', to_tier_id: 'ltr_2', count: 1 }],
    },
  ],
};

export const RULE_REPORT = {
  from: '2026-09-26',
  to: '2026-12-24',
  rules: [
    {
      rule_id: null,
      name: null,
      rule_type: 'purchase',
      awards: 4,
      members: 2,
      points: 1200,
      cost: MONEY('12.00'),
      attribution: 'order',
      orders: 4,
      revenue: MONEY('300.00'),
      revenue_per_cost: '25.00',
    },
  ],
  currencies_without_rate: [],
  is_test_data: false,
};
export const SIMULATION = {
  from: '2026-09-25T10:00:00.000Z',
  to: '2026-12-24T10:00:00.000Z',
  days: 90,
  source: 'order_history',
  orders_evaluated: 12,
  truncated: false,
  points_issued_current: 3000,
  points_issued_proposed: 3000,
  est_cost_current: MONEY('30.00'),
  est_cost_proposed: MONEY('30.00'),
  est_monthly_cost_current: MONEY('10.00'),
  est_monthly_cost_proposed: MONEY('10.00'),
  tier_distribution_current: [],
  tier_distribution_proposed: [],
  assumptions: ['all_orders_earn'],
};

export type Call = { url: string; body: unknown };
export type Handle = (url: string, init?: RequestInit) => Response | undefined;

/**
 * Renders `path` (default the loyalty page) with a fake loyalty API; `handle` answers first, so a
 * test can change one answer or keep state between calls; `outside` answers other modules' calls.
 */
export function renderLoyalty(
  program: unknown,
  permissions: string[],
  calls: Call[] = [],
  options: { path?: string; handle?: Handle; outside?: Handle } = {},
) {
  return renderDashboard(options.path ?? `${BASE}/loyalty`, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/loyalty') && !url.startsWith('/env/api/referrals')) {
        return options.outside?.(url, init);
      }
      calls.push({
        url,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
      const own = options.handle?.(url, init);
      if (own !== undefined) return own;
      if (url.startsWith('/env/api/loyalty/reports/overview')) return json(200, OVERVIEW);
      if (url.startsWith('/env/api/loyalty/reports/tiers')) return json(200, TIER_REPORT);
      if (url.startsWith('/env/api/loyalty/reports/breakdown')) return json(200, BREAKDOWN);
      if (url.startsWith('/env/api/loyalty/reports/liability')) {
        return json(200, {
          ...LIABILITY,
          by_group: url.includes('group_by=tier') ? [GROUP] : [],
        });
      }
      if (url.startsWith('/env/api/loyalty/reports/rules')) return json(200, RULE_REPORT);
      if (url.startsWith('/env/api/loyalty/program/simulate')) return json(200, SIMULATION);
      if (url.startsWith('/env/api/loyalty/program/activate')) {
        return json(200, { ...PROGRAM, status: 'active', enrolled_count: 2 });
      }
      if (url.startsWith('/env/api/loyalty/program') && init?.method === 'POST') {
        return json(201, PROGRAM);
      }
      if (url.startsWith('/env/api/loyalty/program')) {
        return program === null
          ? json(404, { errors: [{ code: 'NOT_FOUND', message: 'Not found' }] })
          : json(200, program);
      }
      if (url.startsWith('/env/api/loyalty/points/adjust')) {
        return json(200, {
          ledger_entry_id: 'lle_1',
          balance_after: { available: 370, pending: 0, held: 0 },
        });
      }
      if (url.includes('/suspend')) return json(200, { ...MEMBER, status: 'suspended' });
      if (url.startsWith('/env/api/referrals/program') && init?.method === 'POST') {
        return json(201, REFERRAL_PROGRAM);
      }
      if (url.startsWith('/env/api/referrals/program')) {
        return json(200, REFERRAL_PROGRAM);
      }
      if (url.startsWith('/env/api/referrals/codes/')) {
        return json(200, { ...REFERRAL_CODE, code: 'ANNA-FIT', is_vanity: true });
      }
      if (url.startsWith('/env/api/referrals/codes')) {
        return json(200, { items: [REFERRAL_CODE], page_info: PAGE_INFO });
      }
      if (url.includes('/reject')) {
        return json(200, { ...REFERRAL, status: 'rejected', referee_voucher_revoked: true });
      }
      if (url === '/env/api/referrals' && init?.method === 'POST') {
        return json(201, { ...REFERRAL, status: 'pending', source: 'admin' });
      }
      if (url.includes('/approve'))
        return json(200, { ...REFERRAL, status: 'awaiting_qualification' });
      if (url.startsWith('/env/api/referrals')) {
        return json(200, { items: [REFERRAL], page_info: PAGE_INFO });
      }
      if (url.startsWith('/env/api/loyalty/rewards') && init?.method === 'POST') {
        return json(201, { ...REWARD, id: 'lrw_2' });
      }
      if (url.startsWith('/env/api/loyalty/rewards')) {
        return json(200, { items: [REWARD], page_info: PAGE_INFO });
      }
      if (url.startsWith('/env/api/loyalty/redemptions') && url.includes('/fulfil')) {
        return json(200, { ...REDEMPTION, status: 'fulfilled' });
      }
      if (url.startsWith('/env/api/loyalty/redemptions')) {
        return json(200, { items: [REDEMPTION], page_info: PAGE_INFO });
      }
      if (url.startsWith('/env/api/loyalty/tiers') && init?.method === 'POST') {
        return json(201, { ...TIER, id: 'ltr_2', name: 'Gold', rank: 1, member_count: 0 });
      }
      if (url.startsWith('/env/api/loyalty/tiers')) {
        return json(200, { items: [TIER], page_info: PAGE_INFO });
      }
      if (url.startsWith('/env/api/loyalty/earn-rules') && init?.method === 'POST') {
        return json(201, { ...RULE, id: 'ler_2', is_system: false });
      }
      if (url.startsWith('/env/api/loyalty/earn-rules')) {
        return json(200, { items: [RULE], page_info: PAGE_INFO });
      }
      return json(200, { items: [MEMBER], page_info: PAGE_INFO });
    },
  });
}
