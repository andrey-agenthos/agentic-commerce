import { describe, expect, it } from 'vitest';
import {
  calculateFlatRates,
  type ClassInfo,
  type EngineInput,
  type RateRow,
} from '../src/taxes/engine/engine.js';
import { allocate, divRoundHalfUp, parseDecimal } from '../src/taxes/engine/money.js';

const STANDARD: ClassInfo = {
  id: 'std',
  code: 'standard',
  name: 'Standard',
  rate_category: 'standard',
};
const REDUCED: ClassInfo = {
  id: 'red',
  code: 'reduced',
  name: 'Reduced',
  rate_category: 'reduced',
};
const GIFT: ClassInfo = {
  id: 'gift',
  code: 'gift',
  name: 'Gift cards',
  rate_category: 'not_taxable',
};
const SHIPPING: ClassInfo = {
  id: 'shp',
  code: 'shipping',
  name: 'Shipping',
  rate_category: 'standard',
};

const row = (
  tax_class_id: string | null,
  country_code: string,
  rate: string,
  subdivision_code: string | null = null,
): RateRow => ({
  tax_class_id,
  country_code,
  subdivision_code,
  rate,
  label: null,
  valid_from: null,
  valid_until: null,
});

const EU = new Set(['PL', 'DE', 'FR']);
const territory = {
  isEuMember: (code: string) => EU.has(code),
  inEuVatTerritory: (code: string) => EU.has(code),
};

function input(overrides: Partial<EngineInput>): EngineInput {
  return {
    currency: 'EUR',
    decimals: 2,
    channelDefaultCountry: 'PL',
    address: { country: 'PL', country_area: null },
    taxPoint: '2026-12-02',
    config: {
      charge_taxes: true,
      shipping_mode: 'tax_class',
      reverse_charge: true,
      entered_gross: true,
      display_gross: true,
      gross_basis: 'stable_gross',
      zero_rated_gross: 'remove_reference_tax',
    },
    env: {
      origin_country: 'PL',
      origin_subdivision: null,
      eu_rate_basis: 'destination',
      missing_rate_policy: 'zero',
      registered_countries: [],
    },
    territory,
    rates: [
      row('std', 'PL', '23.0000'),
      row('std', 'DE', '19.0000'),
      row('red', 'PL', '5.0000'),
      row('shp', 'PL', '23.0000'),
    ],
    lines: [],
    shipping: null,
    isEstimate: false,
    source: 'flat_rates',
    trace: false,
    now: new Date('2026-12-02T10:00:00Z'),
    ...overrides,
  };
}

const line = (id: string, total: string, taxClass: ClassInfo = STANDARD, quantity = 1) => ({
  id,
  quantity,
  total: parseDecimal(total),
  taxClass,
  isShippingRequired: true,
});

describe('money', () => {
  it('rounds half up and allocates the remainder to the largest weight', () => {
    expect(divRoundHalfUp(5n, 2n)).toBe(3n);
    expect(divRoundHalfUp(-5n, 2n)).toBe(-3n);
    const shares = allocate(parseDecimal('10.00'), [1n, 1n, 1n], 2);
    expect(shares.reduce((a, b) => a + b, 0n)).toBe(parseDecimal('10.00'));
  });
});

describe('flat-rate engine (F12 §8)', () => {
  it('AC-F12-01: gross 123.00 to PL at 23 % → tax 23.00, net 100.00, domestic', () => {
    const result = calculateFlatRates(input({ lines: [line('l1', '123.00')] }));
    expect(result.lines[0]).toMatchObject({
      tax_amount: '23.00',
      total_net: '100.00',
      total_gross: '123.00',
      tax_scheme: 'domestic',
      tax_country: 'PL',
      tax_rate: '23.0000',
    });
    expect(result.totals).toEqual({ net: '100.00', tax: '23.00', gross: '123.00' });
  });

  it('AC-F12-02: net 100.00 at 8.25 % in a US area → tax 8.25, gross 108.25', () => {
    const result = calculateFlatRates(
      input({
        currency: 'USD',
        channelDefaultCountry: 'US',
        address: { country: 'US', country_area: 'US-TX' },
        config: { ...input({}).config, entered_gross: false, display_gross: false },
        env: { ...input({}).env, origin_country: 'US' },
        territory: { isEuMember: () => false, inEuVatTerritory: () => false },
        rates: [row(null, 'US', '8.2500', 'US-TX')],
        lines: [line('l1', '100.00')],
      }),
    );
    expect(result.lines[0]).toMatchObject({
      tax_amount: '8.25',
      total_net: '100.00',
      total_gross: '108.25',
      tax_scheme: 'domestic',
    });
  });

  it('AC-F12-03: EU gross 123.00 from PL to DE (19 %) → tax 19.64, net 103.36, oss', () => {
    const result = calculateFlatRates(
      input({ address: { country: 'DE', country_area: null }, lines: [line('l1', '123.00')] }),
    );
    expect(result.lines[0]).toMatchObject({
      tax_amount: '19.64',
      total_net: '103.36',
      tax_scheme: 'oss',
      tax_country: 'DE',
    });
  });

  it('AC-F12-04: stable_net → net 100.00, tax 19.00, gross 119.00', () => {
    const base = input({});
    const result = calculateFlatRates(
      input({
        address: { country: 'DE', country_area: null },
        config: { ...base.config, gross_basis: 'stable_net' },
        lines: [line('l1', '123.00')],
      }),
    );
    expect(result.lines[0]).toMatchObject({
      tax_amount: '19.00',
      total_net: '100.00',
      total_gross: '119.00',
      tax_scheme: 'oss',
    });
  });

  it('AC-F12-08: book 45.00 (5 %) + shirt 135.00 (23 %) → 2.14 + 25.24 = 27.38', () => {
    const result = calculateFlatRates(
      input({ lines: [line('book', '45.00', REDUCED), line('shirt', '135.00')] }),
    );
    expect(result.lines.map((entry) => entry.tax_amount)).toEqual(['2.14', '25.24']);
    expect(result.totals.tax).toBe('27.38');
  });

  it('AC-F12-09: weighted shipping 10.00 → portions 2.81 / 7.19, tax 0.13 + 1.34 = 1.47', () => {
    const base = input({});
    const result = calculateFlatRates(
      input({
        config: { ...base.config, shipping_mode: 'weighted_by_lines' },
        lines: [line('book', '45.00', REDUCED), line('shirt', '135.00')],
        shipping: { total: parseDecimal('10.00'), taxClass: SHIPPING },
      }),
    );
    expect(result.shipping).toMatchObject({ tax_amount: '1.47', total_gross: '10.00' });
    expect(result.shipping?.tax_breakdown.components).toEqual([
      { rate: '5.0000', taxable_amount: '2.68', tax_amount: '0.13', tax_class_id: 'red' },
      { rate: '23.0000', taxable_amount: '5.85', tax_amount: '1.34', tax_class_id: 'std' },
    ]);
  });

  it('shipping by tax class takes the class rate', () => {
    const result = calculateFlatRates(
      input({
        lines: [line('shirt', '123.00')],
        shipping: { total: parseDecimal('12.30'), taxClass: SHIPPING },
      }),
    );
    expect(result.shipping).toMatchObject({ tax_amount: '2.30', total_net: '10.00' });
    expect(result.totals.gross).toBe('135.30');
  });

  it('AC-F12-13: a gift card line is not taxable, and other lines keep their tax', () => {
    const result = calculateFlatRates(
      input({ lines: [line('card', '50.00', GIFT), line('shirt', '123.00')] }),
    );
    expect(result.lines[0]).toMatchObject({
      tax_scheme: 'not_taxable',
      tax_amount: '0.00',
      total_gross: '50.00',
    });
    expect(result.lines[1]?.tax_amount).toBe('23.00');
  });

  it('charges nothing when the channel does not charge taxes', () => {
    const base = input({});
    const result = calculateFlatRates(
      input({ config: { ...base.config, charge_taxes: false }, lines: [line('l1', '123.00')] }),
    );
    expect(result.lines[0]).toMatchObject({
      tax_scheme: 'no_tax',
      tax_amount: '0.00',
      total_net: '123.00',
    });
  });

  it('exports outside the EU VAT territory at 0 %, removing the reference tax from gross prices', () => {
    const result = calculateFlatRates(
      input({ address: { country: 'US', country_area: null }, lines: [line('l1', '123.00')] }),
    );
    expect(result.lines[0]).toMatchObject({
      tax_scheme: 'export',
      tax_amount: '0.00',
      total_net: '100.00',
      total_gross: '100.00',
    });
    const kept = calculateFlatRates(
      input({
        address: { country: 'US', country_area: null },
        config: { ...input({}).config, zero_rated_gross: 'keep_gross' },
        lines: [line('l1', '123.00')],
      }),
    );
    expect(kept.lines[0]).toMatchObject({ total_net: '123.00', total_gross: '123.00' });
  });

  it('reverse charge applies with a valid buyer VAT ID in another member state', () => {
    const result = calculateFlatRates(
      input({
        address: { country: 'FR', country_area: null },
        buyerVatValidFor: (country) => country === 'FR',
        lines: [line('l1', '123.00')],
      }),
    );
    expect(result.lines[0]).toMatchObject({
      tax_scheme: 'reverse_charge',
      tax_amount: '0.00',
      total_net: '100.00',
    });
    const domestic = calculateFlatRates(
      input({ buyerVatValidFor: () => true, lines: [line('l1', '123.00')] }),
    );
    expect(domestic.lines[0]?.tax_scheme).toBe('domestic');
  });

  it('uses the origin rates for cross-border sales under the origin basis', () => {
    const base = input({});
    const result = calculateFlatRates(
      input({
        address: { country: 'DE', country_area: null },
        env: { ...base.env, eu_rate_basis: 'origin' },
        lines: [line('l1', '123.00')],
      }),
    );
    expect(result.lines[0]).toMatchObject({
      tax_scheme: 'origin_distance',
      tax_country: 'PL',
      tax_amount: '23.00',
    });
  });

  it('applies the missing-rate policy', () => {
    const lonely = input({
      address: { country: 'DE', country_area: null },
      rates: [],
      lines: [line('l1', '100.00')],
    });
    const zero = calculateFlatRates(lonely);
    expect(zero.lines[0]?.tax_amount).toBe('0.00');
    expect(zero.warnings).toEqual([
      { code: 'MISSING_TAX_RATE', details: { tax_class_id: 'std', country: 'DE' } },
    ]);
    expect(() =>
      calculateFlatRates({ ...lonely, env: { ...lonely.env, missing_rate_policy: 'error' } }),
    ).toThrow(/No tax rate/);
    const fallback = calculateFlatRates({
      ...lonely,
      rates: [row(null, 'PL', '23.0000')],
      env: { ...lonely.env, missing_rate_policy: 'use_country_default' },
    });
    expect(fallback.lines[0]?.tax_rate).toBe('23.0000');
  });

  it('prefers the class row over the default row and a window over none', () => {
    const result = calculateFlatRates(
      input({
        rates: [
          row(null, 'PL', '8.0000'),
          row('std', 'PL', '23.0000'),
          { ...row('std', 'PL', '25.0000'), valid_from: '2027-01-01' },
        ],
        lines: [line('l1', '123.00'), line('l2', '108.00', REDUCED)],
      }),
    );
    expect(result.lines.map((entry) => entry.tax_rate)).toEqual(['23.0000', '8.0000']);
  });

  it('summarises per scheme, country and rate, and traces on request', () => {
    const result = calculateFlatRates(
      input({
        trace: true,
        lines: [line('a', '123.00'), line('b', '246.00')],
      }),
    );
    expect(result.summary).toEqual([
      { scheme: 'domestic', country: 'PL', rate: '23.0000', taxable: '300.00', tax: '69.00' },
    ]);
    expect(result.trace?.map((step) => step.step)).toContain('scheme');
  });

  it('gives unit prices as display values only', () => {
    const result = calculateFlatRates(input({ lines: [line('l1', '123.00', STANDARD, 3)] }));
    expect(result.lines[0]).toMatchObject({ unit_net: '33.33', unit_gross: '41.00' });
  });
});
