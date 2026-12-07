import { describe, expect, it } from 'vitest';
import {
  evaluatePredicate,
  validatePredicate,
  type Facts,
  type PredicateNode,
} from '../src/discounts/predicate.js';

/** F13.2: the predicate grammar, limits and the three-valued evaluator (§8.2, AC-F13-38 prerequisites). */

const money = (amount: string) => ({ by_currency: { PLN: amount } });
const facts = (values: Record<string, unknown>, currency = 'PLN'): Facts => ({
  currency,
  get: (field) => values[field],
});
const order = (predicate: unknown) => validatePredicate(predicate, { kind: 'order' });
const catalogue = (predicate: unknown) => validatePredicate(predicate, { kind: 'catalogue' });
const evaluated = (node: PredicateNode, values: Record<string, unknown>) =>
  evaluatePredicate(node, facts(values));

describe('predicate validation', () => {
  it('accepts a leaf in the field and operator matrix', () => {
    expect(order({ field: 'subtotal', op: 'gte', value: money('200.00') }).valid).toBe(true);
    expect(order({ field: 'first_order', op: 'eq', value: true }).valid).toBe(true);
  });

  it('rejects an operator that the field does not support', () => {
    const result = order({ field: 'subtotal', op: 'in', value: ['1'] });
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.path).toContain('predicate');
  });

  it('rejects an unknown field and a field of the other kind', () => {
    expect(order({ field: 'nonsense', op: 'eq', value: 1 }).valid).toBe(false);
    expect(order({ field: 'category', op: 'in', value: [] }).valid).toBe(false);
    expect(catalogue({ field: 'subtotal', op: 'gte', value: money('1') }).valid).toBe(false);
  });

  it('rejects malformed money literals', () => {
    expect(
      order({ field: 'subtotal', op: 'gte', value: { by_currency: { PLN: '12,50' } } }).valid,
    ).toBe(false);
    expect(order({ field: 'subtotal', op: 'gte', value: 'abc' }).valid).toBe(false);
  });

  it('accepts nested and/or/not combinators', () => {
    const result = order({
      and: [
        { field: 'subtotal', op: 'gte', value: money('100') },
        {
          or: [
            { field: 'first_order', op: 'eq', value: true },
            { not: { field: 'customer_authenticated', op: 'eq', value: false } },
          ],
        },
      ],
    });
    expect(result.valid, JSON.stringify(result.errors)).toBe(true);
  });

  it('enforces the depth limit of 6', () => {
    let node: unknown = { field: 'first_order', op: 'eq', value: true };
    for (let level = 0; level < 8; level += 1) node = { not: node };
    const result = order(node);
    expect(result.valid).toBe(false);
    expect(result.errors.some((issue) => issue.reason === 'too_deep' || issue.limit === 6)).toBe(
      true,
    );
  });

  it('enforces the node limit of 100', () => {
    const children = Array.from({ length: 20 }, () => ({
      field: 'first_order',
      op: 'eq',
      value: true,
    }));
    const node = { and: Array.from({ length: 6 }, () => ({ or: children })) };
    expect(order(node).valid).toBe(false);
  });

  it('enforces the size limit of 32 KB', () => {
    const big = {
      field: 'customer_email_domain',
      op: 'in',
      value: Array.from({ length: 150 }, (_, at) => `${'x'.repeat(250)}${String(at)}.com`),
    };
    expect(order(big).valid).toBe(false);
  });

  it('rejects empty combinators and enum values outside the list', () => {
    expect(order({ and: [] }).valid).toBe(false);
    expect(order({ field: 'day_of_week', op: 'in', value: ['funday'] }).valid).toBe(false);
    expect(order({ field: 'day_of_week', op: 'in', value: ['fri', 'sat'] }).valid).toBe(true);
  });

  it('rejects ids that are not public ids of the right prefix', () => {
    expect(catalogue({ field: 'category', op: 'in_tree', value: ['not-an-id'] }).valid).toBe(false);
  });
});

describe('predicate evaluation (three-valued)', () => {
  it('compares numbers and money', () => {
    expect(
      evaluated({ field: 'subtotal', op: 'gte', value: money('200') }, { subtotal: 250 }),
    ).toBe('true');
    expect(
      evaluated({ field: 'subtotal', op: 'gte', value: money('200') }, { subtotal: 150 }),
    ).toBe('false');
    expect(
      evaluated(
        { field: 'subtotal', op: 'between', value: { by_currency: { PLN: ['100', '200'] } } },
        { subtotal: 150 },
      ),
    ).toBe('true');
    expect(evaluated({ field: 'total_quantity', op: 'eq', value: 3 }, { total_quantity: 3 })).toBe(
      'true',
    );
  });

  it('returns unknown for an absent fact', () => {
    expect(evaluated({ field: 'subtotal', op: 'gte', value: money('200') }, {})).toBe('unknown');
  });

  it('and: false wins over unknown, unknown over true', () => {
    const node = {
      and: [
        { field: 'subtotal', op: 'gte', value: money('200') },
        { field: 'first_order', op: 'eq', value: true },
      ],
    };
    expect(evaluated(node, { first_order: true })).toBe('unknown');
    expect(evaluated(node, { subtotal: 10 })).toBe('false');
    expect(evaluated(node, { subtotal: 250, first_order: true })).toBe('true');
  });

  it('or: true wins over unknown, unknown over false', () => {
    const node = {
      or: [
        { field: 'subtotal', op: 'gte', value: money('200') },
        { field: 'first_order', op: 'eq', value: true },
      ],
    };
    expect(evaluated(node, { first_order: true })).toBe('true');
    expect(evaluated(node, { first_order: false })).toBe('unknown');
    expect(evaluated(node, { subtotal: 10, first_order: false })).toBe('false');
  });

  it('not keeps unknown unknown', () => {
    const leaf = { field: 'first_order', op: 'eq', value: true };
    expect(evaluated({ not: leaf }, {})).toBe('unknown');
    expect(evaluated({ not: leaf }, { first_order: true })).toBe('false');
  });

  it('evaluates list operators', () => {
    expect(
      evaluated(
        { field: 'shipping_country', op: 'in', value: ['PL', 'DE'] },
        { shipping_country: 'PL' },
      ),
    ).toBe('true');
    expect(
      evaluated(
        { field: 'shipping_country', op: 'not_in', value: ['PL'] },
        { shipping_country: 'PL' },
      ),
    ).toBe('false');
    expect(evaluated({ field: 'sku', op: 'starts_with', value: ['SU-'] }, { sku: 'SU-100' })).toBe(
      'true',
    );
  });

  it('evaluates a local_time window that wraps midnight', () => {
    const node = { field: 'local_time', op: 'between', value: ['22:00', '02:00'] };
    expect(evaluated(node, { local_time: '23:30' })).toBe('true');
    expect(evaluated(node, { local_time: '01:15' })).toBe('true');
    expect(evaluated(node, { local_time: '12:00' })).toBe('false');
  });
});
