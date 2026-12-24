import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';

const PROGRAM = {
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
const MEMBER = {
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
const PAGE_INFO = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

const RULE = {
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

const TIER = {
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
  status: 'active',
  member_count: 12,
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};

const REWARD = {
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
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};

const REDEMPTION = {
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

const REFERRAL_PROGRAM = {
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
  terms_url: null,
  version: 1,
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
};

const REFERRAL = {
  id: 'rfl_1',
  code: 'ANNA7KQ2',
  referrer_customer_id: 'cus_1',
  referee_customer_id: 'cus_2',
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
  version: 1,
  created_at: '2026-12-21T10:00:00.000Z',
  updated_at: '2026-12-21T10:00:00.000Z',
};

const FLOW = {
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
const KPI = {
  from: '2026-11-25',
  to: '2026-12-24',
  members_total: 3,
  members_new: 2,
  active_members: 2,
  points_earned: 1200,
  points_redeemed: 300,
  redemption_rate: '25.00',
  breakage_rate: '25.00',
};
const MONEY = (amount: string) => ({ amount, currency: 'PLN' });
const OVERVIEW = {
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
const LIABILITY = {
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
const GROUP = {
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
const BREAKDOWN = {
  from: '2026-01-01',
  to: '2026-12-24',
  granularity: 'month',
  series: [{ start: '2026-12-01', ...FLOW }],
  totals: FLOW,
};
const TIER_REPORT = {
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

type Call = { url: string; body: unknown };

function render(program: unknown, permissions: string[], calls: Call[] = []) {
  return renderDashboard(`${BASE}/loyalty`, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/loyalty') && !url.startsWith('/env/api/referrals')) {
        return undefined;
      }
      calls.push({
        url,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
      if (url.startsWith('/env/api/loyalty/reports/overview')) return json(200, OVERVIEW);
      if (url.startsWith('/env/api/loyalty/reports/tiers')) return json(200, TIER_REPORT);
      if (url.startsWith('/env/api/loyalty/reports/breakdown')) return json(200, BREAKDOWN);
      if (url.startsWith('/env/api/loyalty/reports/liability')) {
        return json(200, {
          ...LIABILITY,
          by_group: url.includes('group_by=tier') ? [GROUP] : [],
        });
      }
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

describe('loyalty dashboard (F20 §12)', () => {
  it('sets up a draft program when there is none', async () => {
    const calls: Call[] = [];
    render(null, ['loyalty:read', 'loyalty:write'], calls);
    const form = await screen.findByTestId('loyalty-setup');
    await userEvent.type(within(form).getByLabelText('Program name'), 'Olymp Club');
    await userEvent.click(within(form).getByRole('button', { name: 'Create program' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/program' && call.body !== null)?.body,
      ).toMatchObject({ name: 'Olymp Club', points_name: 'points', enrollment_mode: 'automatic' });
    });
  });

  it('activates with the backfill and flags a high-cost channel', async () => {
    const calls: Call[] = [];
    render(PROGRAM, ['loyalty:read', 'loyalty:write', 'customers:read'], calls);
    expect(await screen.findByTestId('loyalty-overview')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Activate' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Activate' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.includes('/activate'))?.body).toEqual({
        backfill_existing_customers: true,
      });
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    const channels = await screen.findByTestId('loyalty-channels');
    expect(within(channels).getByText('High cost')).toBeTruthy();
  });

  it('lists members and suspends one with a reason', async () => {
    const calls: Call[] = [];
    render(
      { ...PROGRAM, status: 'active' },
      ['loyalty:read', 'loyalty:write', 'customers:read'],
      calls,
    );
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Members' }));
    const table = await screen.findByTestId('loyalty-members');
    expect(within(table).getByText('Ana Kovač · ana@example.com')).toBeTruthy();
    await userEvent.click(within(table).getByRole('button', { name: 'Suspend' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'fraud');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    await waitFor(() => {
      const call = calls.find((entry) => entry.url.includes('/suspend'));
      expect(call?.url).toContain('/loyalty/members/lmb_1/suspend');
      expect(call?.body).toEqual({ reason: 'fraud' });
    });
  });

  it('adjusts points with a reason', async () => {
    const calls: Call[] = [];
    render(
      { ...PROGRAM, status: 'active' },
      ['loyalty:read', 'loyalty:write', 'loyalty:adjust_points', 'customers:read'],
      calls,
    );
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Members' }));
    const table = await screen.findByTestId('loyalty-members');
    await userEvent.click(within(table).getByRole('button', { name: 'Adjust points' }));
    const form = await screen.findByTestId('loyalty-adjust');
    await userEvent.type(within(form).getByLabelText('Points'), '250');
    expect(form.textContent).toContain('New available balance: 370');
    await userEvent.click(within(form).getByRole('button', { name: 'Adjust' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.includes('/points/adjust'))?.body).toMatchObject({
        customer_id: 'cus_1',
        points: 250,
        reason_code: 'goodwill',
        available_immediately: true,
      });
    });
  });

  it('adds a ×2 order campaign as an earn rule', async () => {
    const calls: Call[] = [];
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'loyalty:write'], calls);
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Earn rules' }));
    const list = await screen.findByTestId('loyalty-rules');
    expect(await within(list).findByText('Base rate per channel')).toBeTruthy();
    await userEvent.click(within(list).getByRole('button', { name: 'New rule' }));
    const form = await screen.findByTestId('loyalty-rule-form');
    await userEvent.type(within(form).getByLabelText('Name'), 'Winter ×2');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/earn-rules' && call.body !== null)
          ?.body,
      ).toMatchObject({
        rule_type: 'purchase',
        name: 'Winter ×2',
        award_mode: 'multiplier',
        multiplier: '2',
        scope: 'order',
        stacking: 'max',
      });
    });
  });

  it('adds a review rule with conditions and a monthly cap', async () => {
    const calls: Call[] = [];
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'loyalty:write'], calls);
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Earn rules' }));
    const list = await screen.findByTestId('loyalty-rules');
    await userEvent.click(await within(list).findByRole('button', { name: 'New rule' }));
    const form = await screen.findByTestId('loyalty-rule-form');
    await userEvent.type(within(form).getByLabelText('Name'), 'Review');
    await userEvent.click(within(form).getByRole('combobox', { name: 'Type' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Review' }));
    await userEvent.type(within(form).getByLabelText('Points'), '50');
    await userEvent.type(within(form).getByLabelText('Minimum review length (characters)'), '50');
    await userEvent.type(within(form).getByLabelText('Awards per member'), '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/earn-rules' && call.body !== null)
          ?.body,
      ).toMatchObject({
        rule_type: 'review',
        award_mode: 'fixed',
        points_fixed: 50,
        conditions: { review: { min_body_length: 50 } },
        cap_count_per_member: 5,
        cap_period: 'month',
      });
    });
  });

  it('adds a tier with a multiplier and benefits (F20.6)', async () => {
    const calls: Call[] = [];
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'loyalty:write'], calls);
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Tiers' }));
    const tab = await screen.findByTestId('loyalty-tiers');
    expect(await within(tab).findByText('12 members')).toBeTruthy();
    await userEvent.click(within(tab).getByRole('button', { name: 'New tier' }));
    const form = await screen.findByTestId('loyalty-tier-form');
    await userEvent.type(within(form).getByLabelText('Name'), 'Gold');
    await userEvent.type(within(form).getByLabelText('Qualifying threshold'), '3000');
    const multiplier = within(form).getByLabelText('Points multiplier');
    await userEvent.clear(multiplier);
    await userEvent.type(multiplier, '2');
    await userEvent.click(within(form).getByRole('checkbox', { name: 'Free shipping' }));
    await userEvent.type(within(form).getByLabelText('Bonus points on reaching the tier'), '100');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/tiers' && call.body !== null)?.body,
      ).toMatchObject({
        name: 'Gold',
        threshold_value: '3000',
        earn_multiplier: '2',
        benefits: { free_shipping: { enabled: true }, signup_bonus_on_reach: { points: 100 } },
      });
    });
  });

  it('adds an amount-off reward and marks a custom reward delivered (F20.8)', async () => {
    const calls: Call[] = [];
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'loyalty:write'], calls);
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Rewards' }));
    const tab = await screen.findByTestId('loyalty-rewards');
    expect(await within(tab).findByText('1 of 5')).toBeTruthy();
    const redemptions = await screen.findByTestId('loyalty-redemptions');
    await userEvent.click(
      await within(redemptions).findByRole('button', { name: 'Mark delivered' }),
    );
    await waitFor(() => {
      expect(calls.some((call) => call.url === '/env/api/loyalty/redemptions/lrd_1/fulfil')).toBe(
        true,
      );
    });
    await userEvent.click(within(tab).getByRole('button', { name: 'New reward' }));
    const form = await screen.findByTestId('loyalty-reward-form');
    await userEvent.type(within(form).getByLabelText('Name'), '10 KM popusta');
    await userEvent.type(within(form).getByLabelText('Points'), '1000');
    await userEvent.type(within(form).getByLabelText('Value (PLN)'), '10.00');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/rewards' && call.body !== null)?.body,
      ).toMatchObject({
        reward_type: 'fixed_amount_off',
        name: '10 KM popusta',
        points_cost: 1000,
        value_by_currency: { PLN: '10.00' },
      });
    });
  });

  it('changes the referral program and approves a held referral (F20.11)', async () => {
    const calls: Call[] = [];
    render(
      { ...PROGRAM, status: 'active' },
      ['loyalty:read', 'loyalty:write', 'loyalty:manage_referrals'],
      calls,
    );
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Referrals' }));
    const list = await screen.findByTestId('loyalty-referral-list');
    expect(await within(list).findByText('Waiting for review')).toBeTruthy();
    await userEvent.click(within(list).getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url === '/env/api/referrals/rfl_1/approve')).toBe(true);
    });
    const form = await screen.findByTestId('loyalty-referral-form');
    const points = within(form).getByLabelText('Points for the customer who refers');
    await userEvent.clear(points);
    await userEvent.type(points, '750');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/referrals/program' && call.body !== null)?.body,
      ).toMatchObject({
        referrer_reward: { type: 'points', points: 750 },
        referee_reward: { type: 'store_credit', amount_by_currency: { PLN: '5.00' } },
        min_order_by_currency: { PLN: '100.00' },
        expected_version: 1,
      });
    });
  });

  it('shows the overview KPIs, liability, alerts and top lists (F20.13)', async () => {
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'analytics:read']);
    const kpis = await screen.findByTestId('loyalty-kpis');
    expect(within(kpis).getByText('Points redeemed')).toBeTruthy();
    expect(within(kpis).getByText('Outstanding liability')).toBeTruthy();
    expect(kpis.textContent).toContain('50,000.00');
    expect(kpis.textContent).toContain('Expected after breakage');
    const alerts = screen.getByTestId('loyalty-alerts');
    expect(within(alerts).getByText('1 referral waits for review')).toBeTruthy();
    expect(within(alerts).getByText('2 rewards wait to be delivered')).toBeTruthy();
    expect(within(screen.getByTestId('loyalty-top-rewards')).getByText('Majica')).toBeTruthy();
    expect(within(screen.getByTestId('loyalty-funnel')).getByText('Link clicks')).toBeTruthy();
    expect(
      within(await screen.findByTestId('loyalty-overview-tiers')).getByText('Gold'),
    ).toBeTruthy();
  });

  it('reports liability by tier, the points flow and tier changes (F20.13)', async () => {
    const calls: Call[] = [];
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'analytics:read'], calls);
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Reports' }));
    const liability = await screen.findByTestId('loyalty-liability');
    expect(await within(liability).findByText('Outstanding points')).toBeTruthy();
    expect(liability.textContent).toContain('Expected after 20 % breakage');
    await userEvent.click(within(liability).getByRole('combobox', { name: 'Group by' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Tier' }));
    const groups = await screen.findByTestId('loyalty-liability-groups');
    expect(within(groups).getByText('Base')).toBeTruthy();
    expect(calls.some((call) => call.url.includes('group_by=tier'))).toBe(true);
    const flow = await screen.findByTestId('loyalty-flow-table');
    expect(within(flow).getByText('Total')).toBeTruthy();
    expect(flow.textContent).toContain('1,200');
    const movements = await screen.findByTestId('loyalty-movements');
    expect(within(movements).getByText('Gold')).toBeTruthy();
  });

  it('hides the liability report without analytics:read (F20.13)', async () => {
    const calls: Call[] = [];
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read'], calls);
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Reports' }));
    expect(
      await screen.findByText('The liability report needs the analytics:read permission as well.'),
    ).toBeTruthy();
    expect(await screen.findByTestId('loyalty-flow-table')).toBeTruthy();
    expect(calls.some((call) => call.url.includes('/reports/liability'))).toBe(false);
  });
});
