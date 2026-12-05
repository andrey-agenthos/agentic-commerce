import { describe, expect, it } from 'vitest';
import {
  gtinCheckDigit,
  isbn10To13,
  normalizeGtin,
  normalizeIsbn,
  selectionSignature,
  slugOf,
  toGrams,
} from '../src/products/rules.js';

describe('product rules', () => {
  it('computes GTIN check digits', () => {
    expect(gtinCheckDigit('590123412345')).toBe(7);
    expect(normalizeGtin('5901 2341-23457', 'gtin')).toMatchObject({ gtin: '5901234123457' });
  });
  it('converts ISBN-10 to ISBN-13', () => {
    expect(normalizeIsbn('0-306-40615-2', 'isbn')).toBe('0306406152');
    expect(isbn10To13('0306406152')).toBe('9780306406157');
  });
  it('slugs strip diacritics', () => {
    expect(slugOf('Klasična majica')).toBe('klasicna-majica');
  });
  it('signature is order independent', () => {
    expect(
      selectionSignature([
        { attributeId: 'a', key: 'x' },
        { attributeId: 'b', key: 'y' },
      ]),
    ).toBe(
      selectionSignature([
        { attributeId: 'b', key: 'y' },
        { attributeId: 'a', key: 'x' },
      ]),
    );
  });
  it('converts weights', () => {
    expect(Number(toGrams('1.2', 'kg'))).toBe(1200);
  });
});
