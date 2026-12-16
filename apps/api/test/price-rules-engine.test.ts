import { parseRate } from '@commerce/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyMargin,
  derive,
  effectiveRate,
  guardTripped,
  planVariant,
  roundRule,
  roundRuleUp,
  type RuleMath,
  type RuleRounding,
} from '../src/price-lists/rules-engine.js';
import { formatDecimal, parseDecimal } from '../src/taxes/engine/money.js';

// F12 §8.7.2 – 8.7.3 (slice F12.10): derivation, rounding and the margin floor, pure.

const d = (value: string) => parseDecimal(value);
const text = (units: bigint) => formatDecimal(units, 2);
const NET = { net100: d('100') };

const math = (overrides: Partial<RuleMath> = {}): RuleMath => ({
  rate: parseRate('0.2326'),
  markup: d('5'),
  rounding: 'up_to_99',
  customEnding: null,
  roundingMinPrice: 0n,
  applyToCompareAt: true,
  convertCost: true,
  minMargin: null,
  marginPolicy: 'raise_to_min_margin',
  decimals: 2,
  ...overrides,
});

describe('channel price derivation (§8.7.2)', () => {
  it('AC-F12-22: 100.00 PLN × 0.2326 × 1.05 = 24.423 → up_to_99 → 24.99 EUR', () => {
    const { raw, rounded } = derive(d('100'), math());
    expect(formatDecimal(raw, 4)).toBe('24.4230');
    expect(text(rounded)).toBe('24.99');
  });

  it('AC-F12-23: a 30 % floor over a 20.00 cost raises 24.99 to 28.99 (min 28.5714)', () => {
    const rule = math({ minMargin: d('30') });
    const outcome = applyMargin(d('24.99'), d('20'), rule, NET);
    expect(outcome.kind).toBe('raised');
    expect(text(outcome.price)).toBe('28.99');
    const plan = planVariant({
      rule,
      source: { price: '100.0000', compare_at: null, cost: null },
      target: { price: '20.0000', compare_at: null, cost: '20.0000' },
      locked: false,
      createMissing: false,
      factor: NET,
    });
    expect(plan.rounded && text(plan.rounded)).toBe('24.99');
    expect(plan.price && text(plan.price)).toBe('28.99');
    expect(plan.flags).toContain('raised_to_margin');
  });

  it('measures the margin on net prices in a gross channel (BR-F12-65)', () => {
    // 17 % VAT: the net of 100.00 is 85.47.
    const gross = { net100: d('85.4701') };
    const rule = math({ minMargin: d('30'), rounding: 'nearest_minor' });
    const kept = applyMargin(d('30'), d('17'), rule, gross); // net 25.64, margin 33.7 %
    expect(kept.kind).toBe('ok');
    const raised = applyMargin(d('25'), d('17'), rule, gross); // net 21.37, margin 20.4 %
    expect(raised.kind).toBe('raised');
    // min net 24.2858 → gross 28.4144 → 28.42
    expect(text(raised.price)).toBe('28.42');
  });

  it('skips or flags below the floor by policy', () => {
    expect(
      applyMargin(d('24.99'), d('20'), math({ minMargin: d('30'), marginPolicy: 'skip' }), NET)
        .kind,
    ).toBe('skip');
    expect(
      applyMargin(
        d('24.99'),
        d('20'),
        math({ minMargin: d('30'), marginPolicy: 'apply_and_flag' }),
        NET,
      ).kind,
    ).toBe('flagged');
  });

  it('rounds below rounding_min_price to the minor unit only', () => {
    const rule = math({ roundingMinPrice: d('5') });
    expect(text(derive(d('10'), rule).rounded)).toBe('2.44');
  });

  it('applies the FX buffer to the rate', () => {
    expect(formatDecimal(effectiveRate(parseRate('0.2326'), d('2')) / 1_000_000n, 4)).toBe(
      '0.2372',
    );
  });

  it('drops a compare-at that is not above the price and leaves locked variants alone', () => {
    const plan = planVariant({
      rule: math(),
      source: { price: '100.0000', compare_at: '100.0000', cost: null },
      target: { price: '20.0000', compare_at: null, cost: null },
      locked: false,
      createMissing: false,
      factor: NET,
    });
    expect(plan.compareAt).toBeNull();
    const locked = planVariant({
      rule: math(),
      source: { price: '100.0000', compare_at: null, cost: null },
      target: undefined,
      locked: true,
      createMissing: true,
      factor: NET,
    });
    expect(locked.flags).toEqual(['locked']);
    expect(locked.write).toBe(false);
  });
});

describe('psychological rounding (§8.7.3)', () => {
  const cases: [RuleRounding, string, string][] = [
    ['none', '23.456', '23.46'],
    ['nearest_minor', '23.456', '23.46'],
    ['nearest_unit', '23.49', '23.00'],
    ['nearest_unit', '23.50', '24.00'],
    ['up_to_99', '23.10', '23.99'],
    ['up_to_99', '23.99', '23.99'],
    ['up_to_99', '24.00', '24.99'],
    ['up_to_95', '23.96', '24.95'],
    ['up_to_90', '23.10', '23.90'],
    ['up_to_00', '23.01', '24.00'],
    ['nearest_5', '23.10', '25.00'],
    ['nearest_5', '22.40', '20.00'],
    ['nearest_10', '24.99', '20.00'],
    ['nearest_10', '25.00', '30.00'],
  ];
  it.each(cases)('%s: %s → %s', (mode, x, out) => {
    expect(text(roundRule(d(x), mode, 2, null))).toBe(out);
  });

  it('custom ending 0.49: 23.10 → 23.49, 23.60 → 24.49', () => {
    expect(text(roundRule(d('23.10'), 'custom_ending', 2, d('0.49')))).toBe('23.49');
    expect(text(roundRule(d('23.60'), 'custom_ending', 2, d('0.49')))).toBe('24.49');
  });

  it('0-decimal currencies end on the last two digits', () => {
    expect(formatDecimal(roundRule(d('1234'), 'up_to_99', 0, null), 0)).toBe('1299');
    expect(formatDecimal(roundRule(d('1234'), 'up_to_00', 0, null), 0)).toBe('1300');
  });

  it('rounds up for the margin floor, never below it', () => {
    expect(text(roundRuleUp(d('22.40'), 'nearest_5', 2, null))).toBe('25.00');
    expect(text(roundRuleUp(d('23.001'), 'none', 2, null))).toBe('23.01');
  });
});

describe('FX guard (BR-F12-64)', () => {
  it('trips above the guard, not at it', () => {
    const last = parseRate('0.2326');
    expect(guardTripped(parseRate('0.2605'), last, d('10'))).toBe(true); // +12 %
    expect(guardTripped(parseRate('0.2500'), last, d('10'))).toBe(false); // +7.5 %
    expect(guardTripped(parseRate('0.2605'), null, d('10'))).toBe(false);
  });
});
