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

type Call = { url: string; body: unknown };

function render(program: unknown, permissions: string[], calls: Call[] = []) {
  return renderDashboard(`${BASE}/loyalty`, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/loyalty')) return undefined;
      calls.push({
        url,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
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
});
