import { describe, expect, it } from 'vitest';
import type { Call } from '../src/lib/payment';
import {
  changeQuantity,
  giftChoicesOf,
  isEditable,
  loyaltyView,
  pointsToUse,
  shownRewards,
  tendersOf,
  totalsView,
  type LoyaltyQuote,
  type LoyaltyRewardOffer,
} from '../src/lib/summary';

// F30.6: the order summary's line steps and tender rows follow F15's own checkout.

function recorder() {
  const requests: { path: string; body: unknown }[] = [];
  const call: Call = <T>(_method: unknown, path: string, body: unknown) => {
    requests.push({ path, body });
    return Promise.resolve({} as T);
  };
  return { call, requests };
}

describe('order summary (F30.6)', () => {
  it('steps the quantity and removes the line at its last unit', async () => {
    const { call, requests } = recorder();
    await changeQuantity(call, 'chk_1', { id: 'cl_1', quantity: 2 }, 1);
    await changeQuantity(call, 'chk_1', { id: 'cl_1', quantity: 2 }, -1);
    await changeQuantity(call, 'chk_1', { id: 'cl_1', quantity: 1 }, -1);
    expect(requests).toEqual([
      { path: '/checkout/chk_1/lines/update', body: { lines: [{ line_id: 'cl_1', quantity: 3 }] } },
      { path: '/checkout/chk_1/lines/update', body: { lines: [{ line_id: 'cl_1', quantity: 1 }] } },
      { path: '/checkout/chk_1/lines/delete', body: { line_ids: ['cl_1'] } },
    ]);
  });

  it('offers no controls on gift and bundle component lines', () => {
    const line = { is_gift: false, bundle_parent_line_id: null };
    expect(isEditable(line)).toBe(true);
    expect(isEditable({ ...line, is_gift: true })).toBe(false);
    expect(isEditable({ ...line, bundle_parent_line_id: 'cl_parent' })).toBe(false);
  });

  it('shows the amount due once gift cards or store credit pay part of the total', () => {
    const none = { gift_card_applied: '0.00', store_credit_applied: '0.00' };
    expect(tendersOf(none).showAmountDue).toBe(false);
    expect(tendersOf({ ...none, gift_card_applied: '20.00' })).toEqual({
      giftCards: 20,
      storeCredit: 0,
      showAmountDue: true,
    });
  });
});

describe('summary sums (F30.6, shop spec 01 §4.6 #7)', () => {
  it('shows lines and the subtotal before order discounts, each discount once', () => {
    // A 69,00 line with 5,00 of loyalty points: F15 gives line and subtotal 64,00 after them.
    const view = totalsView({
      lines: [
        {
          id: 'cl_1',
          undiscounted_total: { net: '59.00', gross: '69.00' },
          line_discount: '0.00',
          total: { net: '54.70', gross: '64.00', tax: '9.30', tax_rate: '17' },
        },
        {
          id: 'cl_2',
          undiscounted_total: { net: '17.09', gross: '20.00' },
          line_discount: '2.00',
          total: { net: '15.38', gross: '18.00', tax: '2.62', tax_rate: '17' },
        },
      ],
      discounts: [
        { id: 'd1', scope: 'order', name: 'Olymp Klub', amount: '5.00' },
        { id: 'd2', scope: 'line', name: '3 za 2', amount: '2.00' },
      ],
      totals: { subtotal: { net: '70.09', gross: '82.00' } },
    } as unknown as Parameters<typeof totalsView>[0]);
    expect(view.lineAmounts.get('cl_1')).toBe(69);
    expect(view.lineAmounts.get('cl_2')).toBe(18);
    expect(view.subtotal).toBe(87);
    expect(view.orderDiscounts).toEqual([{ id: 'd1', name: 'Olymp Klub', amount: 5 }]);
    // Subtotal + delivery − discounts = total (87 + 10 − 5 = 92 = 82 + 10).
    expect(view.subtotal + 10 - 5).toBe(82 + 10);
  });
});

describe('loyalty points in the summary (F30.6, F20.9)', () => {
  const quote: LoyaltyQuote = {
    eligible: true,
    reason: null,
    min_points: 100,
    max_points: 1200,
    step: 100,
    spendable_points: 1450,
    applied_points: 0,
    discount_amount: '0.00',
    rewards: [],
  };

  it('shows the form to an eligible member and the used points once applied', () => {
    expect(loyaltyView(quote)).toBe('form');
    expect(loyaltyView({ ...quote, applied_points: 500, discount_amount: '5.00' })).toBe('applied');
  });

  it('lists the rewards in use, the usable ones and those points or the order keep away', () => {
    const reward = (id: string, over: Partial<LoyaltyRewardOffer>): LoyaltyRewardOffer => ({
      id,
      name: id,
      points_cost: 100,
      free_products: [],
      applied: false,
      selected_variant_id: null,
      eligible: false,
      ineligible_reason: null,
      points_missing: 0,
      ...over,
    });
    const rewards = [
      reward('used', { applied: true }),
      reward('usable', { eligible: true }),
      reward('dear', { ineligible_reason: 'not_enough_points', points_missing: 40 }),
      reward('small-order', { ineligible_reason: 'below_minimum_order' }),
      reward('other-tier', { ineligible_reason: 'tier' }),
      reward('same-type', { ineligible_reason: 'one_per_type' }),
    ];
    expect(shownRewards({ ...quote, rewards }).map((entry) => entry.id)).toEqual([
      'used',
      'usable',
      'dear',
      'small-order',
    ]);
    expect(shownRewards(null)).toEqual([]);
  });

  it('tells a member why points cannot be used and hides the part from everyone else', () => {
    const blocked = { ...quote, eligible: false };
    expect(loyaltyView({ ...blocked, reason: 'below_minimum_order' })).toBe('reason');
    expect(loyaltyView({ ...blocked, reason: 'not_enough_points' })).toBe('reason');
    expect(loyaltyView({ ...blocked, reason: 'points_debt' })).toBe('reason');
    for (const reason of ['not_signed_in', 'not_member', 'program_inactive', 'channel_disabled']) {
      expect(loyaltyView({ ...blocked, reason })).toBe('hidden');
    }
    expect(loyaltyView(null)).toBe('hidden');
  });

  it('takes only points in range and on a step', () => {
    expect(pointsToUse('500', quote)).toBe(500);
    expect(pointsToUse(' 1200 ', quote)).toBe(1200);
    expect(pointsToUse('50', quote)).toBeNull();
    expect(pointsToUse('1300', quote)).toBeNull();
    expect(pointsToUse('550', quote)).toBeNull();
    expect(pointsToUse('5e2', quote)).toBeNull();
    expect(pointsToUse('', quote)).toBeNull();
    expect(pointsToUse('150', { ...quote, step: 1 })).toBe(150);
  });
});

describe('gift choice (F30.6)', () => {
  const socks = { variant_id: 'var_1', product_name: 'Čarape', variant_name: null };
  const cap = { variant_id: 'var_2', product_name: 'Kapa', variant_name: 'Crna' };
  const options = (list: (typeof socks | typeof cap)[]) => ({
    gifts: [{ promotion_rule_id: 'prr_1', selected_variant_id: 'var_1', options: list }],
    message: { enabled: false, max_length: 500 },
  });
  const gift = { is_gift: true, gift_promotion_rule_id: 'prr_1' };

  it('lists the gifts of the rule of a gift line', () => {
    expect(giftChoicesOf(gift, options([socks, cap]))).toEqual([
      { value: 'var_1', label: 'Čarape' },
      { value: 'var_2', label: 'Kapa – Crna' },
    ]);
  });

  it('offers nothing with one gift, for another rule, a bought line or a failed read', () => {
    expect(giftChoicesOf(gift, options([socks]))).toEqual([]);
    expect(
      giftChoicesOf({ ...gift, gift_promotion_rule_id: 'prr_9' }, options([socks, cap])),
    ).toEqual([]);
    expect(
      giftChoicesOf({ is_gift: false, gift_promotion_rule_id: null }, options([socks, cap])),
    ).toEqual([]);
    expect(giftChoicesOf(gift, null)).toEqual([]);
  });
});
