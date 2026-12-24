import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { PROGRAM, renderLoyalty as render, type Call } from './loyalty-fixture';

describe('loyalty dashboard (F20 §12)', () => {
  it('offers the setup templates when there is no program (F20.15)', async () => {
    const { router } = render(null, ['loyalty:read', 'loyalty:write']);
    const templates = await screen.findByTestId('loyalty-templates');
    expect(within(templates).getByText('Reward repeat customers')).toBeTruthy();
    for (const name of ['Simple points', 'Tiered club', 'VIP by spend', 'Start from scratch']) {
      expect(within(templates).getByRole('button', { name: `Use ${name}` })).toBeTruthy();
    }
    await userEvent.click(within(templates).getByRole('button', { name: 'Use Tiered club' }));
    expect(await screen.findByTestId('loyalty-wizard')).toBeTruthy();
    expect(router.state.location.search).toMatchObject({ template: 'tiered' });
  });

  it('asks for loyalty:write before setting up', async () => {
    render(null, ['loyalty:read']);
    expect(
      await screen.findByText('Ask someone with the loyalty:write permission to set it up.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use Simple points' })).toBeNull();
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
    await userEvent.click(within(form).getByRole('combobox', { name: 'Reason' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Goodwill' }));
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
