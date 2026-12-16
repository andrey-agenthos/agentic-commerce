import { describe, expect, it } from 'vitest';
import { evaluateItemsAndOrder } from '../src/discounts/engine/engine.js';
import type { EngineLine, PriceListProvenance } from '../src/discounts/engine/types.js';
import { parseDecimal } from '../src/discounts/money.js';
import { discountProvenance, resolvePrice, type ListRow } from '../src/price-lists/engine.js';
import { config, context, id, line, promotion, rule } from './support/engine-fixtures.js';

/**
 * F12.9 promotion interplay (F12 §8.6.3 – 8.6.4, the contract of F12 with F13/F15): a list's
 * `promotion_policy` in step 2 (AC-F12-20), `allow_order_discounts` in steps 3–4 and
 * `report_as_discount`, run through the F13 engine with the provenance `price.resolve` gives.
 */

const minor = (value: string) => parseDecimal(value);
const LIST = id(800);

function listed(
  n: number,
  list: string,
  listing: string,
  extra: Partial<PriceListProvenance> = {},
  quantity = 1,
): EngineLine {
  return {
    ...line(n, list, quantity),
    price_source: 'price_list',
    price_list: {
      price_list_id: LIST,
      name: 'Wholesale price',
      promotion_policy: 'exclusive',
      allow_order_discounts: true,
      report_as_discount: false,
      list_unit_price: list,
      listing_unit_price: listing,
      ...extra,
    },
  };
}

/** A catalogue promotion of `percent` % on everything that list-priced units may take. */
const catalogue = (percent: string, n = 101) =>
  promotion({
    id: id(n),
    name: `${percent} % off`,
    exclude_price_list_items: false,
    rules: [rule({ id: id(n + 400), value: percent })],
  });

describe('promotion_policy (AC-F12-20)', () => {
  it('exclusive: a list-priced unit gets no catalogue promotion', () => {
    const ctx = context([listed(1, '80.00', '100.00')]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [catalogue('20')]));
    expect(result.lines[0]).toMatchObject({
      price_source: 'price_list',
      base_unit_price: minor('80.00'),
      catalogue_unit_price: minor('80.00'),
      catalogue_discount_id: null,
    });
    expect(result.applied_discounts).toHaveLength(0);
    const reasons = result.trace?.[0]?.reasons ?? [];
    expect(reasons).toContainEqual(
      expect.objectContaining({ code: 'EXCLUDED_ITEM', detail: 'PRICE_LIST_EXCLUSIVE' }),
    );
  });

  it('exclusive also holds for a listing-priced line next to it, which still gets the promotion', () => {
    const ctx = context([listed(1, '80.00', '100.00'), line(2, '100.00')]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [catalogue('20')]));
    expect(result.lines.map((entry) => entry.catalogue_unit_price)).toEqual([
      minor('80.00'),
      minor('80.00'),
    ]);
    expect(result.applied_discounts.map((entry) => entry.line_id)).toEqual(['chl_2']);
  });

  it('best_of: list 80.00 against the promoted base 100 × 0.8 = 80.00 keeps the list', () => {
    const ctx = context([listed(1, '80.00', '100.00', { promotion_policy: 'best_of' })]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [catalogue('20')]));
    expect(result.lines[0]).toMatchObject({
      price_source: 'price_list',
      base_unit_price: minor('80.00'),
      catalogue_unit_price: minor('80.00'),
    });
    expect(result.applied_discounts).toHaveLength(0);
    expect(result.trace?.[0]?.reasons.map((reason) => reason.code)).toContain('LOST_TO_PRICE_LIST');
  });

  it('best_of: a promoted 75.00 wins with source channel_listing', () => {
    const ctx = context([listed(1, '80.00', '100.00', { promotion_policy: 'best_of' }, 2)]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [catalogue('25')]));
    expect(result.lines[0]).toMatchObject({
      price_source: 'listing',
      base_unit_price: minor('100.00'),
      catalogue_unit_price: minor('75.00'),
      total: minor('150.00'),
    });
    expect(result.applied_discounts).toEqual([
      expect.objectContaining({
        source: 'promotion',
        source_id: id(101),
        amount: minor('50.00'),
        unit_amounts: [{ line_id: 'chl_1', units: 2, unit_discount: minor('25.00') }],
      }),
    ]);
  });

  it('best_of ignores exclude_price_list_items: the promotion is weighed on the listing price', () => {
    const strict = promotion({
      id: id(103),
      exclude_price_list_items: true,
      rules: [rule({ id: id(503), value: '25' })],
    });
    const ctx = context([listed(1, '80.00', '100.00', { promotion_policy: 'best_of' })]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [strict]));
    expect(result.lines[0]?.catalogue_unit_price).toBe(minor('75.00'));
  });

  it('stack: the promotion applies on top of the list price unless it excludes list items', () => {
    const ctx = context([listed(1, '80.00', '100.00', { promotion_policy: 'stack' })]);
    const stacked = evaluateItemsAndOrder(ctx, config(ctx, [catalogue('20')]));
    expect(stacked.lines[0]?.catalogue_unit_price).toBe(minor('64.00'));
    expect(stacked.applied_discounts[0]?.amount).toBe(minor('16.00'));
    const strict = promotion({ id: id(104), rules: [rule({ id: id(504), value: '20' })] });
    const excluded = evaluateItemsAndOrder(ctx, config(ctx, [strict]));
    expect(excluded.lines[0]?.catalogue_unit_price).toBe(minor('80.00'));
  });
});

describe('allow_order_discounts (§8.6.3, steps 3–4)', () => {
  const order = promotion({
    id: id(105),
    type: 'order',
    exclude_price_list_items: false,
    rules: [rule({ id: id(505), reward_type: 'subtotal_discount', value: '10' })],
  });

  it('keeps order promotions off list-priced units when false', () => {
    const ctx = context([
      listed(1, '80.00', '100.00', { allow_order_discounts: false }),
      line(2, '100.00'),
    ]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [order]));
    const applied = result.applied_discounts.find((entry) => entry.source_id === id(105));
    expect(applied?.amount).toBe(minor('10.00'));
    expect(applied?.allocations).toEqual([{ line_id: 'chl_2', amount: minor('10.00') }]);
  });

  it('lets them in when true', () => {
    const ctx = context([listed(1, '80.00', '100.00'), line(2, '100.00')]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [order]));
    expect(result.applied_discounts.find((e) => e.source_id === id(105))?.amount).toBe(
      minor('18.00'),
    );
  });

  it('stops restricting once best_of let a promotion of the listing price win', () => {
    const ctx = context([
      listed(1, '80.00', '100.00', { promotion_policy: 'best_of', allow_order_discounts: false }),
    ]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [catalogue('25'), order]));
    expect(result.lines[0]?.price_source).toBe('listing');
    // 75.00 − 10 % = 67.50.
    expect(result.lines[0]?.total).toBe(minor('67.50'));
  });
});

describe('report_as_discount (§8.6.4)', () => {
  it('records the list reduction as a price_list discount before step 2, which starts from the list price', () => {
    const ctx = context([
      listed(
        1,
        '100.00',
        '100.00',
        {
          report_as_discount: true,
          list_unit_price: '80.00',
          promotion_policy: 'stack',
        },
        3,
      ),
    ]);
    const result = evaluateItemsAndOrder(ctx, config(ctx, [catalogue('20')]));
    expect(result.lines[0]).toMatchObject({
      base_unit_price: minor('100.00'),
      catalogue_unit_price: minor('64.00'),
      total: minor('192.00'),
    });
    expect(result.applied_discounts.map((entry) => [entry.source, entry.amount])).toEqual([
      ['price_list', minor('60.00')],
      ['promotion', minor('48.00')],
    ]);
    expect(result.applied_discounts[0]).toMatchObject({
      scope: 'line',
      source_id: LIST,
      name: 'Wholesale price',
      value_type: 'fixed_price',
      value: '80.00',
    });
  });
});

describe('price.resolve → discount engine (the F15 contract)', () => {
  const list: ListRow = {
    id: LIST,
    name: 'VIP',
    code: 'vip',
    storefront_label: 'Member price',
    is_consumer_facing: true,
    channel_id: null,
    currency: 'PLN',
    type: 'override',
    adjust_percent: null,
    adjust_basis: 'price',
    adjust_scope: { all: true },
    rounding: 'none',
    tier_quantity_basis: 'variant',
    priority: 0,
    cap_at_base_price: true,
    allow_catalogue_promotions: true,
    promotion_policy: 'best_of',
    allow_order_discounts: true,
    report_as_discount: true,
    compare_at_mode: 'base_price',
    status: 'active',
    valid_from: null,
    valid_until: null,
  };

  it('carries policy, flags and both prices into the engine line', () => {
    const outcome = resolvePrice({
      variant: {
        variant_id: id(1),
        product_id: id(1001),
        is_gift_card: false,
        product_type_id: id(900),
        brand_id: null,
      },
      listing: { price: '100.00', compare_at: null, cost: null },
      currency: 'PLN',
      decimals: 2,
      lists: [{ list, matched_by: 'channel_audience' }],
      entries: new Map([
        [
          LIST,
          {
            variant: [
              {
                id: id(801),
                price_list_id: LIST,
                variant_id: id(1),
                product_id: null,
                min_quantity: 1,
                price_amount: '80.0000',
                adjust_percent: null,
                compare_at_amount: null,
              },
            ],
            product: [],
          },
        ],
      ]),
      quantity: 1,
      productQuantity: null,
    });
    const provenance = discountProvenance(outcome.resolution);
    expect(provenance).toEqual({
      price_list_id: LIST,
      name: 'Member price',
      promotion_policy: 'best_of',
      allow_order_discounts: true,
      report_as_discount: true,
      list_unit_price: '80.00',
      listing_unit_price: '100.00',
    });
    const ctx = context([
      {
        ...line(1, outcome.resolution.base_unit_price ?? '0'),
        price_source: 'price_list',
        price_list: provenance,
      },
    ]);
    // best_of: 100 × 0.85 = 85.00 loses to the list's 80.00; the reduction is reported.
    const result = evaluateItemsAndOrder(ctx, config(ctx, [catalogue('15')]));
    expect(result.lines[0]?.catalogue_unit_price).toBe(minor('80.00'));
    expect(result.applied_discounts.map((entry) => entry.source)).toEqual(['price_list']);
    expect(discountProvenance({ ...outcome.resolution, source: 'channel_listing' })).toBeNull();
  });
});
