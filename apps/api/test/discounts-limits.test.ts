import { describe, expect, it } from 'vitest';
import { evaluateItemsAndOrder } from '../src/discounts/engine/engine.js';
import { presentResult } from '../src/discounts/engine/present.js';
import type { DiscountConfig, EngineCustomer } from '../src/discounts/engine/types.js';
import { identityOf, normalizeEmail } from '../src/discounts/identity.js';
import { parseDecimal } from '../src/discounts/money.js';
import {
  CHANNEL,
  config,
  context,
  id,
  line,
  promotion,
  rule,
  voucher,
} from './support/engine-fixtures.js';

/**
 * F13.8: eligibility, limits, budgets and combinability in the pure engine — voucher versus order
 * promotion "best for customer" (AC-F13-11), exclusive scenarios (AC-F13-12), the budget cap with
 * live reservations (AC-F13-17, engine part), per-customer limits over a normalized email
 * (AC-F13-18), first order (AC-F13-20), segment-only for guests (AC-F13-21) and price-list lines
 * (AC-F13-24). The database side of usage is in discounts-limits-api.test.ts.
 */

const minor = (value: string) => parseDecimal(value);

const customer = (extra: Partial<EngineCustomer> = {}): EngineCustomer => ({
  id: null,
  email: null,
  is_authenticated: false,
  group_ids: [],
  segment_ids: [],
  loyalty_tier_id: null,
  prior_orders_count: null,
  ...extra,
});

const orderPromotion = (extra: Parameters<typeof promotion>[0] = {}) =>
  promotion({
    id: id(110),
    name: 'Minus 50',
    type: 'order',
    combines_with_voucher: false,
    rules: [
      rule({
        id: id(510),
        reward_type: 'subtotal_discount',
        reward_value_type: 'fixed',
        value: '50.00',
      }),
    ],
    ...extra,
  });

const traceOf = (result: ReturnType<typeof evaluateItemsAndOrder>, sourceId: string) =>
  result.trace?.find((entry) => entry.source.id === sourceId);

describe('voucher versus automatic order promotion (AC-F13-11)', () => {
  it('keeps the promotion when the code is worth less and attaches the code inactive', () => {
    const ctx = context([line(1, '400.00')], { voucher_codes: ['SMALL'] });
    const code = voucher({
      code: 'SMALL',
      reward_value_type: 'fixed',
      reward_value: '28.50',
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [orderPromotion()], [code]));
    expect(result.applied_discounts.map((entry) => [entry.source, entry.amount])).toEqual([
      ['promotion', minor('50.00')],
    ]);
    expect(result.voucher_code_states).toMatchObject([
      { code: 'SMALL', status: 'inactive', error_code: 'VOUCHER_NOT_COMBINABLE', params: {} },
    ]);
  });

  it('applies the code worth more and traces the promotion REPLACED_BY_VOUCHER', () => {
    const ctx = context([line(1, '400.00')], { voucher_codes: ['BIG'] });
    const code = voucher({ code: 'BIG', reward_value_type: 'fixed', reward_value: '80.00' });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [orderPromotion()], [code]));
    expect(result.applied_discounts.map((entry) => [entry.source, entry.amount])).toEqual([
      ['voucher', minor('80.00')],
    ]);
    expect(result.discounted_subtotal).toBe(minor('320.00'));
    expect(result.voucher_code_states[0]?.status).toBe('applied');
    const traced = traceOf(result, id(110));
    expect(traced?.status).toBe('not_applied');
    expect(traced?.reasons.map((reason) => reason.code)).toContain('REPLACED_BY_VOUCHER');
  });

  it('replaces the promotion whichever side refuses the other', () => {
    // The voucher itself refuses order promotions and the promotion refuses vouchers: removing
    // the promotion lets the bigger code in.
    const ctx = context([line(1, '400.00')], { voucher_codes: ['BIG'] });
    const code = voucher({
      code: 'BIG',
      reward_value_type: 'fixed',
      reward_value: '80.00',
      combines_with_order_promotions: false,
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [orderPromotion({ combines_with_voucher: true })], [code]),
    );
    expect(result.applied_discounts.map((entry) => entry.source)).toEqual(['voucher']);
  });
});

describe('exclusive scenarios (AC-F13-12)', () => {
  const lines = () => [line(1, '100.00'), line(2, '100.00')];
  const clearance = promotion({
    id: id(120),
    name: 'Clearance',
    is_exclusive: true,
    priority: 10,
    rules: [rule({ id: id(520), value: '30' })],
  });
  const catalogue = promotion({
    id: id(121),
    name: 'Autumn',
    rules: [rule({ id: id(521), value: '20' })],
  });
  const order = promotion({
    id: id(122),
    name: 'Order 20 %',
    type: 'order',
    rules: [rule({ id: id(522), reward_type: 'subtotal_discount', value: '20' })],
  });

  it('chooses the normal stacking when it is worth more and reports both benefits', () => {
    const ctx = context(lines());
    const result = evaluateItemsAndOrder(ctx, config(ctx, [clearance, catalogue, order]));
    // S0: 20 % catalogue (40) then 20 % order on 160 (32) = 72; S_clearance: 30 % = 60.
    expect(result.scenarios).toEqual([
      { promotion_id: null, benefit: minor('72.00'), chosen: true },
      { promotion_id: id(120), benefit: minor('60.00'), chosen: false },
    ]);
    expect(result.applied_discounts.map((entry) => entry.source_id).sort()).toEqual(
      [id(121), id(121), id(122)].sort(),
    );
    expect(traceOf(result, id(120))?.reasons.map((reason) => reason.code)).toContain(
      'EXCLUSIVE_SCENARIO_LOST',
    );
    const presented = presentResult(result);
    expect(presented.scenarios?.map((entry) => entry.benefit)).toEqual(['72.00', '60.00']);
  });

  it('chooses the exclusive promotion alone when it is worth more; codes stay inactive', () => {
    const ctx = context(lines(), { voucher_codes: ['WELCOME5'] });
    const deep = { ...clearance, rules: [rule({ id: id(520), value: '50' })] };
    const result = evaluateItemsAndOrder(ctx, config(ctx, [deep, catalogue, order], [voucher({})]));
    expect(result.scenarios?.find((entry) => entry.chosen)?.promotion_id).toBe(id(120));
    expect(new Set(result.applied_discounts.map((entry) => entry.source_id))).toEqual(
      new Set([id(120)]),
    );
    expect(result.discounted_subtotal).toBe(minor('100.00'));
    expect(result.voucher_code_states).toMatchObject([
      { code: 'WELCOME5', status: 'inactive', error_code: 'VOUCHER_NOT_COMBINABLE', params: {} },
    ]);
    expect(traceOf(result, id(121))?.reasons.map((reason) => reason.code)).toContain(
      'REPLACED_BY_EXCLUSIVE',
    );
  });

  it('breaks a tie in favour of S0 and limits the scenarios to exclusive_scenario_limit', () => {
    const ctx = context(lines());
    // S0: 30 % catalogue = 60, the exclusive: 30 % = 60 → S0.
    const same = promotion({ id: id(123), rules: [rule({ id: id(523), value: '30' })] });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [clearance, same]));
    expect(result.scenarios?.find((entry) => entry.chosen)?.promotion_id).toBeNull();
    const limited: DiscountConfig = {
      ...config(ctx, [clearance, same]),
      settings: { gift_cards_discountable: false, exclusive_scenario_limit: 0 },
    };
    expect(evaluateItemsAndOrder(ctx, limited).scenarios).toBeNull();
  });
});

describe('budgets (AC-F13-17, engine part)', () => {
  const budgeted = (overflow: 'cap' | 'skip') =>
    orderPromotion({
      combines_with_voucher: true,
      budget_amounts: { [CHANNEL]: '1000.00' },
      discount_totals: { [CHANNEL]: '980.00' },
      budget_overflow: overflow,
    });

  it('caps the discount at what is left of the budget', () => {
    const ctx = context([line(1, '400.00')]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [budgeted('cap')]));
    expect(result.applied_discounts[0]?.amount).toBe(minor('20.00'));
    expect(traceOf(result, id(110))?.reasons.map((reason) => reason.code)).toContain('CAPPED');
  });

  it("counts other checkouts' live reservations against the budget", () => {
    const ctx = context([line(1, '400.00')]);
    const cfg: DiscountConfig = {
      ...config(ctx, [budgeted('cap')]),
      usage: {
        [`p:${id(110)}`]: { count: 1, customer_count: null, reserved: { [CHANNEL]: '15' } },
      },
    };
    expect(evaluateItemsAndOrder(ctx, cfg).applied_discounts[0]?.amount).toBe(minor('5.00'));
  });

  it('skips the promotion with budget_overflow = skip', () => {
    const ctx = context([line(1, '400.00')]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [budgeted('skip')]));
    expect(result.applied_discounts).toHaveLength(0);
    expect(traceOf(result, id(110))?.reasons.map((reason) => reason.code)).toContain(
      'BUDGET_INSUFFICIENT',
    );
  });
});

describe('redemption limits (AC-F13-18)', () => {
  it('normalizes emails into one identity', () => {
    expect(normalizeEmail(' Jan.Kowalski+x@Gmail.com ')).toBe('jankowalski@gmail.com');
    expect(normalizeEmail('jankowalski@googlemail.com')).toBe('jankowalski@gmail.com');
    expect(normalizeEmail('jan.kowalski+promo@firma.ba')).toBe('jan.kowalski@firma.ba');
    expect(identityOf({ id: null, email: 'jan.kowalski+x@gmail.com' })).toEqual(
      identityOf({ id: null, email: 'jankowalski@gmail.com' }),
    );
    expect(identityOf({ id: null, email: null })).toBeNull();
  });

  it('refuses a promotion the customer has used up, and one used up in total', () => {
    const p = orderPromotion({ max_redemptions_per_customer: 1, max_redemptions: 100 });
    const ctx = context([line(1, '400.00')], {
      customer: customer({ email: 'jankowalski@gmail.com' }),
    });
    const used = (count: number, customerCount: number): DiscountConfig => ({
      ...config(ctx, [p]),
      usage: { [`p:${id(110)}`]: { count, customer_count: customerCount, reserved: {} } },
    });
    expect(evaluateItemsAndOrder(ctx, used(5, 0)).applied_discounts).toHaveLength(1);
    const mine = evaluateItemsAndOrder(ctx, used(5, 1));
    expect(mine.applied_discounts).toHaveLength(0);
    expect(traceOf(mine, id(110))?.reasons.map((reason) => reason.code)).toEqual([
      'CUSTOMER_LIMIT_REACHED',
    ]);
    const all = evaluateItemsAndOrder(ctx, used(100, 0));
    expect(traceOf(all, id(110))?.reasons.map((reason) => reason.code)).toEqual([
      'REDEMPTION_LIMIT_REACHED',
    ]);
  });
});

describe('customer eligibility (AC-F13-20, AC-F13-21)', () => {
  it('applies a first-order promotion only without prior orders', () => {
    const p = orderPromotion({ first_order_only: true });
    const run = (prior: number) => {
      const ctx = context([line(1, '400.00')], {
        customer: customer({ email: 'a@example.ba', prior_orders_count: prior }),
      });
      return evaluateItemsAndOrder(ctx, config(ctx, [p]));
    };
    expect(run(0).applied_discounts).toHaveLength(1);
    const repeat = run(1);
    expect(repeat.applied_discounts).toHaveLength(0);
    expect(traceOf(repeat, id(110))?.reasons).toEqual([
      { code: 'CUSTOMER_NOT_ELIGIBLE', detail: 'first_order' },
    ]);
  });

  it('refuses a segment-only promotion to a guest (login)', () => {
    const p = orderPromotion({ eligible_segment_ids: [id(900)] });
    const guest = context([line(1, '400.00')], { customer: customer({ email: 'g@example.ba' }) });
    const result = evaluateItemsAndOrder(guest, config(guest, [p]));
    expect(result.applied_discounts).toHaveLength(0);
    expect(traceOf(result, id(110))?.reasons).toEqual([
      { code: 'CUSTOMER_NOT_ELIGIBLE', detail: 'login' },
    ]);
    const member = context([line(1, '400.00')], {
      customer: customer({ id: id(901), is_authenticated: true, segment_ids: [id(900)] }),
    });
    expect(evaluateItemsAndOrder(member, config(member, [p])).applied_discounts).toHaveLength(1);
  });

  it('applies group promotions to members only and never to excluded groups', () => {
    const p = orderPromotion({
      eligible_customer_group_ids: [id(910)],
      excluded_customer_group_ids: [id(911)],
    });
    const run = (groups: string[]) => {
      const ctx = context([line(1, '400.00')], {
        customer: customer({ id: id(912), is_authenticated: true, group_ids: groups }),
      });
      return evaluateItemsAndOrder(ctx, config(ctx, [p])).applied_discounts.length;
    };
    expect(run([id(910)])).toBe(1);
    expect(run([])).toBe(0);
    expect(run([id(910), id(911)])).toBe(0);
  });
});

describe('price-list lines (AC-F13-24)', () => {
  it('does not discount a line priced from a price list', () => {
    const b2b = { ...line(1, '80.00'), price_source: 'price_list' };
    const ctx = context([b2b, line(2, '100.00')]);
    const p = promotion({
      id: id(130),
      exclude_price_list_items: true,
      rules: [rule({ id: id(530), value: '10' })],
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [p]));
    expect(result.lines.map((entry) => entry.catalogue_unit_price)).toEqual([
      minor('80.00'),
      minor('90.00'),
    ]);
    expect(traceOf(result, id(130))?.reasons).toContainEqual({
      code: 'EXCLUDED_ITEM',
      detail: 'PRICE_LIST_ITEM',
      line_id: b2b.line_id,
    });
  });
});
