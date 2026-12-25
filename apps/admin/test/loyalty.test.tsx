import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LoyaltyEarnRule } from '@commerce/contracts';
import { draftFromRule, ruleBody } from '../src/features/loyalty';
import {
  BASE,
  CUSTOMER,
  json,
  MEMBER,
  PAGE_INFO,
  PROGRAM,
  renderLoyalty as render,
  REWARD,
  RULE,
  TIER,
  type Call,
  type Handle,
} from './loyalty-fixture';

/** What the page hands to the browser as files while `action` runs. */
async function downloads(action: () => Promise<void>): Promise<string[]> {
  const blobs: Blob[] = [];
  const create: unknown = Reflect.get(URL, 'createObjectURL');
  const revoke: unknown = Reflect.get(URL, 'revokeObjectURL');
  URL.createObjectURL = (blob: Blob) => {
    blobs.push(blob);
    return '#file';
  };
  URL.revokeObjectURL = () => undefined;
  try {
    await action();
  } finally {
    Reflect.set(URL, 'createObjectURL', create);
    Reflect.set(URL, 'revokeObjectURL', revoke);
  }
  return Promise.all(blobs.map((blob) => blob.text()));
}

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
    await userEvent.type(within(dialog).getByLabelText(/Points for orders of the last/), '90');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Activate' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.includes('/activate'))?.body).toEqual({
        backfill_existing_customers: true,
        backfill_historical_orders_days: 90,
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

  it('limits a bonus to a tier and the second order, and previews it on an order (§12.5)', async () => {
    const calls: Call[] = [];
    const order = {
      id: 'ord_1',
      number: '1042',
      status: 'unfulfilled',
      origin: 'checkout',
      placed_at: '2026-12-20T10:00:00.000Z',
      customer: { id: 'cus_1', name: 'Ana Kovač', email: null, is_guest: false },
      channel: { id: 'chn_pl_prod', code: 'PL', slug: 'pl', color: null },
      charge_status: 'full',
      authorize_status: 'none',
      refund_status: 'none',
      shipment_status: 'none',
      total: { amount: '100.00', currency: 'PLN' },
      items_quantity: 1,
      delivery_type: 'shipping',
      shipping_method_name: null,
      tags: [],
      risk_level: 'low',
      is_on_hold: false,
      is_test: false,
      promised_delivery_max_on: null,
      external_reference: null,
      metadata: {},
      version: 1,
      created_at: '2026-12-20T10:00:00.000Z',
      updated_at: '2026-12-20T10:00:00.000Z',
    };
    render(
      { ...PROGRAM, status: 'active' },
      ['loyalty:read', 'loyalty:write', 'orders:read'],
      calls,
      {
        outside: (url) =>
          url.startsWith('/env/api/order')
            ? json(200, { items: [order], page_info: PAGE_INFO })
            : undefined,
        handle: (url) =>
          url === '/env/api/loyalty/earn-rules/preview'
            ? json(200, {
                order_id: 'ord_1',
                currency: 'PLN',
                basis_total: '100.00',
                tier: null,
                applies: true,
                points: 130,
                points_without_rule: 100,
                entries: [
                  {
                    rule_id: 'ler_1',
                    name: 'purchase',
                    points: 100,
                    is_previewed: false,
                    caps_applied: [],
                  },
                  {
                    rule_id: null,
                    name: 'Second order',
                    points: 30,
                    is_previewed: true,
                    caps_applied: [],
                  },
                ],
              })
            : undefined,
      },
    );
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Earn rules' }));
    const list = await screen.findByTestId('loyalty-rules');
    await userEvent.click(await within(list).findByRole('button', { name: 'New rule' }));
    const form = await screen.findByTestId('loyalty-rule-form');
    await userEvent.type(within(form).getByLabelText('Name'), 'Second order');
    await userEvent.click(within(form).getByRole('combobox', { name: 'Award' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Fixed points' }));
    await userEvent.type(within(form).getByLabelText('Points'), '30');
    await userEvent.click(await within(form).findByRole('checkbox', { name: 'Base' }));
    await userEvent.type(within(form).getByLabelText('Order number'), '2');
    const preview = within(form).getByTestId('loyalty-rule-preview');
    await userEvent.type(within(preview).getByRole('combobox', { name: 'Order' }), '1042');
    await userEvent.click(await screen.findByRole('option', { name: /1042/ }));
    expect(
      await within(preview).findByText('130 points with this rule, 100 without it'),
    ).toBeTruthy();
    const conditions = { tier_ids: ['ltr_1'], order_number_in_lifetime: { op: 'eq', value: 2 } };
    expect(
      calls.find((call) => call.url === '/env/api/loyalty/earn-rules/preview')?.body,
    ).toMatchObject({ order_id: 'ord_1', rule_type: 'purchase', points_fixed: 30, conditions });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/earn-rules' && call.body !== null)
          ?.body,
      ).toMatchObject({ points_fixed: 30, priority: 100, conditions });
    });
  });

  it('keeps the conditions it does not show and builds the social follow action', () => {
    const saved = {
      ...RULE,
      rule_type: 'purchase',
      award_mode: 'multiplier',
      multiplier: '2',
      scope: 'line',
      conditions: {
        segment_ids: ['seg_1'],
        min_order_amount: { EUR: '50.00', PLN: '100.00' },
        products: { include: { variant_ids: ['var_1'], category_ids: ['cat_1'] } },
      },
    } as unknown as LoyaltyEarnRule;
    const draft = { ...draftFromRule(saved, 'PLN'), minOrder: '' };
    expect(ruleBody(draft, saved, 'PLN').conditions).toEqual(
      expect.objectContaining({
        segment_ids: ['seg_1'],
        min_order_amount: { EUR: '50.00' },
        products: { include: { variant_ids: ['var_1'], category_ids: ['cat_1'] } },
      }),
    );
    const social = ruleBody(
      {
        ...draftFromRule(null, 'PLN'),
        type: 'social_follow',
        points: '15',
        url: 'https://instagram.com/club',
        capCount: '3',
      },
      null,
      'PLN',
    );
    expect(social).toMatchObject({
      award_mode: 'fixed',
      points_fixed: 15,
      cap_count_per_member: null,
      cap_period: null,
      conditions: { social: { network: 'instagram' } },
      storefront_action: { network: 'instagram', url: 'https://instagram.com/club', cta: null },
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

  it('edits the early access and free shipping of a tier and keeps what it does not show', async () => {
    const calls: Call[] = [];
    const gold = {
      ...TIER,
      id: 'ltr_gold',
      name: 'Gold',
      rank: 1,
      threshold_value: '1000',
      benefits: {
        free_shipping: {
          enabled: true,
          channel_ids: ['chn_pl_prod'],
          min_order_amount: { EUR: '20.00' },
        },
        early_access: { enabled: true, hours_before: 24, collection_ids: ['col_drops'] },
        custom_perks: [{ title: 'Priority support', description: 'By phone' }],
      },
    };
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'loyalty:write'], calls, {
      handle: (url, init) =>
        url.startsWith('/env/api/loyalty/tiers')
          ? init?.method === 'PATCH'
            ? json(200, gold)
            : json(200, { items: [TIER, gold], page_info: PAGE_INFO })
          : undefined,
    });
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Tiers' }));
    const tab = await screen.findByTestId('loyalty-tiers');
    await userEvent.click(
      (await within(tab).findAllByRole('button', { name: 'Edit' }))[1] as never,
    );
    const form = await screen.findByTestId('loyalty-tier-form');
    expect(within(form).getByRole('link', { name: 'Translations' }).getAttribute('href')).toContain(
      '/translations/loyalty_tier/ltr_gold',
    );
    expect(
      within(form).getByText('Early access for collections (empty: every product)'),
    ).toBeTruthy();
    await userEvent.type(within(form).getByLabelText('Free shipping from (PLN, optional)'), '100');
    const hours = within(form).getByLabelText('Early access (hours)');
    await userEvent.clear(hours);
    await userEvent.type(hours, '48');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/tiers/ltr_gold' && call.body !== null)
          ?.body,
      ).toMatchObject({
        icon_asset_id: null,
        benefits: {
          free_shipping: {
            enabled: true,
            channel_ids: ['chn_pl_prod'],
            min_order_amount: { EUR: '20.00', PLN: '100' },
          },
          early_access: { enabled: true, hours_before: 48, collection_ids: ['col_drops'] },
          custom_perks: [{ title: 'Priority support', description: 'By phone' }],
        },
      });
    });
  });

  it('edits a free-product reward: products, where it is used, limit and tier', async () => {
    const calls: Call[] = [];
    const reward = {
      ...REWARD,
      name: 'Shaker',
      reward_type: 'free_product',
      redeem_in: 'both',
      free_product_variant_ids: ['var_red', 'var_blue'],
    };
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'loyalty:write'], calls, {
      handle: (url, init) =>
        url.startsWith('/env/api/loyalty/rewards')
          ? json(200, init?.method === 'PATCH' ? reward : { items: [reward], page_info: PAGE_INFO })
          : undefined,
    });
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Rewards' }));
    const tab = await screen.findByTestId('loyalty-rewards');
    await userEvent.click(await within(tab).findByRole('button', { name: 'Edit' }));
    const form = await screen.findByTestId('loyalty-reward-form');
    await userEvent.click(within(form).getByRole('button', { name: 'Remove var_blue' }));
    await userEvent.click(within(form).getByRole('combobox', { name: 'Used in' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Checkout only' }));
    await userEvent.type(within(form).getByLabelText('Per member (optional)'), '1');
    await userEvent.click(within(form).getByRole('combobox', { name: 'Per' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Month' }));
    await userEvent.click(within(form).getByRole('checkbox', { name: 'Members can use it' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/loyalty/rewards/lrw_1' && call.body !== null)
          ?.body,
      ).toMatchObject({
        free_product_variant_ids: ['var_red'],
        redeem_in: 'checkout',
        max_per_member: 1,
        limit_period: 'month',
        min_tier_rank: null,
        status: 'inactive',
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

  const openReferrals = async (calls: Call[], handle?: Handle) => {
    render(
      { ...PROGRAM, status: 'active' },
      [
        'loyalty:read',
        'loyalty:write',
        'loyalty:manage_referrals',
        'customers:read',
        'discounts:read',
      ],
      calls,
      {
        ...(handle ? { handle } : {}),
        outside: (url) =>
          url.startsWith('/env/api/customer?')
            ? json(200, {
                items: [CUSTOMER, { ...CUSTOMER, id: 'cus_2', email: 'iva@example.com' }],
                page_info: PAGE_INFO,
              })
            : undefined,
      },
    );
    await screen.findByTestId('loyalty-overview');
    await userEvent.click(screen.getByRole('tab', { name: 'Referrals' }));
    return screen.findByTestId('loyalty-referral-list');
  };
  const sent = (calls: Call[], url: string) =>
    calls.filter((call) => call.url === url && call.body !== null).map((call) => call.body);

  it('changes every setting of the referral program (F20.11)', async () => {
    const calls: Call[] = [];
    await openReferrals(calls);
    await userEvent.click(screen.getByRole('tab', { name: 'Program settings' }));
    const form = await screen.findByTestId('loyalty-referral-form');
    const type = async (label: string, value: string) => {
      const field = within(form).getByLabelText(label);
      await userEvent.clear(field);
      await userEvent.type(field, value);
    };
    await type('Points', '750');
    await type('Most rewards per customer (optional)', '5');
    await type('Same delivery address', '0');
    await userEvent.click(
      within(form).getByLabelText('Customers may invite friends by e-mail from the shop'),
    );
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent(calls, '/env/api/referrals/program')[0]).toMatchObject({
        referrer_reward: { type: 'points', points: 750 },
        referee_reward: { type: 'store_credit', amount_by_currency: { PLN: '5.00' } },
        min_order_by_currency: { PLN: '100.00' },
        max_rewards_per_referrer: 5,
        cap_period: 'year',
        allow_invites_by_email: true,
        fraud_settings: { checks: { same_address: false }, hold_threshold: 40 },
        expected_version: 1,
      });
    });
  });

  it('reviews held referrals: details, approve, reject with the welcome code (F20.11)', async () => {
    const calls: Call[] = [];
    const list = await openReferrals(calls);
    expect(await within(list).findByText('Anna Kos · anna@example.com')).toBeTruthy();
    await userEvent.click(within(list).getByRole('button', { name: 'Details' }));
    const detail = await screen.findByTestId('loyalty-referral-detail');
    expect(within(detail).getByText('Throwaway e-mail address (mailinator.com)')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const reject = await screen.findByTestId('loyalty-referral-reject');
    await userEvent.type(within(reject).getByLabelText('Note (optional)'), 'Isti kupac');
    await userEvent.click(within(reject).getByRole('checkbox'));
    await userEvent.click(within(reject).getByRole('button', { name: 'Reject' }));
    await waitFor(() => {
      expect(sent(calls, '/env/api/referrals/rfl_1/reject')).toEqual([
        { reason: 'fraud', note: 'Isti kupac', revoke_referee_voucher: true },
      ]);
    });
    await userEvent.click(
      await within(list).findByRole('checkbox', { name: 'Select all waiting for review' }),
    );
    await userEvent.click(within(list).getByRole('button', { name: 'Approve selected' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url === '/env/api/referrals/rfl_1/approve')).toBe(true);
    });
  });

  it('filters the referrals and gives a referrer a readable code (F20.11)', async () => {
    const calls: Call[] = [];
    const list = await openReferrals(calls);
    await userEvent.click(await within(list).findByLabelText('Riskiest first'));
    await waitFor(() => {
      expect(
        calls.some((call) => decodeURIComponent(call.url).includes('"field":"fraud_score"')),
      ).toBe(true);
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Codes' }));
    const codes = await screen.findByTestId('loyalty-referral-codes');
    const row = (await within(codes).findByText('ANNA7KQ2')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Readable code' }));
    const dialog = await screen.findByTestId('loyalty-vanity-code');
    await userEvent.type(within(dialog).getByLabelText('Code'), 'anna-fit');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent(calls, '/env/api/referrals/codes/vanity')).toEqual([
        { customer_id: 'cus_1', code: 'ANNA-FIT' },
      ]);
    });
    await userEvent.click(await within(codes).findByRole('button', { name: 'New code' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'New code' }),
    );
    await waitFor(() => {
      expect(sent(calls, '/env/api/referrals/codes/regenerate')).toEqual([
        { customer_id: 'cus_1' },
      ]);
    });
  });

  it('adds a referral for a friend who forgot the code (F20.11)', async () => {
    const calls: Call[] = [];
    const list = await openReferrals(calls);
    await userEvent.click(within(list).getByRole('button', { name: 'Add a referral' }));
    const form = await screen.findByTestId('loyalty-referral-add');
    const submit = within(form).getByRole<HTMLButtonElement>('button', { name: 'Add a referral' });
    expect(submit.disabled).toBe(true);
    const pick = async (label: string, email: string) => {
      await userEvent.type(within(form).getByRole('combobox', { name: label }), 'an');
      await userEvent.click(await screen.findByRole('option', { name: new RegExp(email) }));
    };
    await pick('Referred by', 'anna@example.com');
    await pick('Friend', 'iva@example.com');
    await userEvent.click(submit);
    await waitFor(() => {
      expect(sent(calls, '/env/api/referrals')).toEqual([
        {
          referrer_customer_id: 'cus_1',
          referee_customer_id: 'cus_2',
          channel_id: PROGRAM.channels[0]?.channel_id,
          skip_fraud: true,
        },
      ]);
    });
  });

  it('shows the overview KPIs, liability, alerts and top lists (F20.13)', async () => {
    render({ ...PROGRAM, status: 'active' }, ['loyalty:read', 'analytics:read']);
    const kpis = await screen.findByTestId('loyalty-kpis');
    expect(within(kpis).getByText('Points redeemed')).toBeTruthy();
    expect(within(kpis).getByText('Outstanding liability')).toBeTruthy();
    expect(kpis.textContent).toContain('50,000.00');
    expect(kpis.textContent).toContain('Expected after breakage');
    expect(kpis.textContent).toContain('75% of all revenue');
    expect(kpis.textContent).toContain('Other customers: 20%');
    expect(screen.getByText(/Orders in CHF are not counted/)).toBeTruthy();
    // The chart: a column per bucket with its numbers, also for the keyboard.
    const chart = await screen.findByTestId('loyalty-overview-flow');
    const column = within(chart).getByRole('button', { name: /Earned 1,200, Redeemed 300/ });
    await userEvent.hover(column);
    expect(within(within(chart).getByRole('status')).getByText('Expired')).toBeTruthy();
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
    expect(screen.getByTestId('loyalty-breakage')).toBeTruthy();
    const rules = screen.getByTestId('loyalty-rule-return');
    expect(await within(rules).findByText('25×')).toBeTruthy();
    const files = await downloads(async () => {
      await userEvent.click(within(rules).getByRole('button', { name: 'Download CSV' }));
    });
    expect(files[0]?.split('\r\n')[1]).toBe('Purchase,4,2,1200,12.00,4,300.00,25.00,PLN');
  });

  it('changes several members at once and lists who was refused (F20.15)', async () => {
    const calls: Call[] = [];
    const second = {
      ...MEMBER,
      id: 'lmb_2',
      customer_id: 'cus_2',
      customer: { ...MEMBER.customer, first_name: '=Bo', last_name: 'Ilić' },
    };
    render(
      { ...PROGRAM, status: 'active' },
      [
        'loyalty:read',
        'loyalty:write',
        'loyalty:adjust_points',
        'loyalty:export',
        'customers:read',
      ],
      calls,
      {
        path: `${BASE}/loyalty?tab=members`,
        handle: (url) => {
          if (url.startsWith('/env/api/loyalty/members?')) {
            return json(200, { items: [MEMBER, second], page_info: PAGE_INFO });
          }
          if (url.startsWith('/env/api/loyalty/points/adjust-bulk')) {
            return json(200, {
              succeeded: 1,
              failed: 1,
              results: [
                {
                  index: 0,
                  ok: true,
                  ledger_entry_id: 'lle_1',
                  balance_after: { available: 10, pending: 0, held: 0 },
                  error: null,
                },
                {
                  index: 1,
                  ok: false,
                  ledger_entry_id: null,
                  balance_after: null,
                  error: { code: 'LOYALTY_INSUFFICIENT_POINTS', field: null, reason: null },
                },
              ],
            });
          }
          return undefined;
        },
      },
    );
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select all shown' }));
    const bar = await screen.findByTestId('loyalty-bulk');
    expect(within(bar).getByText('2 selected')).toBeTruthy();
    const files = await downloads(async () => {
      await userEvent.click(within(bar).getByRole('button', { name: 'Download selected (CSV)' }));
    });
    // A name that looks like a formula is kept as text.
    expect(files[0]).toContain(",'=Bo,Ilić,");

    await userEvent.click(within(bar).getByRole('button', { name: 'Adjust points' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Adjust points of 2 members')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Remove' }));
    await userEvent.type(within(dialog).getByLabelText('Points'), '50');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Reason' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Correction' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Adjust' }));
    const refused = await screen.findByTestId('loyalty-bulk-refused');
    expect(refused.textContent).toContain('=Bo Ilić');
    expect(refused.textContent).toContain('not enough points');
    const body = calls.find((call) => call.url.endsWith('/adjust-bulk'))?.body as {
      items: { customer_id: string; points: number; idempotency_key: string }[];
    };
    expect(body.items).toMatchObject([
      { customer_id: 'cus_1', points: -50 },
      { customer_id: 'cus_2', points: -50 },
    ]);
    expect(new Set(body.items.map((item) => item.idempotency_key)).size).toBe(2);
    expect(screen.queryByTestId('loyalty-bulk')).toBeNull();

    // Suspension goes member by member.
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all shown' }));
    await userEvent.click(
      within(await screen.findByTestId('loyalty-bulk')).getByRole('button', { name: 'Suspend' }),
    );
    const suspend = await screen.findByRole('dialog');
    expect(within(suspend).getByText('Suspend 2 members?')).toBeTruthy();
    await userEvent.type(within(suspend).getByLabelText('Reason'), 'Abuse');
    await userEvent.click(within(suspend).getByRole('button', { name: 'Suspend' }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url.endsWith('/suspend'))).toHaveLength(2);
    });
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
