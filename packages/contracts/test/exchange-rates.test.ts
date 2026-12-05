import { describe, expect, it } from 'vitest';
import {
  ExchangeRateNotFoundError,
  formatRate,
  invertRate,
  isAnomaly,
  lookupRate,
  parseRate,
  type FindRate,
} from '../src/exchange-rates.js';

const NOW = new Date('2026-12-05T10:00:00Z');
const STORED: Record<string, { rate: string; effective_from: Date }> = {
  'EUR>PLN': { rate: '4.3000000000', effective_from: new Date('2026-12-01T00:00:00Z') },
  'EUR>USD': { rate: '1.1000000000', effective_from: new Date('2026-12-02T00:00:00Z') },
};
const find: FindRate = (base, quote, at) => {
  const hit = STORED[`${base}>${quote}`];
  return Promise.resolve(hit && hit.effective_from <= at ? hit : null);
};
const settings = { base_currency: 'EUR', derive_inverse: true, derive_cross_via_base: true };

describe('decimal rates', () => {
  it('parses, formats and inverts without floating point', () => {
    expect(formatRate(parseRate('4.3'))).toBe('4.3000000000');
    expect(invertRate('4.3000000000')).toBe('0.2325581395');
    expect(parseRate('1000000000')).toBe(10000000000000000000n);
    expect(() => parseRate('abc')).toThrow(TypeError);
  });

  it('flags a move of more than ten percent', () => {
    expect(isAnomaly(null, '4.3')).toBe(false);
    expect(isAnomaly('4.0000000000', '4.3999999999')).toBe(false);
    expect(isAnomaly('4.0000000000', '4.4000000001')).toBe(true);
    expect(isAnomaly('4.0000000000', '3.5')).toBe(true);
  });
});

describe('lookupRate (AC-F05-21, BR-F05-52)', () => {
  it('is 1 for the same currency and the stored row otherwise', async () => {
    expect((await lookupRate(find, settings, 'PLN', 'PLN', NOW)).rate).toBe('1.0000000000');
    expect(await lookupRate(find, settings, 'EUR', 'PLN', NOW)).toMatchObject({
      rate: '4.3000000000',
      derived: false,
    });
  });

  it('derives the inverse when allowed', async () => {
    expect(await lookupRate(find, settings, 'PLN', 'EUR', NOW)).toMatchObject({
      rate: '0.2325581395',
      derived: true,
    });
    await expect(
      lookupRate(
        find,
        { ...settings, derive_inverse: false, derive_cross_via_base: false },
        'PLN',
        'EUR',
        NOW,
      ),
    ).rejects.toBeInstanceOf(ExchangeRateNotFoundError);
  });

  it('crosses through the base currency', async () => {
    const cross = await lookupRate(find, settings, 'PLN', 'USD', NOW);
    expect(cross).toMatchObject({ derived: true, rate: '0.2558139535' });
  });

  it('ignores rows that start after the asked instant', async () => {
    await expect(
      lookupRate(find, settings, 'EUR', 'PLN', new Date('2026-11-30T00:00:00Z')),
    ).rejects.toMatchObject({ base: 'EUR', quote: 'PLN' });
  });
});
