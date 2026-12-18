import { describe, expect, it } from 'vitest';
import { evaluateItemsAndOrder } from '../src/discounts/engine/engine.js';
import { parseDecimal } from '../src/discounts/money.js';
import { config, context, id, line, promotion, rule } from './support/engine-fixtures.js';

/**
 * F13 §8.6.4 manual discounts (F18 draft orders and order edits): a line discount after
 * catalogue promotions, an order discount last, combinability ignored and BR-F13-14 bounds.
 */

const minor = (value: string) => parseDecimal(value);

describe('manual discounts (§8.6.4)', () => {
  it('applies a line discount on the catalogue price and an order discount last', () => {
    const ctx = context([line(1, '100.00', 2), line(2, '50.00')], {
      surface: 'draft_order',
      manual_discounts: [
        { scope: 'line', line_id: 'chl_1', value_type: 'percentage', value: '10', reason: 'Loyal' },
        { scope: 'order', line_id: null, value_type: 'fixed', value: '30.00', reason: 'Goodwill' },
      ],
    });
    const catalogue = promotion({
      id: id(101),
      type: 'catalogue',
      rules: [rule({ value: '20' })],
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, [catalogue]));
    // 2 × 100 → 160 after the 20 % catalogue promotion; 10 % of 160 = 16.
    const lineManual = result.applied_discounts.find(
      (entry) => entry.source === 'manual' && entry.scope === 'line',
    );
    expect(lineManual).toMatchObject({
      line_id: 'chl_1',
      discount_class: 'line',
      name: 'Loyal',
      reason: 'Loyal',
      amount: minor('16.00'),
    });
    const orderManual = result.applied_discounts.at(-1);
    expect(orderManual).toMatchObject({ source: 'manual', scope: 'order', amount: minor('30.00') });
    // Line 2: 50 → 40 by the promotion; the order discount spreads over 144 and 40 (Σ = 30).
    const shares = orderManual?.allocations.map((entry) => entry.amount) ?? [];
    expect(shares.reduce((a, b) => a + b, 0n)).toBe(minor('30.00'));
    const totals = result.lines.map((entry) => entry.total);
    expect(totals.reduce((a, b) => a + b, 0n)).toBe(minor('154.00'));
  });

  it('never takes a line or the order below zero (BR-F13-14)', () => {
    const ctx = context([line(1, '20.00')], {
      surface: 'draft_order',
      manual_discounts: [
        {
          scope: 'line',
          line_id: 'chl_1',
          value_type: 'fixed',
          value: '25.00',
          reason: 'Too much',
        },
        { scope: 'order', line_id: null, value_type: 'percentage', value: '50', reason: 'Half' },
      ],
    });
    const result = evaluateItemsAndOrder(ctx, config(ctx, []));
    expect(result.applied_discounts).toHaveLength(1);
    expect(result.applied_discounts[0]?.amount).toBe(minor('20.00'));
    expect(result.lines[0]?.total).toBe(0n);
  });

  it('ignores a line discount for a line that is not in the cart', () => {
    const ctx = context([line(1, '20.00')], {
      manual_discounts: [
        { scope: 'line', line_id: 'chl_9', value_type: 'fixed', value: '5.00', reason: 'Gone' },
      ],
    });
    expect(evaluateItemsAndOrder(ctx, config(ctx, [])).applied_discounts).toEqual([]);
  });
});
