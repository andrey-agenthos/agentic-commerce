import { describe, expect, it } from 'vitest';
import {
  canonicalPostalPattern,
  coverageSpecificity,
  matchesAnyPostal,
  normalizePostal,
  parsePostalPattern,
  zoneCountryMatches,
} from '../src/index.js';

// F17 §8.2 postal patterns and §8.1 zone-country matching.

describe('postal patterns', () => {
  it('normalizes codes', () => {
    expect(normalizePostal('02-495')).toBe('02495');
    expect(normalizePostal(' sw1a 1aa ')).toBe('SW1A1AA');
  });

  it('matches exact codes, prefixes, ranges and regular expressions', () => {
    expect(matchesAnyPostal(['00-950'], '00950')).toBe(true);
    expect(matchesAnyPostal(['00-950'], '00-951')).toBe(false);
    expect(matchesAnyPostal(['84-1*'], '84-150')).toBe(true);
    expect(matchesAnyPostal(['SW1*'], 'sw1a 1aa')).toBe(true);
    expect(matchesAnyPostal(['80-000..84-999'], '81-300')).toBe(true);
    expect(matchesAnyPostal(['80-000..84-999'], '85-000')).toBe(false);
    expect(matchesAnyPostal(['80-000..84-999'], '8130')).toBe(false);
    expect(matchesAnyPostal(['re:^9[0-6]\\d{3}$'], '95-123')).toBe(true);
    expect(matchesAnyPostal(['re:^9[0-6]\\d{3}$'], '97-123')).toBe(false);
  });

  it('rejects invalid patterns', () => {
    const problem = (text: string) => {
      const parsed = parsePostalPattern(text);
      return parsed.ok ? undefined : parsed.problem;
    };
    expect(problem('')).toBe('empty');
    expect(problem('8*4')).toBe('wildcard_position');
    expect(problem('*')).toBe('empty_prefix');
    expect(problem('80-000..8-9')).toBe('range_length_mismatch');
    expect(problem('84-999..80-000')).toBe('range_order');
    expect(problem('re:(')).toBe('regex_invalid');
    expect(problem('re:(?=a)b')).toBe('regex_unsupported');
    expect(problem('re:(a+)+')).toBe('regex_unsupported');
    expect(problem('x'.repeat(201))).toBe('too_long');
  });

  it('gives identical patterns one canonical form', () => {
    expect(canonicalPostalPattern('80-1*')).toBe(canonicalPostalPattern('801*'));
    expect(canonicalPostalPattern('80-000..84-999')).toBe('80000..84999');
  });
});

describe('zone country matching', () => {
  const whole = { country: 'PL', subdivision_codes: [], postal_include: [], postal_exclude: [] };
  it('computes specificity', () => {
    expect(coverageSpecificity(whole)).toBe(1);
    expect(coverageSpecificity({ ...whole, subdivision_codes: ['PL-14'] })).toBe(2);
    expect(coverageSpecificity({ ...whole, postal_include: ['00*'] })).toBe(3);
  });

  it('applies regions, includes and excludes (BR-F17-06, BR-F17-07)', () => {
    expect(zoneCountryMatches(whole, { country: 'pl' })).toBe(1);
    expect(zoneCountryMatches(whole, { country: 'DE' })).toBe(0);
    const regions = { ...whole, subdivision_codes: ['PL-14'] };
    expect(zoneCountryMatches(regions, { country: 'PL', country_area: 'PL-14' })).toBe(2);
    expect(zoneCountryMatches(regions, { country: 'PL', country_area: '14' })).toBe(2);
    expect(zoneCountryMatches(regions, { country: 'PL', country_area: 'PL-02' })).toBe(0);
    const postal = { ...whole, postal_include: ['80-*'], postal_exclude: ['80-999'] };
    expect(zoneCountryMatches(postal, { country: 'PL', postal_code: '80-100' })).toBe(3);
    expect(zoneCountryMatches(postal, { country: 'PL', postal_code: '80-999' })).toBe(0);
    expect(zoneCountryMatches(postal, { country: 'PL' })).toBe(0);
    expect(zoneCountryMatches({ ...whole, postal_exclude: ['80-999'] }, { country: 'PL' })).toBe(1);
  });
});
