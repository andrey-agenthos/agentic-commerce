import { describe, expect, it } from 'vitest';
import { evaluateItemsAndOrder, evaluateShipping } from '../src/discounts/engine/engine.js';
import type { DiscountConfig, EngineContext, EngineLine } from '../src/discounts/engine/types.js';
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
 * F13.7: gift rewards (AC-F13-22, BR-F13-11) and shipping discounts in step 5 (AC-F13-23,
 * BR-F13-16), on the pure engine.
 */

const minor = (value: string) => parseDecimal(value);
const SOCKS = id(9001);
const SOCKS_GREY = id(9002);
const INPOST = id(8001);
const DPD = id(8002);
const subtotalAtLeast = (amount: string) => ({
  field: 'subtotal',
  op: 'gte',
  value: { by_currency: { PLN: amount } },
});

function giftLine(variant: string, price: string, quantity = 1): EngineLine {
  return {
    line_id: 'gift_1',
    variant_id: variant,
    product_id: id(9100),
    quantity,
    base_unit_price: price,
    price_source: 'listing',
    compare_at_unit_price: null,
    is_gift: true,
    bundle_parent_line_id: null,
    sort_index: 99,
  };
}

function withGifts(base: DiscountConfig, gifts: Record<string, number | null>): DiscountConfig {
  return {
    ...base,
    gifts: Object.fromEntries(
      Object.entries(gifts).map(([variant, available]) => [
        variant,
        { variant_id: variant, product_id: id(9100), price: '19.00', purchasable: true, available },
      ]),
    ),
  };
}

const giftPromotion = (extra: Parameters<typeof rule>[0] = {}) =>
  promotion({
    id: id(201),
    type: 'order',
    name: 'Free socks',
    rules: [
      rule({
        id: id(601),
        reward_type: 'gift',
        reward_value_type: null,
        order_predicate: subtotalAtLeast('200.00'),
        gift_variant_ids: [SOCKS, SOCKS_GREY],
        ...extra,
      }),
    ],
  });

describe('gift rewards (AC-F13-22)', () => {
  it('requests a gift line when the conditions are met', () => {
    const ctx = context([line(1, '250.00')]);
    const result = evaluateItemsAndOrder(
      ctx,
      withGifts(config(ctx, [giftPromotion()]), { [SOCKS]: 10, [SOCKS_GREY]: 10 }),
    );
    expect(result.gift_lines).toEqual([
      {
        discount_id: 'ad_1',
        source: 'promotion',
        source_id: id(201),
        promotion_rule_id: id(601),
        variant_id: SOCKS,
        quantity: 1,
      },
    ]);
    expect(result.applied_discounts[0]).toMatchObject({
      is_gift_reward: true,
      value_type: 'percentage',
      value: '100',
      reason: 'gift_reward',
      line_id: null,
    });
    expect(result.discounted_subtotal).toBe(minor('250.00'));
  });

  it('prices the gift line at zero and keeps it out of the subtotal', () => {
    const ctx = context([line(1, '250.00'), giftLine(SOCKS, '19.00')]);
    const result = evaluateItemsAndOrder(
      ctx,
      withGifts(config(ctx, [giftPromotion()]), { [SOCKS]: 10 }),
    );
    const gift = result.applied_discounts.find((entry) => entry.is_gift_reward);
    expect(gift).toMatchObject({
      line_id: 'gift_1',
      amount: minor('19.00'),
      allocations: [{ line_id: 'gift_1', amount: minor('19.00') }],
    });
    expect(result.lines.find((entry) => entry.line_id === 'gift_1')?.total).toBe(0n);
    expect(result.discounted_subtotal).toBe(minor('250.00'));
  });

  it('does not count gift lines toward the threshold', () => {
    const ctx = context([line(1, '190.00'), giftLine(SOCKS, '19.00')]);
    const result = evaluateItemsAndOrder(
      ctx,
      withGifts(config(ctx, [giftPromotion()]), { [SOCKS]: 10 }),
    );
    expect(result.gift_lines).toEqual([]);
    expect(result.applied_discounts).toEqual([]);
  });

  it('skips sold-out variants, honours the customer choice and a declined gift', () => {
    const soldOut = context([line(1, '250.00')]);
    const first = evaluateItemsAndOrder(
      soldOut,
      withGifts(config(soldOut, [giftPromotion()]), { [SOCKS]: 0, [SOCKS_GREY]: 3 }),
    );
    expect(first.gift_lines[0]?.variant_id).toBe(SOCKS_GREY);

    const none = evaluateItemsAndOrder(
      { ...soldOut, options: { trace: true } },
      withGifts(config(soldOut, [giftPromotion()]), { [SOCKS]: 0, [SOCKS_GREY]: 0 }),
    );
    expect(none.gift_lines).toEqual([]);
    expect(none.trace?.[0]?.reasons.map((reason) => reason.code)).toContain('GIFT_UNAVAILABLE');

    const choosing = context([line(1, '250.00')], {
      selected_gift_variants: { [id(601)]: SOCKS_GREY },
    });
    const chosen = evaluateItemsAndOrder(
      choosing,
      withGifts(config(choosing, [giftPromotion({ gift_selection: 'customer_choice' })]), {
        [SOCKS]: 5,
        [SOCKS_GREY]: 5,
      }),
    );
    expect(chosen.gift_lines[0]?.variant_id).toBe(SOCKS_GREY);

    const declining = context([line(1, '250.00')], { declined_gift_rule_ids: [id(601)] });
    const declined = evaluateItemsAndOrder(
      declining,
      withGifts(config(declining, [giftPromotion()]), { [SOCKS]: 5 }),
    );
    expect(declined.gift_lines).toEqual([]);
    expect(declined.trace?.[0]?.reasons.map((reason) => reason.code)).toContain('GIFT_DECLINED');
  });

  it('gives the gift of a free_gift voucher', () => {
    const ctx = context([line(1, '50.00'), giftLine(SOCKS, '19.00')], {
      voucher_codes: ['SOCKS'],
    });
    const result = evaluateItemsAndOrder(
      ctx,
      withGifts(
        config(
          ctx,
          [],
          [
            voucher({
              code: 'SOCKS',
              type: 'free_gift',
              reward_value_type: null,
              reward_value: null,
              gift_variant_ids: [SOCKS],
            }),
          ],
        ),
        { [SOCKS]: 5 },
      ),
    );
    expect(result.voucher_code_states[0]?.status).toBe('applied');
    expect(result.lines.find((entry) => entry.line_id === 'gift_1')?.total).toBe(0n);
  });
});

function freeShipping(): ReturnType<typeof promotion> {
  return promotion({
    id: id(202),
    type: 'shipping',
    name: 'Free InPost over 199',
    rules: [
      rule({
        id: id(602),
        reward_type: 'shipping_discount',
        value: '100',
        order_predicate: subtotalAtLeast('199.00'),
        shipping_method_ids: [INPOST],
      }),
    ],
  });
}

function shipped(lines: EngineLine[], method: string): EngineContext {
  return context(lines, { shipping: { country: 'PL', country_area: null, method_id: method } });
}

describe('shipping discounts (AC-F13-23)', () => {
  it('gives nothing for another method and the full shipping price for InPost', () => {
    const dpd = shipped([line(1, '250.00')], DPD);
    const dpdConfig = config(dpd, [freeShipping()]);
    const none = evaluateShipping(dpd, dpdConfig, evaluateItemsAndOrder(dpd, dpdConfig), '14.99');
    expect(none.shipping_discount).toBeNull();
    const reasons = none.trace?.find((entry) => entry.source.id === id(202))?.reasons ?? [];
    expect(reasons.map((reason) => reason.code)).toContain('SHIPPING_METHOD_MISMATCH');

    const inpost = shipped([line(1, '250.00')], INPOST);
    const inpostConfig = config(inpost, [freeShipping()]);
    const free = evaluateShipping(
      inpost,
      inpostConfig,
      evaluateItemsAndOrder(inpost, inpostConfig),
      '14.99',
    );
    expect(free.shipping_discount).toMatchObject({
      scope: 'shipping',
      source_id: id(202),
      amount: minor('14.99'),
      discount_class: 'shipping',
      line_id: null,
    });
  });

  it('measures the threshold after catalogue discounts and before order discounts (§8.6.1)', () => {
    const ctx = shipped([line(1, '150.00')], INPOST);
    const base = config(ctx, [freeShipping()]);
    expect(
      evaluateShipping(ctx, base, evaluateItemsAndOrder(ctx, base), '14.99').shipping_discount,
    ).toBeNull();

    // 210,00 − 10 % catalogue = 189,00 is under 199,00: no free shipping.
    const cart = shipped([line(1, '210.00')], INPOST);
    const catalogue = promotion({ id: id(205), rules: [rule({ id: id(605), value: '10' })] });
    const withCatalogue = config(cart, [catalogue, freeShipping()]);
    expect(
      evaluateShipping(cart, withCatalogue, evaluateItemsAndOrder(cart, withCatalogue), '14.99')
        .shipping_discount,
    ).toBeNull();

    // An order discount does not lower the basis: 210,00 still reaches 199,00.
    const tenOff = promotion({
      id: id(203),
      type: 'order',
      rules: [rule({ id: id(603), reward_type: 'subtotal_discount', value: '10' })],
    });
    const withOrder = config(cart, [tenOff, freeShipping()]);
    expect(
      evaluateShipping(cart, withOrder, evaluateItemsAndOrder(cart, withOrder), '14.99')
        .shipping_discount?.amount,
    ).toBe(minor('14.99'));
  });

  it('checks the country restriction; a missing address is a mismatch', () => {
    const toPoland = promotion({
      id: id(206),
      type: 'shipping',
      rules: [
        rule({
          id: id(606),
          reward_type: 'shipping_discount',
          value: '50',
          shipping_country_codes: ['PL'],
        }),
      ],
    });
    const run = (ctx: EngineContext) => {
      const cfg = config(ctx, [toPoland]);
      return evaluateShipping(ctx, cfg, evaluateItemsAndOrder(ctx, cfg), '15.00');
    };
    expect(run(shipped([line(1, '50.00')], DPD)).shipping_discount?.amount).toBe(minor('7.50'));
    const abroad = context([line(1, '50.00')], {
      shipping: { country: 'BA', country_area: null, method_id: DPD },
    });
    const result = run(abroad);
    expect(result.shipping_discount).toBeNull();
    expect(result.trace?.[0]?.reasons.map((reason) => reason.code)).toContain(
      'SHIPPING_COUNTRY_MISMATCH',
    );
    expect(run(context([line(1, '50.00')])).shipping_discount).toBeNull();
  });

  it('keeps the best of several shipping discounts and never exceeds the price', () => {
    const ctx = shipped([line(1, '250.00')], INPOST);
    const tenOff = promotion({
      id: id(204),
      type: 'shipping',
      priority: 10,
      rules: [
        rule({
          id: id(604),
          reward_type: 'shipping_discount',
          reward_value_type: 'fixed',
          channels: {
            [CHANNEL]: {
              currency: 'PLN',
              reward_value: '50.00',
              max_discount_amount: null,
              tiers: null,
              bundle_price_amount: null,
            },
          },
        }),
      ],
    });
    const both = config(ctx, [tenOff, freeShipping()]);
    const result = evaluateShipping(ctx, both, evaluateItemsAndOrder(ctx, both), '14.99');
    expect(result.shipping_discount?.amount).toBe(minor('14.99'));
  });
});
