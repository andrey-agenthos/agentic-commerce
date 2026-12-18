import { describe, expect, it } from 'vitest';
import { evaluateItemsAndOrder } from '../src/discounts/engine/engine.js';
import { presentHints } from '../src/discounts/engine/hints.js';
import type { PromotionConfig } from '../src/discounts/engine/types.js';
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

// F13.11 near-miss hints (§8.13, AC-F13-09): the engine's gaps and their presentation.

const tiered = (extra: Partial<PromotionConfig> = {}) =>
  promotion({
    id: id(110),
    name: 'Spend more, save more',
    type: 'tiered',
    rules: [
      rule({
        id: id(510),
        reward_type: 'subtotal_discount',
        reward_value_type: 'fixed',
        tier_basis: 'subtotal',
        channels: {
          [CHANNEL]: {
            currency: 'PLN',
            reward_value: null,
            max_discount_amount: null,
            bundle_price_amount: null,
            tiers: [{ threshold: '200.00', value_type: 'fixed', value: '20.00' }],
          },
        },
      }),
    ],
    ...extra,
  });

const orderPromotion = (predicate: Record<string, unknown>, extra: Partial<PromotionConfig> = {}) =>
  promotion({
    id: id(111),
    name: 'Ten off',
    type: 'order',
    rules: [
      rule({
        id: id(511),
        reward_type: 'subtotal_discount',
        reward_value_type: 'percentage',
        value: '10',
        order_predicate: predicate,
      }),
    ],
    ...extra,
  });

const settings = { currency: 'PLN', decimals: 2, locale: 'pl', maxGapPercent: 50, maxHints: 3 };

function hintsFor(subtotal: string, promotions: PromotionConfig[], extra = {}) {
  const ctx = context([line(1, subtotal)], { options: { trace: false, hints: true }, ...extra });
  const result = evaluateItemsAndOrder(ctx, config(ctx, promotions));
  // Intl writes a no-break space between amount and currency.
  const hints = presentHints(result.gaps, settings).map((hint) => ({
    ...hint,
    message: hint.message.replace(/\u00a0|\u202f/g, ' '),
  }));
  return { result, hints };
}

describe('near-miss hints (AC-F13-09)', () => {
  it('shows the next tier within the gap setting and hides it beyond', () => {
    const near = hintsFor('170.00', [tiered()]);
    expect(near.hints).toHaveLength(1);
    expect(near.hints[0]).toMatchObject({
      kind: 'subtotal_threshold',
      missing_amount: { amount: '30.00', currency: 'PLN' },
      threshold: { amount: '200.00', currency: 'PLN' },
      progress: 0.85,
      reward_preview: {
        value_type: 'fixed',
        value: '20.00',
        estimated_discount: { amount: '20.00' },
      },
      message_key: 'storefront.discount_hint.subtotal_threshold',
    });
    expect(near.hints[0]?.message).toBe('Add 30,00 zł more to get 20,00 zł off.');
    expect(near.hints[0]?.source.id.startsWith('prm_')).toBe(true);

    // 110 missing of 200 is 55 % > 50 %: no hint.
    expect(hintsFor('90.00', [tiered()]).hints).toEqual([]);
  });

  it('collects nothing unless hints are asked for', () => {
    const ctx = context([line(1, '170.00')]);
    expect(evaluateItemsAndOrder(ctx, config(ctx, [tiered()])).gaps).toEqual([]);
  });

  it('honours near_miss_enabled and the promotion own template', () => {
    expect(hintsFor('170.00', [tiered({ near_miss_enabled: false })]).hints).toEqual([]);
    const own = hintsFor(
      '170.00',
      [
        tiered({
          near_miss_template: 'Only {{missing_amount}} to {reward}!',
          near_miss_templates: { pl: 'Jeszcze {{missing_amount}} do {reward}!' },
        }),
      ],
      { locale: 'pl' },
    );
    expect(own.hints[0]?.message).toBe('Jeszcze 30,00 zł do 20,00 zł off!');
    expect(own.hints[0]?.message_key).toBeNull();
  });

  it('reads the gap of an order predicate: one false threshold leaf, the rest true', () => {
    const subtotal = { field: 'subtotal', op: 'gte', value: { by_currency: { PLN: '200.00' } } };
    const one = hintsFor('150.00', [orderPromotion(subtotal)]);
    expect(one.hints[0]).toMatchObject({
      kind: 'subtotal_threshold',
      missing_amount: { amount: '50.00' },
      reward_preview: {
        value_type: 'percentage',
        value: '10',
        estimated_discount: { amount: '20.00' },
      },
    });

    // gt needs one minor unit more.
    const strict = hintsFor('150.00', [orderPromotion({ ...subtotal, op: 'gt' })]);
    expect(strict.hints[0]?.missing_amount?.amount).toBe('50.01');

    // Two failing leaves: no single gap, no hint.
    const quantity = { field: 'total_quantity', op: 'gte', value: 3 };
    expect(hintsFor('150.00', [orderPromotion({ and: [subtotal, quantity] })]).hints).toEqual([]);

    // A quantity threshold.
    const items = hintsFor('150.00', [
      orderPromotion({ field: 'total_quantity', op: 'gte', value: 2 }),
    ]);
    expect(items.hints[0]).toMatchObject({
      kind: 'quantity_threshold',
      missing_quantity: 1,
      missing_amount: null,
    });
    expect(items.hints[0]?.message).toBe('Add 1 more item(s) to get 10% off.');
  });

  it('hints an attached code below its minimum spend', () => {
    const ctx = context([line(1, '120.00')], {
      voucher_codes: ['WELCOME5'],
      options: { trace: false, hints: true },
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [], [voucher({ min_spent_amount: '150.00' })]),
    );
    const hints = presentHints(result.gaps, settings);
    expect(hints[0]).toMatchObject({
      kind: 'subtotal_threshold',
      source: { type: 'voucher', voucher_code: 'WELCOME5' },
      missing_amount: { amount: '30.00' },
    });
  });

  it('orders by kind then closeness and caps at near_miss_max_hints', () => {
    const quantity = orderPromotion(
      { field: 'total_quantity', op: 'gte', value: 2 },
      {
        id: id(112),
        rules: [
          rule({
            id: id(512),
            reward_type: 'subtotal_discount',
            value: '5',
            order_predicate: { field: 'total_quantity', op: 'gte', value: 2 },
          }),
        ],
      },
    );
    const far = orderPromotion(
      { field: 'subtotal', op: 'gte', value: { by_currency: { PLN: '250.00' } } },
      { id: id(113) },
    );
    const { result } = hintsFor('170.00', [quantity, far, tiered()]);
    const all = presentHints(result.gaps, settings);
    expect(all.map((hint) => hint.kind)).toEqual([
      'subtotal_threshold',
      'subtotal_threshold',
      'quantity_threshold',
    ]);
    // The closer threshold (30 of 200) before the farther (80 of 250).
    expect(all[0]?.missing_amount?.amount).toBe('30.00');
    expect(presentHints(result.gaps, { ...settings, maxHints: 1 })).toHaveLength(1);
  });
});
