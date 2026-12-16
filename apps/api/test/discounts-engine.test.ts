import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canonicalJson, evaluateItemsAndOrder } from '../src/discounts/engine/engine.js';
import { presentResult } from '../src/discounts/engine/present.js';
import { allocate, parseDecimal, percentOf } from '../src/discounts/money.js';
import {
  CHANNEL,
  config,
  context,
  id,
  line,
  promotion,
  rule,
  scenario,
  voucher,
} from './support/engine-fixtures.js';

/**
 * F13.5: the pure engine (§8.1 – §8.6) — money and allocation edge cases (01 §6.1), best catalogue
 * price (AC-F13-02), spend tiers with allocation (AC-F13-08), order promotion then voucher
 * compounding (AC-F13-10) and determinism (AC-F13-42).
 */

const minor = (value: string) => parseDecimal(value);

describe('money (01 §6.1)', () => {
  it('rounds percentages half up to the minor unit', () => {
    expect(percentOf(minor('0.05'), minor('50'), 2)).toBe(minor('0.03'));
    expect(percentOf(minor('0.05'), minor('10'), 2)).toBe(minor('0.01'));
    expect(percentOf(minor('1299.00'), minor('20'), 2)).toBe(minor('259.80'));
    expect(percentOf(minor('100'), minor('33.3333'), 0)).toBe(minor('33'));
    expect(percentOf(minor('0.125'), minor('100'), 3)).toBe(minor('0.125'));
  });

  it('allocates proportionally with the remainder on the largest line and an exact sum', () => {
    const shares = allocate(minor('10.00'), [minor('10.00'), minor('10.00'), minor('10.00')], 2);
    expect(shares.reduce((a, b) => a + b, 0n)).toBe(minor('10.00'));
    // Ties go to the first of the largest lines.
    expect(shares).toEqual([minor('3.34'), minor('3.33'), minor('3.33')]);
    const uneven = allocate(minor('0.05'), [minor('0.01'), minor('100.00'), minor('0.02')], 2);
    expect(uneven).toEqual([0n, minor('0.05'), 0n]);
    const largest = allocate(minor('1.00'), [minor('3.00'), minor('3.00'), minor('5.00')], 2);
    // 0.2727 → 0.27, 0.2727 → 0.27, 0.4545 → 0.45: the missing 0.01 goes to the largest line.
    expect(largest).toEqual([minor('0.27'), minor('0.27'), minor('0.46')]);
    expect(allocate(minor('5.00'), [0n, 0n], 2)).toEqual([0n, 0n]);
    expect(allocate(0n, [minor('1'), minor('2')], 2)).toEqual([0n, 0n]);
  });

  it('never allocates more than a line holds', () => {
    const shares = allocate(minor('3.00'), [minor('1.00'), minor('2.00')], 2);
    expect(shares).toEqual([minor('1.00'), minor('2.00')]);
    expect(() => allocate(minor('3.01'), [minor('1.00'), minor('2.00')], 2)).toThrow(RangeError);
  });
});

describe('catalogue promotions (AC-F13-02)', () => {
  it('applies only the best catalogue price and traces the loser', () => {
    const ctx = context([line(1, '149.00')]);
    const percent = promotion({
      id: id(101),
      name: '15 % ties',
      rules: [rule({ id: id(501), value: '15' })],
    });
    const fixedPrice = promotion({
      id: id(102),
      name: 'Ties for 119',
      rules: [
        rule({
          id: id(502),
          reward_value_type: 'fixed_price',
          value: '119.00',
        }),
      ],
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [percent, fixedPrice]));
    expect(result.lines[0]?.catalogue_unit_price).toBe(minor('119.00'));
    expect(result.applied_discounts).toHaveLength(1);
    expect(result.applied_discounts[0]).toMatchObject({
      source_id: id(102),
      discount_class: 'catalogue',
      amount: minor('30.00'),
    });
    const loser = result.trace?.find((entry) => entry.source.id === id(101));
    expect(loser?.status).toBe('not_applied');
    expect(loser?.reasons.map((reason) => reason.code)).toContain('LOST_TO_BETTER_CATALOGUE');
  });
});

describe('spend tiers (AC-F13-08)', () => {
  it('applies the highest tier reached and allocates it exactly', () => {
    const ctx = context([line(1, '200.00'), line(2, '130.00'), line(3, '80.00')]);
    const tiers = promotion({
      id: id(103),
      type: 'tiered',
      rules: [
        rule({
          id: id(503),
          reward_type: 'subtotal_discount',
          reward_value_type: 'fixed',
          tier_basis: 'subtotal',
          channels: {
            [CHANNEL]: {
              currency: 'PLN',
              reward_value: null,
              max_discount_amount: null,
              bundle_price_amount: null,
              tiers: [
                { threshold: '200.00', value_type: 'fixed', value: '20.00' },
                { threshold: '400.00', value_type: 'fixed', value: '50.00' },
              ],
            },
          },
        }),
      ],
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [tiers]));
    const applied = result.applied_discounts.find((entry) => entry.source_id === id(103));
    expect(applied?.amount).toBe(minor('50.00'));
    expect(applied?.application_count).toBe(2);
    const allocations = applied?.allocations ?? [];
    expect(allocations.reduce((a, b) => a + b.amount, 0n)).toBe(minor('50.00'));
    // 50 × 200/410 = 24.39, 50 × 130/410 = 15.85, 50 × 80/410 = 9.76.
    expect(allocations).toEqual([
      { line_id: 'chl_1', amount: minor('24.39') },
      { line_id: 'chl_2', amount: minor('15.85') },
      { line_id: 'chl_3', amount: minor('9.76') },
    ]);
    expect(result.discounted_subtotal).toBe(minor('360.00'));
  });

  it('puts the rounding remainder on the largest line', () => {
    const ctx = context([line(1, '100.00'), line(2, '100.00'), line(3, '210.00')]);
    const tiers = promotion({
      id: id(108),
      type: 'tiered',
      rules: [
        rule({
          reward_type: 'subtotal_discount',
          reward_value_type: 'fixed',
          tier_basis: 'subtotal',
          channels: {
            [CHANNEL]: {
              currency: 'PLN',
              reward_value: null,
              max_discount_amount: null,
              bundle_price_amount: null,
              tiers: [
                { threshold: '200.00', value_type: 'fixed', value: '20.00' },
                { threshold: '400.00', value_type: 'fixed', value: '50.00' },
              ],
            },
          },
        }),
      ],
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [tiers]));
    // 12.195 → 12.20, 12.20, 25.609 → 25.61 is 50.01: the largest line gives the 0.01 back.
    expect(result.applied_discounts[0]?.allocations).toEqual([
      { line_id: 'chl_1', amount: minor('12.20') },
      { line_id: 'chl_2', amount: minor('12.20') },
      { line_id: 'chl_3', amount: minor('25.60') },
    ]);
  });

  it('applies nothing below the first tier', () => {
    const ctx = context([line(1, '150.00')]);
    const tiers = promotion({
      id: id(104),
      type: 'tiered',
      rules: [
        rule({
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
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [tiers]));
    expect(result.applied_discounts).toEqual([]);
    expect(result.discounted_subtotal).toBe(minor('150.00'));
  });
});

describe('order promotion then voucher (AC-F13-10)', () => {
  it('compounds: the voucher applies to what the promotion left', () => {
    const ctx = context([line(1, '100.00'), line(2, '300.00')], { voucher_codes: ['WELCOME5'] });
    const order = promotion({
      id: id(105),
      type: 'order',
      rules: [rule({ id: id(505), reward_type: 'subtotal_discount', value: '10' })],
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [order], [voucher({})]));
    const promo = result.applied_discounts.find((entry) => entry.source === 'promotion');
    const code = result.applied_discounts.find((entry) => entry.source === 'voucher');
    expect(promo?.amount).toBe(minor('40.00'));
    expect(code?.amount).toBe(minor('18.00'));
    // 400 → 360 → 342: 14.5 % in all, never 15 %.
    expect(result.discounted_subtotal).toBe(minor('342.00'));
    expect(result.voucher_code_states).toMatchObject([
      { code: 'WELCOME5', status: 'applied', error_code: null, params: {} },
    ]);
    for (const applied of result.applied_discounts) {
      expect(applied.allocations.reduce((a, b) => a + b.amount, 0n)).toBe(applied.amount);
    }
  });

  it('reports a voucher below its minimum spend as inactive with a code, not a message', () => {
    const ctx = context([line(1, '100.00')], { voucher_codes: ['WELCOME5'] });
    const result = evaluateItemsAndOrder(
      ctx,
      config(ctx, [], [voucher({ min_spent_amount: '150.00' })]),
    );
    expect(result.voucher_code_states[0]).toMatchObject({
      status: 'inactive',
      error_code: 'VOUCHER_MIN_SPEND_NOT_REACHED',
    });
    expect(result.applied_discounts).toEqual([]);
  });
});

describe('determinism (AC-F13-42)', () => {
  it('gives byte-identical results and hashes for the same input', () => {
    const first = scenario();
    const second = scenario();
    const a = canonicalJson(presentResult(evaluateItemsAndOrder(first.ctx, first.config)));
    const b = canonicalJson(presentResult(evaluateItemsAndOrder(second.ctx, second.config)));
    expect(a).toBe(b);
    // Options do not change the hash; the input does.
    const quiet = evaluateItemsAndOrder({ ...first.ctx, options: { trace: false } }, first.config);
    expect(quiet.input_hash).toBe(evaluateItemsAndOrder(first.ctx, first.config).input_hash);
    const changed = evaluateItemsAndOrder({ ...first.ctx, voucher_codes: [] }, first.config);
    expect(changed.input_hash).not.toBe(quiet.input_hash);
  });

  it('gives the same bytes in another process', () => {
    const here = canonicalJson(
      presentResult(evaluateItemsAndOrder(scenario().ctx, scenario().config)),
    );
    const hook = fileURLToPath(new URL('./support/ts-resolve.ts', import.meta.url));
    const script = fileURLToPath(new URL('./support/engine-scenario.ts', import.meta.url));
    const other = execFileSync(process.execPath, ['--import', hook, script], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
    expect(other.trim()).toBe(here);
  });
});
