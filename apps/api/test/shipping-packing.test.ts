import { describe, expect, it } from 'vitest';
import {
  billableWeight,
  buildProfile,
  eligibility,
  type ListingCfg,
  type MethodCfg,
  type ProfileItem,
} from '../src/shipping/engine.js';
import { formatDecimal, parseDecimal } from '../src/shipping/money.js';
import { outerOf, pack, type PackageCfg, type Sides } from '../src/shipping/packing.js';

/** F17.5 §8.6–8.7 on the pure engine: packing, dimensional weight, parcel limits (AC-F17-11, 12). */

const d = parseDecimal;
const sides = (l: string, w: string, h: string): Sides => [d(l), d(w), d(h)];
const box = (
  id: string,
  inner: Sides,
  over: Partial<Omit<PackageCfg, 'inner'>> = {},
): PackageCfg => ({
  id,
  name: id,
  inner,
  outer: over.outer ?? outerOf(inner, null),
  tare: d('0'),
  max_weight: null,
  is_default: false,
  sort: 0,
  ...over,
});
const item = (over: Partial<ProfileItem> = {}): ProfileItem => ({
  product_id: 'p1',
  variant_id: 'v1',
  quantity: 1,
  weight: d('500'),
  dims: null,
  ...over,
});
const listing: ListingCfg = {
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
};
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
  listing,
  tiers: [],
  ...over,
});
const dest = { country: 'PL', postal_code: '00-950' };
const grams = (units: bigint) => formatDecimal(units, 1);

const small = box('S', sides('300', '200', '100'), { tare: d('100') });
const medium = box('M', sides('400', '300', '200'), { tare: d('200') });
const large = box('L', sides('600', '400', '400'), { tare: d('400'), max_weight: d('20000') });

describe('§8.7 packing', () => {
  it('puts a unit into the smallest package that holds it at 85 % fill', () => {
    const result = pack(
      [{ variant_id: 'v', weight: d('500'), dims: sides('250', '150', '80') }],
      [large, medium, small],
    );
    expect(result.ok && result.parcels.map((parcel) => parcel.package?.id)).toEqual(['S']);
  });

  it('packs first-fit decreasing and opens a new parcel when a package is full', () => {
    // each unit 200×200×100 = 4 000 cm³; M holds 24 000 × 0.85 = 20 400 → 5 units
    const units = Array.from({ length: 7 }, () => ({
      variant_id: 'v',
      weight: d('1000'),
      dims: sides('200', '200', '100'),
    }));
    const result = pack(units, [medium]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.parcels.map((parcel) => parcel.items[0]?.quantity)).toEqual([5, 2]);
    expect(result.parcels.map((parcel) => grams(parcel.gross_weight))).toEqual([
      '5200.0',
      '2200.0',
    ]);
    expect(grams(result.tare)).toBe('400.0');
  });

  it('downsizes a parcel to the smallest package that still holds its contents', () => {
    // the first unit opens L (too long for S); the second fits beside it; the contents still
    // need L after the downsizing pass.
    const result = pack(
      [
        { variant_id: 'long', weight: d('100'), dims: sides('550', '100', '100') },
        { variant_id: 'tiny', weight: d('100'), dims: sides('100', '100', '50') },
      ],
      [small, large],
    );
    expect(result.ok && result.parcels.map((parcel) => parcel.package?.id)).toEqual(['L']);
  });

  it('respects the maximum gross weight of a package', () => {
    const heavy = Array.from({ length: 3 }, () => ({
      variant_id: 'h',
      weight: d('9000'),
      dims: sides('200', '200', '100'),
    }));
    const result = pack(heavy, [large]);
    // payload 20 000 − 400 = 19 600 g → two units per parcel
    expect(result.ok && result.parcels.length).toBe(2);
  });

  it('ships a unit larger than every package as its own parcel when the method has no limits (E8)', () => {
    const result = pack(
      [{ variant_id: 'ski', weight: d('3000'), dims: sides('1800', '200', '100') }],
      [small, medium],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.parcels).toHaveLength(1);
    expect(result.parcels[0]?.package).toBeNull();
    expect(result.parcels[0]?.outer).toEqual(sides('1800', '200', '100'));
  });

  it('reports ITEM_TOO_LARGE only when a unit exceeds the method limits', () => {
    const result = pack(
      [{ variant_id: 'ski', weight: d('3000'), dims: sides('700', '100', '100') }],
      [small],
      [d('640'), d('380'), d('410')],
    );
    expect(result).toEqual({ ok: false, code: 'ITEM_TOO_LARGE', variant_id: 'ski' });
  });

  it('uses only packages within the parcel limits, else a virtual box of the limits', () => {
    const limits: [bigint, bigint, bigint] = [d('640'), d('380'), d('410')];
    const result = pack(
      [{ variant_id: 'v', weight: d('1000'), dims: sides('500', '300', '300') }],
      [large],
      limits,
    );
    // L (outer 610×410×410) is beyond the 380 mm limit: the unit goes into the limits box
    expect(result.ok && result.parcels[0]?.package).toBeNull();
  });

  it('places units without dimensions by weight into open parcels, else the default package', () => {
    const fallback = box('D', sides('350', '250', '150'), { is_default: true, tare: d('50') });
    const result = pack(
      [
        { variant_id: 'known', weight: d('500'), dims: sides('250', '150', '80') },
        { variant_id: 'unknown', weight: d('700'), dims: null },
      ],
      [small, fallback],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.parcels).toHaveLength(1);
    expect(result.parcels[0]?.dimensions_unknown).toBe(true);
    const alone = pack([{ variant_id: 'u', weight: d('700'), dims: null }], [small, fallback]);
    expect(alone.ok && alone.parcels[0]?.package?.id).toBe('D');
  });

  it('packs a hundred units deterministically and fast', () => {
    const units = Array.from({ length: 100 }, (_, index) => ({
      variant_id: `v${String(index % 7)}`,
      weight: d(String(100 + index)),
      dims: sides(String(50 + (index % 9) * 20), '80', String(30 + (index % 5) * 10)),
    }));
    const started = performance.now();
    const first = pack(units, [small, medium, large]);
    const elapsed = performance.now() - started;
    expect(pack(units, [small, medium, large])).toEqual(first);
    expect(elapsed).toBeLessThan(50);
  });
});

describe('§8.6 billable weight with packing', () => {
  it('AC-F17-11: a single 40×30×20 cm parcel of 3 kg bills 4.8 kg with divisor 5000', () => {
    const parcel = box('P', sides('390', '290', '190'), { outer: sides('400', '300', '200') });
    const cart = buildProfile([item({ weight: d('3000'), dims: sides('300', '250', '150') })], 0n, [
      parcel,
    ]);
    const m = method({ use_dimensional_weight: true, dim_divisor: 5000 });
    expect(grams(billableWeight(m, cart))).toBe('4800.0');
  });

  it('falls back to the carrier account divisor, then 5000', () => {
    const parcel = box('P', sides('390', '290', '190'), { outer: sides('400', '300', '200') });
    const cart = buildProfile([item({ weight: d('1000'), dims: sides('300', '250', '150') })], 0n, [
      parcel,
    ]);
    const viaCarrier = method({ use_dimensional_weight: true, carrier_dim_divisor: 6000 });
    expect(grams(billableWeight(viaCarrier, cart))).toBe('4000.0');
  });

  it('adds the tare of the packages when the method packs (parcel limits)', () => {
    const cart = buildProfile([item({ weight: d('1000'), dims: sides('250', '150', '80') })], 0n, [
      small,
    ]);
    expect(grams(billableWeight(method(), cart))).toBe('1000.0');
    const limited = method({ max_parcel: [d('640'), d('380'), d('410')] });
    expect(grams(billableWeight(limited, cart))).toBe('1100.0');
  });

  it('checks weight limits against the packed weight (BR-F17-15)', () => {
    const cart = buildProfile([item({ weight: d('24950'), dims: sides('250', '150', '80') })], 0n, [
      small,
    ]);
    const locker = method({ max_parcel: [d('640'), d('380'), d('410')], max_weight: d('25000') });
    expect(eligibility(locker, dest, cart)?.code).toBe('WEIGHT_OUT_OF_RANGE');
  });
});

describe('§8.4.1 check 7 with packing (BR-F17-19)', () => {
  const locker = method({ max_parcel: [d('640'), d('380'), d('410')], max_parcels: 1 });

  it('AC-F17-12: an item of 700×100×100 mm is PARCEL_TOO_LARGE for a 640×380×410 locker', () => {
    const cart = buildProfile([item({ dims: sides('700', '100', '100') })], 0n, [small]);
    expect(eligibility(locker, dest, cart)).toEqual({
      code: 'PARCEL_TOO_LARGE',
      details: { variant_id: 'v1' },
    });
  });

  it('refuses a cart that needs more parcels than allowed with TOO_MANY_PARCELS', () => {
    const cart = buildProfile([item({ quantity: 3, dims: sides('600', '380', '200') })], 0n, []);
    expect(eligibility(locker, dest, cart)).toEqual({
      code: 'TOO_MANY_PARCELS',
      details: { parcel_count: 2, max_parcels: 1 },
    });
    // two units of 45.6 dm³ share the 99.7 dm³ locker (virtual box: no fill factor)
    const two = buildProfile([item({ quantity: 2, dims: sides('600', '380', '200') })], 0n, []);
    expect(eligibility(locker, dest, two)).toBeNull();
  });

  it('allows a cart whose dimensions are unknown (weight only)', () => {
    const cart = buildProfile([item({ quantity: 4, dims: null })], 0n, []);
    expect(eligibility(locker, dest, cart)).toBeNull();
  });
});
