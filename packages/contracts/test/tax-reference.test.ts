import { describe, expect, it } from 'vitest';
import { EU_REFERENCE_COUNTRIES, referenceRate, referenceTable } from '../src/tax-reference.js';

describe('tax reference rates (F12 BR-F12-06)', () => {
  it('covers the 27 member states and Bosnia and Herzegovina at 17 %', () => {
    expect(EU_REFERENCE_COUNTRIES).toHaveLength(27);
    expect(referenceRate('BA', 'standard')?.rate).toBe('17.0000');
    expect(referenceRate('DE', 'reduced')).toMatchObject({
      rate: '7.0000',
      used_category: 'reduced',
    });
  });

  it('falls back to the next higher category', () => {
    expect(referenceRate('DE', 'super_reduced')).toMatchObject({
      rate: '7.0000',
      used_category: 'reduced',
    });
    expect(referenceRate('DK', 'reduced')).toMatchObject({ used_category: 'standard' });
    expect(referenceRate('XX', 'standard')).toBeNull();
    expect(referenceRate('FR', 'zero')?.rate).toBe('0.0000');
  });

  it('lists a country table', () => {
    expect(referenceTable('FR')[0]?.rates).toMatchObject({
      standard: '20.0000',
      super_reduced: '2.1000',
    });
  });
});
