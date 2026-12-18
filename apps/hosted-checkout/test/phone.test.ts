import { describe, expect, it } from 'vitest';
import { internationalPhone, isLocalPhone } from '../src/lib/phone';

describe('local phone numbers (F30 §9, F14 §8.1)', () => {
  it('puts the calling code in front of a local number and drops the trunk 0', () => {
    expect(internationalPhone('061 123 456', '+387')).toBe('+38761123456');
    expect(internationalPhone('061/123-456', '387')).toBe('+38761123456');
  });

  it('leaves international numbers and unknown prefixes as typed', () => {
    expect(internationalPhone('+387 61 123 456', '+387')).toBe('+387 61 123 456');
    expect(internationalPhone('0038761123456', '+387')).toBe('0038761123456');
    expect(internationalPhone('061 123 456', null)).toBe('061 123 456');
    expect(isLocalPhone('abc')).toBe(false);
  });
});
