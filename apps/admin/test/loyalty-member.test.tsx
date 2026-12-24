import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  BASE,
  MEMBER,
  PAGE_INFO,
  PROGRAM,
  REDEMPTION,
  REFERRAL,
  REFERRAL_PROGRAM,
  TIER,
  json,
  renderLoyalty,
  type Call,
} from './loyalty-fixture';

const ACTIVE = { ...PROGRAM, status: 'active' };
const SILVER = { ...TIER, id: 'ltr_silver', name: 'Silver', rank: 1, threshold_value: '1000' };
const GOLD = { ...TIER, id: 'ltr_gold', name: 'Gold', rank: 2, threshold_value: '3000' };
const SILVER_MEMBER = {
  ...MEMBER,
  tier_id: SILVER.id,
  tier_valid_until: '2027-12-31T23:59:59.000Z',
  tier_qualifying_value: '1200',
};
const LOT = {
  id: 'llt_1',
  member_id: 'lmb_1',
  ledger_entry_id: 'lle_1',
  source_type: 'order',
  points_original: 30,
  points_remaining: 30,
  points_reversed: 0,
  points_expired: 0,
  status: 'pending',
  earned_at: '2026-12-20T10:00:00.000Z',
  available_at: '2027-01-03T10:00:00.000Z',
  expires_at: '2028-01-03T10:00:00.000Z',
  closed_at: null,
};
const ENTRY = {
  id: 'lle_1',
  member_id: 'lmb_1',
  customer_id: 'cus_1',
  entry_type: 'earn',
  points: 30,
  credit_status: 'pending',
  lot_id: 'llt_1',
  lot_allocations: null,
  unallocated_points: 0,
  debt_repaid_points: 0,
  source_type: 'order',
  source_id: 'ord_1',
  order_id: 'ord_1',
  related_entry_id: null,
  reason_code: null,
  note: null,
  is_note_public: false,
  breakdown: { base_points: 24, tier_multiplier: '1.25' },
  balance_after_available: 120,
  balance_after_pending: 30,
  actor: { type: 'system', id: null },
  occurred_at: '2026-12-20T10:00:00.000Z',
};
const HISTORY = {
  id: 'lth_1',
  from_tier: null,
  to_tier: { id: SILVER.id, name: SILVER.name, rank: 1 },
  direction: 'initial',
  reason: 'qualification',
  qualifying_value: '1200',
  locked_until: null,
  note: null,
  occurred_at: '2026-12-20T10:00:00.000Z',
};
const CODE = {
  id: 'rfc_1',
  customer_id: 'cus_1',
  code: 'ANNA7KQ2',
  is_vanity: false,
  status: 'active',
  click_count: 4,
  signup_count: 2,
  qualified_count: 1,
  rewarded_count: 1,
  last_click_at: null,
  created_at: '2026-12-20T10:00:00.000Z',
};

/** The member page's API: the member, its lots, ledger, tier history, redemptions, referrals. */
function memberApi(member: Record<string, unknown> = SILVER_MEMBER) {
  return (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url.startsWith('/env/api/loyalty/program') && method === 'GET') return json(200, ACTIVE);
    if (url.startsWith('/env/api/loyalty/member?')) return json(200, member);
    if (url.startsWith('/env/api/loyalty/lots')) return json(200, { items: [LOT] });
    if (url.startsWith('/env/api/loyalty/ledger')) {
      return json(200, {
        items: url.includes('entry_type=redeem') ? [] : [ENTRY],
        page_info: PAGE_INFO,
      });
    }
    if (url.includes('/tier-history')) return json(200, { items: [HISTORY], page_info: PAGE_INFO });
    if (url.startsWith('/env/api/loyalty/tiers') && method === 'GET') {
      return json(200, { items: [TIER, SILVER, GOLD], page_info: PAGE_INFO });
    }
    if (url.endsWith('/members/lmb_1/tier')) return json(200, { ...member, tier_id: GOLD.id });
    if (url.endsWith('/members/lmb_1/recalculate')) return json(200, member);
    if (url.endsWith('/members/lmb_1/opt-out'))
      return json(200, { ...member, status: 'opted_out' });
    if (url.startsWith('/env/api/loyalty/redemptions') && method === 'GET') {
      return json(200, { items: [REDEMPTION], page_info: PAGE_INFO });
    }
    if (url.startsWith('/env/api/referrals/program')) return json(200, REFERRAL_PROGRAM);
    if (url.startsWith('/env/api/referrals/codes')) {
      return json(200, { items: [CODE], page_info: PAGE_INFO });
    }
    if (url.startsWith('/env/api/referrals?')) {
      return json(200, {
        items: url.includes('referrer_customer_id=cus_1') ? [REFERRAL] : [],
        page_info: PAGE_INFO,
      });
    }
    return undefined;
  };
}

const ALL = [
  'loyalty:read',
  'loyalty:write',
  'loyalty:adjust_points',
  'customers:read',
  'referrals:read',
];
const memberPath = `${BASE}/loyalty/members/lmb_1`;

describe('loyalty member detail (F20 §12.4, F20.15)', () => {
  it('shows balance, tier progress, ledger, lots, redemptions and referrals', async () => {
    const calls: Call[] = [];
    renderLoyalty(ACTIVE, ALL, calls, { path: memberPath, handle: memberApi() });
    expect(await screen.findByRole('heading', { name: /Ana Kovač/ })).toBeTruthy();

    const balance = await screen.findByTestId('loyalty-member-balance');
    expect(balance.textContent).toContain('120');
    expect(await within(balance).findByText(/30 on/)).toBeTruthy();

    const tier = screen.getByTestId('loyalty-member-tier');
    expect(within(tier).getByText('Silver')).toBeTruthy();
    expect(tier.textContent).toContain('Gold');
    expect(within(tier).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');
    expect(await within(tier).findByTestId('loyalty-tier-history')).toBeTruthy();

    const ledger = screen.getByTestId('loyalty-member-ledger');
    expect(await within(ledger).findByText('+30')).toBeTruthy();
    await userEvent.click(within(ledger).getByRole('button', { name: 'Show details' }));
    const details = within(ledger).getByTestId('loyalty-entry-details');
    expect(details.textContent).toContain('base_points');
    expect(details.textContent).toContain('1.25');

    // The type filter asks the ledger for one entry type.
    await userEvent.click(within(ledger).getByRole('combobox', { name: 'Type' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Redeemed' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('entry_type=redeem'))).toBe(true);
    });

    // Lots are behind a toggle.
    expect(screen.queryByTestId('loyalty-member-lots')).toBeNull();
    await userEvent.click(screen.getByRole('switch', { name: 'Show lots' }));
    expect(within(screen.getByTestId('loyalty-member-lots')).getByText('llt_1')).toBeTruthy();

    expect(
      await within(screen.getByTestId('loyalty-member-redemptions')).findByText('Majica'),
    ).toBeTruthy();
    const referrals = await screen.findByTestId('loyalty-member-referrals');
    expect(await within(referrals).findByText('ANNA7KQ2')).toBeTruthy();
    expect(await within(referrals).findByText('nina@mailinator.com')).toBeTruthy();
    expect(calls.some((call) => call.url.includes('referee_customer_id=cus_1'))).toBe(true);
  });

  it('sets a tier with a lock date and recalculates', async () => {
    const calls: Call[] = [];
    renderLoyalty(ACTIVE, ALL, calls, { path: memberPath, handle: memberApi() });
    await userEvent.click(await screen.findByRole('button', { name: 'Actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Set tier' }));
    const dialog = await screen.findByTestId('loyalty-set-tier');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Tier' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Gold' }));
    await userEvent.type(within(dialog).getByLabelText('Note (optional)'), 'VIP customer');
    await userEvent.click(screen.getByRole('button', { name: 'Set tier' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.endsWith('/members/lmb_1/tier'))?.body).toMatchObject({
        tier_id: 'ltr_gold',
        note: 'VIP customer',
        locked_until: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown,
      });
    });
    expect(await screen.findByText('The tier was set.')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Recalculate balance' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith('/members/lmb_1/recalculate'))).toBe(true);
    });
  });

  it('opts a member out after confirmation', async () => {
    const calls: Call[] = [];
    renderLoyalty(ACTIVE, ALL, calls, { path: memberPath, handle: memberApi() });
    await userEvent.click(await screen.findByRole('button', { name: 'Actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Opt out' }));
    const confirm = await screen.findByRole('dialog');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Opt out' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith('/members/lmb_1/opt-out'))).toBe(true);
    });
  });

  it('offers only reading without write permissions', async () => {
    renderLoyalty(ACTIVE, ['loyalty:read'], [], { path: memberPath, handle: memberApi() });
    await userEvent.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Adjust points' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Set tier' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Open customer' })).toBeNull();
  });

  it('validates the adjust modal before calling the API', async () => {
    const calls: Call[] = [];
    renderLoyalty(ACTIVE, ALL, calls, { path: memberPath, handle: memberApi() });
    await screen.findByTestId('loyalty-member-balance');
    // `a` opens Adjust points on the member page (§12.11).
    await userEvent.keyboard('a');
    const form = await screen.findByTestId('loyalty-adjust');
    const submit = within(form).getByRole('button', { name: 'Adjust' });
    const adjusts = () => calls.filter((call) => call.url.endsWith('/points/adjust'));

    await userEvent.click(submit);
    expect(within(form).getByRole('alert').textContent).toContain('between 1 and 1,000,000');

    await userEvent.type(within(form).getByLabelText('Points'), '50');
    await userEvent.click(submit);
    expect(within(form).getByRole('alert').textContent).toContain('Choose a reason');

    await userEvent.click(within(form).getByRole('combobox', { name: 'Reason' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Other' }));
    await userEvent.type(within(form).getByLabelText('Note'), 'short');
    await userEvent.click(submit);
    expect(within(form).getByRole('alert').textContent).toContain('at least 10 characters');

    // Removing more than the spendable balance is refused before the call.
    await userEvent.click(within(form).getByRole('radio', { name: 'Remove' }));
    const points = within(form).getByLabelText('Points');
    await userEvent.clear(points);
    await userEvent.type(points, '500');
    expect(form.textContent).toContain('120 spendable stars');
    await userEvent.type(within(form).getByLabelText('Note'), ' and longer');
    await userEvent.click(submit);
    expect(within(form).getByRole('alert').textContent).toContain('120 spendable stars');
    expect(adjusts()).toEqual([]);

    await userEvent.clear(points);
    await userEvent.type(points, '20');
    expect(form.textContent).toContain('New available balance: 100');
    await userEvent.click(submit);
    await waitFor(() => {
      expect(adjusts()[0]?.body).toMatchObject({
        customer_id: 'cus_1',
        points: -20,
        reason_code: 'other',
        note: 'short and longer',
        allow_debt: false,
      });
    });
  });

  it('keeps member filters in the URL and sends them to the list', async () => {
    const calls: Call[] = [];
    const { router } = renderLoyalty(ACTIVE, ALL, calls, {
      path: `${BASE}/loyalty?tab=members&status=active&debt=true&sort=balance`,
      handle: memberApi(),
    });
    const filters = await screen.findByTestId('loyalty-member-filters');
    await waitFor(() => {
      const list = calls.find((call) => call.url.startsWith('/env/api/loyalty/members?'));
      expect(list?.url).toContain('status=active');
      expect(list?.url).toContain('has_debt=true');
      expect(decodeURIComponent(list?.url ?? '')).toContain('balance_available');
    });
    await userEvent.type(within(filters).getByLabelText('Available from'), '100');
    await userEvent.click(within(filters).getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({ min: '100', tab: 'members' });
    });
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('balance_min=100'))).toBe(true);
    });
    await userEvent.click(within(filters).getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => {
      expect(JSON.stringify(router.state.location.search)).toBe('{"tab":"members"}');
    });

    await userEvent.click(await screen.findByRole('link', { name: /Ana Kovač/ }));
    expect(await screen.findByTestId('loyalty-member')).toBeTruthy();
  });
});
