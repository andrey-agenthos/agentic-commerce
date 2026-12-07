import { describe, expect, it } from 'vitest';
import {
  billableWeight,
  buildProfile,
  computePrice,
  eligibility,
  type ListingCfg,
  type MethodCfg,
  type ProfileItem,
  type TierCfg,
} from '../src/shipping/engine.js';
import { formatDecimal, parseDecimal } from '../src/shipping/money.js';

/** F17 §8.5 price examples and §8.4.1 checks 1–7 on the pure engine (AC-F17-04..10). */

const d = parseDecimal;
const item = (over: Partial<ProfileItem> = {}): ProfileItem => ({
  product_id: 'p1',
  variant_id: 'v1',
  quantity: 1,
  weight: d('500'),
  dims: null,
  ...over,
});
const listing = (over: Partial<ListingCfg> = {}): ListingCfg => ({
  channel_id: 'c',
  currency: 'PLN',
  price: d('13.99'),
  additional_item: null,
  min_order_value: null,
  max_order_value: null,
  free_above: null,
  handling_fee: null,
  fallback_price: null,
  is_enabled: true,
  ...over,
});
const tier = (
  min: string,
  max: string | null,
  price: string,
  over: Partial<TierCfg> = {},
): TierCfg => ({
  basis: 'weight',
  min: d(min),
  max: max === null ? null : d(max),
  country: null,
  subdivision: null,
  postal: null,
  price: d(price),
  per_unit_amount: null,
  per_unit_size: null,
  sort: 0,
  ...over,
});
const method = (over: Partial<MethodCfg> = {}): MethodCfg => ({
  id: 'm',
  rate_type: 'flat',
  fulfillment_type: 'ship_to_address',
  rate_config: {},
  min_weight: null,
  max_weight: null,
  max_parcel: [null, null, null],
  use_dimensional_weight: false,
  dim_divisor: null,
  excluded_product_ids: new Set(),
  postal_rules: [],
  listing: listing(),
  tiers: [],
  ...over,
});
const dest = { country: 'PL', postal_code: '00-950' };
const price = (
  m: MethodCfg,
  items: ProfileItem[],
  subtotal: string,
  to: { country: string; postal_code?: string } = dest,
) => {
  const result = computePrice(m, to, buildProfile(items, d(subtotal)), 2);
  return result.ok ? formatDecimal(result.amount, 2) : result.code;
};

describe('prices (§8.5)', () => {
  it('AC-04: flat price is free from the threshold, inclusive', () => {
    const m = method({ listing: listing({ free_above: d('199') }) });
    expect(price(m, [item()], '150')).toBe('13.99');
    const free = computePrice(m, dest, buildProfile([item()], d('199.00')), 2);
    expect(free).toMatchObject({ ok: true, free_applied: true });
    expect(free.ok && formatDecimal(free.amount, 2)).toBe('0.00');
    expect(free.ok && formatDecimal(free.amount_before_free, 2)).toBe('13.99');
    expect(price(m, [item()], '198.99')).toBe('13.99');
  });

  it('AC-05: weight tiers have an inclusive minimum and an exclusive maximum', () => {
    const m = method({
      rate_type: 'weight_based',
      tiers: [
        tier('0', '5000', '16.99'),
        tier('5000', '10000', '21.99'),
        tier('10000', '31500', '29.99'),
      ],
    });
    expect(price(m, [item({ weight: d('5000') })], '0')).toBe('21.99');
    expect(price(m, [item({ weight: d('4999.9') })], '0')).toBe('16.99');
    expect(price(m, [item({ weight: d('6200') })], '0')).toBe('21.99');
    expect(price(m, [item({ weight: d('40000') })], '0')).toBe('NO_TIER');
  });

  it('adds the per-unit increment above the tier minimum', () => {
    const m = method({
      rate_type: 'weight_based',
      tiers: [tier('10000', null, '29.99', { per_unit_amount: d('2'), per_unit_size: d('1000') })],
    });
    expect(price(m, [item({ weight: d('13400') })], '0')).toBe('37.99');
  });

  it('AC-06: per item charges the first item and each additional one', () => {
    const m = method({
      rate_type: 'per_item',
      listing: listing({ price: d('9.99'), additional_item: d('4') }),
    });
    expect(price(m, [item({ quantity: 3 })], '0')).toBe('17.99');
    expect(price(m, [item({ quantity: 1 })], '0')).toBe('9.99');
    const lines = method({ ...m, rate_config: { count_mode: 'lines' } });
    expect(price(lines, [item({ quantity: 3 })], '0')).toBe('9.99');
  });

  it('AC-07: a table rate prefers the most specific destination', () => {
    const m = method({
      rate_type: 'table',
      rate_config: { dimension: 'weight' },
      tiers: [
        tier('0', '10000', '19.99', { country: 'PL' }),
        tier('0', '10000', '39.99', { country: 'PL', postal: '84-1*' }),
      ],
    });
    const cart = [item({ weight: d('2000') })];
    expect(price(m, cart, '0', { country: 'PL', postal_code: '84-150' })).toBe('39.99');
    expect(price(m, cart, '0', { country: 'PL', postal_code: '00-950' })).toBe('19.99');
    expect(price(m, cart, '0', { country: 'PL' })).toBe('19.99');
    expect(price(m, cart, '0', { country: 'DE', postal_code: '10115' })).toBe('NO_TIER');
  });

  it('prices by order value, quantity and adds the handling fee before the free check', () => {
    const byValue = method({
      rate_type: 'price_based',
      tiers: [
        tier('0', '100', '12', { basis: 'price' }),
        tier('100', null, '6', { basis: 'price' }),
      ],
    });
    expect(price(byValue, [item()], '99.99')).toBe('12.00');
    expect(price(byValue, [item()], '100')).toBe('6.00');
    const handled = method({ listing: listing({ price: d('10'), handling_fee: d('2.505') }) });
    expect(price(handled, [item()], '0')).toBe('12.51');
    const byCount = method({
      rate_type: 'table',
      rate_config: { dimension: 'quantity' },
      tiers: [
        tier('1', '3', '5', { basis: 'quantity' }),
        tier('3', null, '8', { basis: 'quantity' }),
      ],
    });
    expect(price(byCount, [item({ quantity: 2 })], '0')).toBe('5.00');
    expect(price(byCount, [item({ quantity: 3 })], '0')).toBe('8.00');
    expect(
      price(method({ rate_type: 'free', listing: listing({ price: null }) }), [item()], '0'),
    ).toBe('0.00');
  });
});

describe('eligibility (§8.4.1)', () => {
  const profile = (items = [item()], subtotal = '50') => buildProfile(items, d(subtotal));

  it('1–2: needs an enabled listing and the prerequisites of the rate type', () => {
    expect(eligibility(method({ listing: undefined }), dest, profile())?.code).toBe(
      'NOT_IN_CHANNEL',
    );
    expect(
      eligibility(method({ listing: listing({ is_enabled: false }) }), dest, profile())?.code,
    ).toBe('NOT_IN_CHANNEL');
    expect(eligibility(method({ listing: listing({ price: null }) }), dest, profile())?.code).toBe(
      'MISCONFIGURED',
    );
    expect(eligibility(method({ rate_type: 'weight_based' }), dest, profile())?.code).toBe(
      'MISCONFIGURED',
    );
    expect(eligibility(method({ rate_type: 'carrier_calculated' }), dest, profile())?.code).toBe(
      'MISCONFIGURED',
    );
    expect(eligibility(method(), dest, profile())).toBeNull();
  });

  it('AC-08 3: postal excludes win and includes need a match', () => {
    const excluded = method({
      postal_rules: [{ country: null, inclusion: 'exclude', pattern: '84-150' }],
    });
    expect(eligibility(excluded, { country: 'PL', postal_code: '84-150' }, profile())?.code).toBe(
      'POSTAL_EXCLUDED',
    );
    expect(eligibility(excluded, { country: 'PL', postal_code: '84-151' }, profile())).toBeNull();
    expect(eligibility(excluded, { country: 'PL' }, profile())).toBeNull();
    const included = method({
      postal_rules: [
        { country: 'PL', inclusion: 'include', pattern: '00*' },
        { country: 'PL', inclusion: 'exclude', pattern: '00-950' },
      ],
    });
    expect(eligibility(included, { country: 'PL', postal_code: '00-100' }, profile())).toBeNull();
    expect(eligibility(included, { country: 'PL', postal_code: '10-100' }, profile())?.code).toBe(
      'POSTAL_NOT_INCLUDED',
    );
    expect(eligibility(included, { country: 'PL' }, profile())?.code).toBe('POSTAL_NOT_INCLUDED');
    expect(eligibility(included, dest, profile())?.code).toBe('POSTAL_EXCLUDED');
    expect(eligibility(included, { country: 'DE', postal_code: '10115' }, profile())).toBeNull();
  });

  it('AC-09 4: an excluded product hides the method', () => {
    const m = method({ excluded_product_ids: new Set(['p2']) });
    expect(
      eligibility(m, dest, profile([item(), item({ product_id: 'p2', variant_id: 'v2' })])),
    ).toMatchObject({
      code: 'PRODUCT_EXCLUDED',
      details: { product_ids: ['p2'] },
    });
    expect(eligibility(m, dest, profile())).toBeNull();
  });

  it('AC-10 5: order value limits are inclusive', () => {
    const m = method({
      listing: listing({ min_order_value: d('100'), max_order_value: d('500') }),
    });
    expect(eligibility(m, dest, profile([item()], '99.99'))?.code).toBe('ORDER_VALUE_TOO_LOW');
    expect(eligibility(m, dest, profile([item()], '100'))).toBeNull();
    expect(eligibility(m, dest, profile([item()], '500'))).toBeNull();
    expect(eligibility(m, dest, profile([item()], '500.01'))?.code).toBe('ORDER_VALUE_TOO_HIGH');
  });

  it('6: weight limits are inclusive', () => {
    const m = method({ min_weight: d('100'), max_weight: d('1000') });
    expect(eligibility(m, dest, profile([item({ weight: d('99') })]))?.code).toBe(
      'WEIGHT_OUT_OF_RANGE',
    );
    expect(eligibility(m, dest, profile([item({ weight: d('1000') })]))).toBeNull();
    expect(eligibility(m, dest, profile([item({ weight: d('600'), quantity: 2 })]))?.code).toBe(
      'WEIGHT_OUT_OF_RANGE',
    );
  });

  it('7: a unit larger than the parcel limit is refused; unknown dimensions pass', () => {
    const m = method({ max_parcel: [d('640'), d('380'), d('410')] });
    const big = item({ dims: [d('700'), d('100'), d('100')] });
    expect(eligibility(m, dest, profile([big]))?.code).toBe('PARCEL_TOO_LARGE');
    expect(
      eligibility(m, dest, profile([item({ dims: [d('600'), d('300'), d('100')] })])),
    ).toBeNull();
    expect(eligibility(m, dest, profile([item()]))).toBeNull();
  });
});

describe('billable weight (§8.6)', () => {
  it('AC-11: dimensional weight of a 40×30×20 cm, 3 kg parcel is 4.8 kg', () => {
    const m = method({ use_dimensional_weight: true, dim_divisor: 5000 });
    const cart = buildProfile(
      [item({ weight: d('3000'), dims: [d('400'), d('300'), d('200')] })],
      0n,
    );
    expect(formatDecimal(billableWeight(m, cart), 1)).toBe('4800.0');
    const plain = method();
    expect(formatDecimal(billableWeight(plain, cart), 1)).toBe('3000.0');
  });
});
