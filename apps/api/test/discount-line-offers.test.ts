import { describe, expect, it } from 'vitest';
import { canonicalJson, evaluateItemsAndOrder } from '../src/discounts/engine/engine.js';
import { presentHints } from '../src/discounts/engine/hints.js';
import {
  chunkAssign,
  flowAssign,
  greedyAssign,
  matchGroups,
  type MatchGroup,
  type Slot,
} from '../src/discounts/engine/line-offers.js';
import type {
  EngineResult,
  GroupConfig,
  PromotionConfig,
  RuleChannelConfig,
} from '../src/discounts/engine/types.js';
import { allocate, parseDecimal } from '../src/discounts/money.js';
import { validateRuleShape, type RuleShape } from '../src/discounts/rules.js';
import { CHANNEL, config, context, id, line, promotion, rule } from './support/engine-fixtures.js';

/**
 * F13.6 line offers (§8.5): the unit pool, BXGY and bundles with disjoint, identical, flow and
 * greedy matching, instance rewards, quantity tiers, the `bundle_incomplete` hint, unit-level
 * combinability with order discounts (§8.3 PARTIAL) and rounding — AC-F13-04 to AC-F13-07.
 */

const m = (value: string) => parseDecimal(value);
const SUITS = id(9001);
const TIES = id(9002);
const SHIRTS = id(9003);
const HATS = id(9004);
const inCategory = (...ids: string[]) => ({ field: 'category', op: 'in', value: ids });

function group(n: number, extra: Partial<GroupConfig>): GroupConfig {
  return {
    id: id(8000 + n),
    label: `Group ${String(n)}`,
    role: 'both',
    selector: inCategory(SHIRTS),
    quantity: 1,
    reward_value_override: null,
    sort_order: n,
    ...extra,
  };
}

function channel(extra: Partial<RuleChannelConfig>): Record<string, RuleChannelConfig> {
  return {
    [CHANNEL]: {
      currency: 'PLN',
      reward_value: null,
      max_discount_amount: null,
      tiers: null,
      bundle_price_amount: null,
      ...extra,
    },
  };
}

/** "Suit + Tie ⇒ 5 % off both" (§8.5.4 worked example). */
function suitAndTie(extra: Partial<PromotionConfig> = {}): PromotionConfig {
  return promotion({
    id: id(201),
    name: 'Suit + Tie',
    type: 'bundle',
    rules: [
      rule({
        id: id(601),
        value: '5',
        bundle_reward_mode: 'per_item',
        groups: [
          group(1, { label: 'Suit', selector: inCategory(SUITS) }),
          group(2, { label: 'Tie', selector: inCategory(TIES) }),
        ],
      }),
    ],
    ...extra,
  });
}

/** BXGY "3 for 2" on shirts: qualifier 2, reward 1 at 100 %. */
function threeForTwo(extra: Partial<PromotionConfig> = {}): PromotionConfig {
  return promotion({
    id: id(202),
    name: '3 for 2',
    type: 'buy_x_get_y',
    rules: [
      rule({
        id: id(602),
        value: '100',
        bundle_reward_mode: 'per_item',
        groups: [
          group(1, { label: 'Buy', role: 'qualifier', quantity: 2 }),
          group(2, { label: 'Get', role: 'reward', quantity: 1 }),
        ],
      }),
    ],
    ...extra,
  });
}

const byLine = (result: EngineResult, lineId: string) =>
  result.lines.find((entry) => entry.line_id === lineId);
const offersOf = (result: EngineResult, promotionId: string) =>
  result.applied_discounts.filter((entry) => entry.source_id === promotionId);
const reasonsOf = (result: EngineResult, promotionId: string) =>
  result.trace?.find((entry) => entry.source.id === promotionId)?.reasons ?? [];
const hintsOf = (result: EngineResult) =>
  presentHints(result.gaps, {
    currency: 'PLN',
    decimals: 2,
    locale: 'en',
    maxGapPercent: 50,
    maxHints: 5,
  });

describe('bundles (AC-F13-04)', () => {
  it('applies one instance of "Suit + Tie ⇒ 5 % off both" and leaves the second tie alone', () => {
    const ctx = context([line(1, '1299.00'), line(2, '149.00', 2)], {
      options: { trace: true, hints: true },
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [suitAndTie()], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    const applied = offersOf(result, id(201));
    expect(applied.map((entry) => [entry.line_id, entry.amount])).toEqual([
      ['chl_1', m('64.95')],
      ['chl_2', m('7.45')],
    ]);
    for (const entry of applied) {
      expect(entry).toMatchObject({
        scope: 'line',
        source: 'bundle_offer',
        discount_class: 'line',
        promotion_type: 'bundle',
        application_count: 1,
        quantity_affected: 1,
        reason: 'bundle_offer',
        value_type: 'percentage',
        value: '5',
      });
    }
    expect(applied[1]?.unit_amounts).toEqual([
      { line_id: 'chl_2', units: 1, unit_discount: m('7.45') },
    ]);
    expect(byLine(result, 'chl_1')?.line_offer_amount).toBe(m('64.95'));
    expect(byLine(result, 'chl_2')).toMatchObject({
      line_offer_amount: m('7.45'),
      subtotal_before_order: m('290.55'),
      units_consumed_by: [{ discount_id: applied[1]?.id, units: 1, role: 'both' }],
    });
    expect(result.discounted_subtotal).toBe(m('1524.60'));
    // F15 reserves the promotion like any other (source `bundle_offer`).
    expect(result.reservations_required).toEqual([]);

    // §8.13: the second tie waits for another suit.
    const [hint] = hintsOf(result);
    expect(hint).toMatchObject({
      kind: 'bundle_incomplete',
      missing_quantity: 1,
      missing_groups: [{ label: 'Suit', quantity: 1 }],
      message: 'Add 1 more item(s) to complete the offer and get 5% off.',
    });
    expect(hint?.missing_groups[0]?.selector_ref).toMatch(/^prr_.+\/bgr_.+$/);
  });

  it('forms as many instances as the cart allows, unless repeat is off or capped per order', () => {
    const ctx = context([line(1, '1000.00', 3), line(2, '100.00', 2)]);
    const facts = { chl_1: [SUITS], chl_2: [TIES] };
    const twice = evaluateItemsAndOrder(ctx, config(ctx, [suitAndTie()], [], facts));
    expect(offersOf(twice, id(201))[0]?.application_count).toBe(2);
    expect(byLine(twice, 'chl_1')?.line_offer_amount).toBe(m('100.00'));

    const once = suitAndTie();
    (once.rules[0] as { repeat?: boolean }).repeat = false;
    const single = evaluateItemsAndOrder(ctx, config(ctx, [once], [], facts));
    expect(offersOf(single, id(201))[0]?.application_count).toBe(1);

    const capped = evaluateItemsAndOrder(
      ctx,
      config(ctx, [suitAndTie({ max_applications_per_order: 1 })], [], facts),
    );
    expect(byLine(capped, 'chl_2')?.line_offer_amount).toBe(m('5.00'));
  });

  it('prices a fixed bundle price per instance, spread in proportion with the remainder on the dearest unit', () => {
    // "Any 3 shirts for 199": one group (mix and match), fixed instance price.
    const ctx = context([line(1, '99.99'), line(2, '89.99'), line(3, '79.99')]);
    const anyThree = promotion({
      id: id(203),
      type: 'bundle',
      rules: [
        rule({
          id: id(603),
          bundle_reward_mode: 'fixed_instance_price',
          channels: channel({ bundle_price_amount: '199.00' }),
          groups: [group(1, { quantity: 3 })],
        }),
      ],
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [anyThree], [], { chl_1: [SHIRTS], chl_2: [SHIRTS], chl_3: [SHIRTS] }),
    );
    const amounts = offersOf(result, id(203)).map((entry) => entry.amount);
    const expected = allocate(m('70.97'), [m('99.99'), m('89.99'), m('79.99')], 2);
    expect(amounts).toEqual(expected);
    expect(amounts.reduce((a, b) => a + b, 0n)).toBe(m('70.97'));
    expect(offersOf(result, id(203))[0]).toMatchObject({
      value_type: 'fixed_price',
      value: '199.00',
    });
    // Σ line totals = 199.00 exactly.
    expect(result.discounted_subtotal).toBe(m('199.00'));

    // A cart already below the bundle price gets nothing.
    const cheap = context([line(1, '50.00'), line(2, '50.00'), line(3, '50.00')]);
    const none = evaluateItemsAndOrder(
      cheap,
      config(cheap, [anyThree], [], { chl_1: [SHIRTS], chl_2: [SHIRTS], chl_3: [SHIRTS] }),
    );
    expect(offersOf(none, id(203))).toEqual([]);
    expect(reasonsOf(none, id(203)).map((r) => r.code)).toEqual(
      expect.arrayContaining(['NO_PRICE_IMPROVEMENT', 'ZERO_DISCOUNT']),
    );
  });

  it('takes a fixed amount off each instance from the reward units only', () => {
    const ctx = context([line(1, '1299.00'), line(2, '149.00')]);
    const offer = promotion({
      id: id(204),
      type: 'bundle',
      rules: [
        rule({
          id: id(604),
          bundle_reward_mode: 'fixed_off_instance',
          channels: channel({ bundle_price_amount: '100.00' }),
          groups: [
            group(1, { role: 'qualifier', selector: inCategory(SUITS) }),
            group(2, { role: 'reward', selector: inCategory(TIES) }),
          ],
        }),
      ],
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [offer], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    expect(offersOf(result, id(204)).map((entry) => [entry.line_id, entry.amount])).toEqual([
      ['chl_2', m('100.00')],
    ]);
    // The qualifier line is bound too and points at the offer's record.
    expect(byLine(result, 'chl_1')?.units_consumed_by).toEqual([
      { discount_id: offersOf(result, id(204))[0]?.id, units: 1, role: 'qualifier' },
    ]);
  });

  it('rounds each unit half up and never below zero (per-item group overrides)', () => {
    const ctx = context([line(1, '0.05', 3), line(2, '10.00')]);
    const offer = promotion({
      id: id(205),
      type: 'bundle',
      rules: [
        rule({
          id: id(605),
          value: '50',
          bundle_reward_mode: 'per_item',
          groups: [
            group(1, { selector: inCategory(SHIRTS) }),
            group(2, { selector: inCategory(TIES), reward_value_override: '100' }),
          ],
        }),
      ],
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [offer], [], { chl_1: [SHIRTS], chl_2: [TIES] }),
    );
    // 50 % of 0.05 = 0.025 → 0.03; the tie group's own 100 % makes the tie free.
    expect(offersOf(result, id(205)).map((entry) => [entry.line_id, entry.amount])).toEqual([
      ['chl_1', m('0.03')],
      ['chl_2', m('10.00')],
    ]);
    expect(byLine(result, 'chl_2')?.total).toBe(0n);
  });

  it('scales the units down to max_discount_amount and the budget', () => {
    const ctx = context([line(1, '1299.00'), line(2, '149.00')]);
    const offer = suitAndTie();
    (offer.rules[0]?.channels[CHANNEL] as RuleChannelConfig).max_discount_amount = '50.00';
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [offer], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    const applied = offersOf(result, id(201));
    expect(applied.reduce((acc, entry) => acc + entry.amount, 0n)).toBe(m('50.00'));
    // 50 × 64.95/72.40 = 44.85, 50 × 7.45/72.40 = 5.15.
    expect(applied.map((entry) => entry.amount)).toEqual([m('44.85'), m('5.15')]);
    expect(reasonsOf(result, id(201)).map((r) => r.code)).toContain('CAPPED');

    const budget = suitAndTie({
      budget_amounts: { [CHANNEL]: '100.00' },
      discount_totals: { [CHANNEL]: '90.00' },
      budget_overflow: 'cap',
    });
    const left = evaluateItemsAndOrder(
      ctx,
      config(ctx, [budget], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    expect(offersOf(left, id(201)).reduce((acc, entry) => acc + entry.amount, 0n)).toBe(m('10.00'));
    expect(left.reservations_required).toEqual([
      { kind: 'promotion', id: id(201), amount: m('10.00') },
    ]);
  });
});

describe('buy x get y (AC-F13-05)', () => {
  it('gives the cheapest unit of the first chunk free and hints at the next one', () => {
    const prices = ['199.00', '179.00', '149.00', '129.00', '99.00'];
    const ctx = context(
      prices.map((price, index) => line(index + 1, price)),
      { options: { trace: true, hints: true } },
    );
    const result = evaluateItemsAndOrder(
      ctx,
      config(
        ctx,
        [threeForTwo()],
        [],
        Object.fromEntries(prices.map((_, index) => [`chl_${String(index + 1)}`, [SHIRTS]])),
      ),
    );
    const applied = offersOf(result, id(202));
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({
      line_id: 'chl_3',
      amount: m('149.00'),
      source: 'promotion',
      reason: 'buy_x_get_y',
      application_count: 1,
    });
    expect(byLine(result, 'chl_1')?.units_consumed_by).toEqual([
      { discount_id: applied[0]?.id, units: 1, role: 'qualifier' },
    ]);
    expect(byLine(result, 'chl_4')?.units_consumed_by).toEqual([]);
    expect(byLine(result, 'chl_5')?.line_offer_amount).toBe(0n);
    const [hint] = hintsOf(result);
    expect(hint).toMatchObject({
      kind: 'bundle_incomplete',
      missing_quantity: 1,
      missing_groups: [{ label: 'Get', quantity: 1 }],
    });
  });

  it('chunks identical groups by unit order within one line of many units', () => {
    const ctx = context([line(1, '50.00', 6)]);
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [threeForTwo()], [], { chl_1: [SHIRTS] }),
    );
    expect(offersOf(result, id(202))[0]).toMatchObject({
      amount: m('100.00'),
      quantity_affected: 2,
      application_count: 2,
    });
    expect(byLine(result, 'chl_1')?.units_consumed_by).toEqual([
      { discount_id: 'ad_1', units: 4, role: 'qualifier' },
      { discount_id: 'ad_1', units: 2, role: 'reward' },
    ]);
  });
});

describe('unit pool (AC-F13-06)', () => {
  it('does not reuse units a higher-priority offer consumed', () => {
    const ctx = context([line(1, '1299.00'), line(2, '149.00')]);
    const bundle = suitAndTie({ priority: 10 });
    const tieHalf = promotion({
      id: id(206),
      type: 'buy_x_get_y',
      rules: [
        rule({
          id: id(606),
          value: '50',
          bundle_reward_mode: 'per_item',
          groups: [
            group(1, { role: 'qualifier', selector: inCategory(SUITS) }),
            group(2, { role: 'reward', selector: inCategory(TIES) }),
          ],
        }),
      ],
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [tieHalf, bundle], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    expect(offersOf(result, id(201))).toHaveLength(2);
    expect(offersOf(result, id(206))).toEqual([]);
    const reasons = reasonsOf(result, id(206));
    expect(reasons).toEqual(
      expect.arrayContaining([
        { code: 'UNITS_ALREADY_CONSUMED', line_id: 'chl_1', with: id(201) },
        { code: 'UNITS_ALREADY_CONSUMED', line_id: 'chl_2', with: id(201) },
      ]),
    );
  });

  it('lets a lower-priority offer take the units that are left (overlapping offers)', () => {
    const ctx = context([line(1, '1299.00'), line(2, '149.00', 3)]);
    const bundle = suitAndTie({ priority: 10 });
    const ties = promotion({
      id: id(207),
      type: 'tiered',
      rules: [
        rule({
          id: id(607),
          tier_basis: 'quantity',
          groups: [group(1, { selector: inCategory(TIES) })],
          channels: channel({ tiers: [{ threshold: '2', value: '10' }] }),
        }),
      ],
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [ties, bundle], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    // The bundle takes 1 tie; the tier sees the 2 left: 10 % of 149 twice.
    expect(offersOf(result, id(207))[0]).toMatchObject({
      line_id: 'chl_2',
      amount: m('29.80'),
      quantity_affected: 2,
      reason: 'quantity_tier',
    });
    expect(byLine(result, 'chl_2')?.line_offer_amount).toBe(m('37.25'));
    expect(byLine(result, 'chl_2')?.units_consumed_by.map((entry) => entry.units)).toEqual([1, 2]);
  });

  it('keeps catalogue-discounted units out when the offer does not combine with catalogue', () => {
    const ctx = context([line(1, '1299.00'), line(2, '149.00')]);
    const sale = promotion({
      id: id(208),
      rules: [rule({ id: id(608), value: '20', catalogue_predicate: inCategory(SUITS) })],
    });
    const bundle = suitAndTie({ combines_with_catalogue: false });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [sale, bundle], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    expect(offersOf(result, id(201))).toEqual([]);
    expect(reasonsOf(result, id(201))).toEqual(
      expect.arrayContaining([
        { code: 'EXCLUDED_ITEM', detail: 'NOT_COMBINABLE_WITH_CATALOGUE', line_id: 'chl_1' },
      ]),
    );
    // Combinable: the bundle works on the catalogue price (1039.20 × 5 % = 51.96).
    const together = evaluateItemsAndOrder(
      ctx,
      config(ctx, [sale, suitAndTie()], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    expect(offersOf(together, id(201))[0]?.amount).toBe(m('51.96'));
  });

  it('gives an order discount that does not combine with line offers only the free units', () => {
    const ctx = context([line(1, '1299.00'), line(2, '149.00', 2)]);
    const order = promotion({
      id: id(209),
      type: 'order',
      combines_with_line: false,
      rules: [rule({ id: id(609), reward_type: 'subtotal_discount', value: '10' })],
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [suitAndTie(), order], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    // Only the second tie is free of the bundle: 10 % of 149.00.
    const applied = offersOf(result, id(209));
    expect(applied[0]?.amount).toBe(m('14.90'));
    expect(applied[0]?.allocations).toEqual([{ line_id: 'chl_2', amount: m('14.90') }]);

    // Combinable order promotions take the whole remaining total.
    const open = promotion({ ...order, combines_with_line: true });
    const all = evaluateItemsAndOrder(
      ctx,
      config(ctx, [suitAndTie(), open], [], { chl_1: [SUITS], chl_2: [TIES] }),
    );
    expect(offersOf(all, id(209))[0]?.amount).toBe(m('152.46'));
  });
});

describe('overlapping groups (AC-F13-07)', () => {
  const shirtsOrTies = (extra: Partial<PromotionConfig> = {}) =>
    promotion({
      id: id(210),
      type: 'bundle',
      rules: [
        rule({
          id: id(610),
          value: '10',
          bundle_reward_mode: 'per_item',
          groups: [
            group(1, { label: 'Shirt', selector: inCategory(SHIRTS) }),
            group(2, { label: 'Shirt or tie', selector: inCategory(SHIRTS, TIES) }),
          ],
        }),
      ],
      ...extra,
    });

  it('forms one instance from 2 shirts and no tie', () => {
    const ctx = context([line(1, '100.00'), line(2, '80.00')]);
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [shirtsOrTies()], [], { chl_1: [SHIRTS], chl_2: [SHIRTS] }),
    );
    expect(offersOf(result, id(210)).map((entry) => [entry.line_id, entry.amount])).toEqual([
      ['chl_1', m('10.00')],
      ['chl_2', m('8.00')],
    ]);
  });

  it('finds the most instances with the optimal matcher where a greedy pick could block', () => {
    // A hat counts only for group 2: the matcher must put the hat in group 2 and both shirts in
    // group 1 to form two instances.
    const offer = promotion({
      id: id(211),
      type: 'bundle',
      rules: [
        rule({
          id: id(611),
          value: '10',
          bundle_reward_mode: 'per_item',
          groups: [
            group(1, { label: 'Shirt', selector: inCategory(SHIRTS) }),
            group(2, { label: 'Shirt or hat', selector: inCategory(SHIRTS, HATS) }),
          ],
        }),
      ],
    });
    const ctx = context([line(1, '100.00', 2), line(2, '20.00'), line(3, '30.00')]);
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [offer], [], { chl_1: [SHIRTS], chl_2: [HATS], chl_3: [SHIRTS, HATS] }),
    );
    expect(offersOf(result, id(211))[0]?.application_count).toBe(2);
    expect(result.discounted_subtotal).toBe(m('225.00'));
  });

  const slots = (prices: number[]): Slot[] =>
    prices.map((price, key) => ({
      key,
      lineId: `chl_${String(key + 1)}`,
      sortIndex: key,
      price: m(String(price)),
      available: 1,
    }));

  it('uses max flow for small carts and the greedy matcher beyond the bound', () => {
    const small = slots([199, 99, 49]);
    const groups: MatchGroup[] = [
      { quantity: 1, role: 'qualifier', order: 'most_expensive_first', eligible: [0, 1] },
      { quantity: 1, role: 'reward', order: 'cheapest_first', eligible: [0, 1, 2] },
    ];
    const flow = flowAssign(small, groups, 2);
    expect(flow.n).toBe(1);
    // Min cost: the qualifier takes the dearest shirt, the reward the cheapest unit.
    expect([...(flow.assignment[0] ?? new Map()).entries()]).toEqual([[0, 1]]);
    expect([...(flow.assignment[1] ?? new Map()).entries()]).toEqual([[2, 1]]);
    const greedy = greedyAssign(small, groups, 2, [0, 1]);
    expect(greedy.n).toBe(1);
    expect(
      matchGroups(small, groups, 2, {
        unitSelection: 'most_expensive_first',
        rewardUnitSelection: 'cheapest_first',
        sortOrders: [0, 1],
      }).matcher,
    ).toBe('flow');

    // 210 lines exceed Σ|E[g]| ≤ 200: greedy, scarcest group first, still a full answer here.
    const many = slots(Array.from({ length: 210 }, (_, index) => 10 + index));
    const big: MatchGroup[] = [
      { quantity: 1, role: 'both', order: 'most_expensive_first', eligible: [0, 1, 2] },
      {
        quantity: 2,
        role: 'both',
        order: 'most_expensive_first',
        eligible: many.map((slot) => slot.key),
      },
    ];
    const matched = matchGroups(many, big, 10, {
      unitSelection: 'most_expensive_first',
      rewardUnitSelection: 'cheapest_first',
      sortOrders: [0, 1],
    });
    expect(matched.matcher).toBe('greedy');
    expect(matched.n).toBe(3);
    expect(
      flowAssign(
        many.slice(0, 20),
        [
          { ...(big[0] as MatchGroup) },
          { ...(big[1] as MatchGroup), eligible: many.slice(0, 20).map((slot) => slot.key) },
        ],
        10,
      ).n,
    ).toBe(3);
  });

  it('chunks identical groups (most expensive first, cheapest rewarded)', () => {
    const units = slots([10, 40, 30, 20]);
    const groups: MatchGroup[] = [
      { quantity: 1, role: 'qualifier', order: 'most_expensive_first', eligible: [0, 1, 2, 3] },
      { quantity: 1, role: 'reward', order: 'cheapest_first', eligible: [0, 1, 2, 3] },
    ];
    const chunks = chunkAssign(units, groups, 2, 'most_expensive_first', 'cheapest_first');
    expect(chunks.n).toBe(2);
    // Chunks [40, 30] and [20, 10]: the cheaper of each is the reward.
    expect([...(chunks.assignment[1] ?? new Map()).keys()].sort()).toEqual([0, 2]);
  });
});

describe('quantity tiers (§8.5.5)', () => {
  const tiers = (mode: 'all_units' | 'incremental') =>
    promotion({
      id: id(212),
      type: 'tiered',
      rules: [
        rule({
          id: id(612),
          tier_basis: 'quantity',
          tier_mode: mode,
          catalogue_predicate: inCategory(SHIRTS),
          channels: channel({
            tiers: [
              { threshold: '3', value: '10' },
              { threshold: '5', value: '20' },
            ],
          }),
        }),
      ],
    });

  it('applies the reached tier to every unit and hints at the next tier', () => {
    const ctx = context([line(1, '100.00', 3), line(2, '50.00')], {
      options: { trace: true, hints: true },
    });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [tiers('all_units')], [], { chl_1: [SHIRTS], chl_2: [SHIRTS] }),
    );
    expect(offersOf(result, id(212)).map((entry) => [entry.line_id, entry.amount])).toEqual([
      ['chl_1', m('30.00')],
      ['chl_2', m('5.00')],
    ]);
    expect(offersOf(result, id(212))[0]).toMatchObject({ application_count: 1, value: '10' });
    expect(hintsOf(result)[0]).toMatchObject({ kind: 'quantity_threshold', missing_quantity: 1 });
  });

  it('prices each unit by the tier its ordinal reaches in incremental mode', () => {
    const ctx = context([line(1, '100.00', 6)]);
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [tiers('incremental')], [], { chl_1: [SHIRTS] }),
    );
    // Units 1–2: none, 3–4: 10 %, 5–6: 20 % → 60.00; all six units are bound.
    expect(offersOf(result, id(212))[0]).toMatchObject({
      amount: m('60.00'),
      quantity_affected: 4,
      unit_amounts: [
        { line_id: 'chl_1', units: 2, unit_discount: m('20.00') },
        { line_id: 'chl_1', units: 2, unit_discount: m('10.00') },
      ],
    });
    expect(byLine(result, 'chl_1')?.units_consumed_by[0]?.units).toBe(6);
  });

  it('applies nothing below the first tier', () => {
    const ctx = context([line(1, '100.00', 2)], { options: { trace: true, hints: true } });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [tiers('all_units')], [], { chl_1: [SHIRTS] }),
    );
    expect(offersOf(result, id(212))).toEqual([]);
    expect(byLine(result, 'chl_1')?.units_consumed_by).toEqual([]);
    expect(hintsOf(result)[0]).toMatchObject({ kind: 'quantity_threshold', missing_quantity: 1 });
  });
});

describe('determinism and limits', () => {
  it('gives the same bytes for the same cart', () => {
    const ctx = context([line(1, '1299.00'), line(2, '149.00', 2), line(3, '99.00', 4)]);
    const cfg = config(ctx, [suitAndTie(), threeForTwo()], [], {
      chl_1: [SUITS],
      chl_2: [TIES],
      chl_3: [SHIRTS],
    });
    const a = canonicalJson(evaluateItemsAndOrder(ctx, cfg));
    const b = canonicalJson(evaluateItemsAndOrder(ctx, cfg));
    expect(a).toBe(b);
  });

  it('evaluates at most 20 line offers by priority', () => {
    const ctx = context([line(1, '10.00', 50)]);
    const offers = Array.from({ length: 21 }, (_, index) =>
      threeForTwo({ id: id(300 + index), priority: 100 - index }),
    );
    const result = evaluateItemsAndOrder(ctx, config(ctx, offers, [], { chl_1: [SHIRTS] }));
    expect(reasonsOf(result, id(320)).map((r) => r.code)).toEqual(['EVALUATION_LIMIT']);
  });
});

describe('rule validation (§5.3, §5.5)', () => {
  const shape = (extra: Partial<RuleShape>): RuleShape => ({
    reward_type: 'item_discount',
    reward_value_type: 'percentage',
    reward_value: 10,
    tier_basis: null,
    bundle_reward_mode: 'per_item',
    has_catalogue_predicate: false,
    has_order_predicate: false,
    gift_variant_count: 0,
    groups: [{ role: 'both', reward_value_override: null }],
    channels: [],
    ...extra,
  });

  it('accepts group percentages only on per-item percentage rewards', () => {
    expect(
      validateRuleShape(
        'bundle',
        shape({ groups: [{ role: 'both', reward_value_override: 50 }] }),
        'rules[0]',
      ),
    ).toEqual([]);
    expect(
      validateRuleShape(
        'bundle',
        shape({
          reward_value_type: 'fixed',
          reward_value: null,
          groups: [{ role: 'both', reward_value_override: 50 }],
        }),
        'rules[0]',
      ),
    ).toEqual([
      { field: 'rules[0].groups[0].reward_value_override', reason: 'only_for_percentage' },
    ]);
  });

  it('requires a qualifier and a reward group for buy x get y', () => {
    expect(validateRuleShape('buy_x_get_y', shape({}), 'r').map((i) => i.reason)).toEqual([
      'qualifier_group_required',
      'reward_group_required',
    ]);
  });
});
