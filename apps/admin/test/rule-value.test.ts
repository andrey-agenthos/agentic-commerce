import { describe, expect, it } from 'vitest';
import { decodeRuleValue, encodeRuleValue } from '../src/features/collections';

describe('collection rule values', () => {
  it('encodes id lists', () => {
    expect(encodeRuleValue('brand', 'in', 'brd_a, brd_b')).toEqual({ ids: ['brd_a', 'brd_b'] });
  });
  it('encodes a price with its currency', () => {
    expect(encodeRuleValue('price', 'gte', '12.50 BAM')).toEqual({
      amount: '12.50',
      currency: 'BAM',
    });
    expect(encodeRuleValue('price', 'between', '10..20 BAM')).toEqual({
      from: '10',
      to: '20',
      currency: 'BAM',
    });
  });
  it('encodes day windows, numbers and flags', () => {
    expect(encodeRuleValue('created_at', 'within_last_days', '30')).toEqual({ days: 30 });
    expect(encodeRuleValue('rating', 'gte', '4.5')).toEqual({ number: 4.5 });
    expect(encodeRuleValue('on_sale', 'eq', 'true')).toEqual({ bool: true });
    expect(encodeRuleValue('metadata', 'eq', 'season=winter')).toEqual({
      key: 'season',
      value: 'winter',
    });
  });
  it('sends no value for is_set', () => {
    expect(encodeRuleValue('rating', 'is_set', 'ignored')).toBeNull();
  });
  it('round-trips through decode', () => {
    const cases = [
      ['brand', 'in', 'brd_a, brd_b'],
      ['price', 'between', '10..20 BAM'],
      ['created_at', 'within_last_days', '30'],
      ['name', 'contains', 'shirt'],
      ['rating', 'between', '3..5'],
    ] as const;
    for (const [field, operator, text] of cases) {
      expect(decodeRuleValue(field, operator, encodeRuleValue(field, operator, text))).toBe(text);
    }
  });
});
