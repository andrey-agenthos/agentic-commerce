import { describe, expect, it } from 'vitest';
import { m } from '../src/lib/messages';
import {
  countryNames,
  errorText,
  firstLanguage,
  formattingLocale,
  money,
  problemText,
  translator,
} from '../src/lib/translate';

// §8.9: the page renders the F26 catalog it was given and falls back to the English sources.

describe('hosted checkout texts', () => {
  const bs = translator({
    locale: 'bs',
    messages: {
      'hosted_checkout.page.title': 'Plaćanje',
      'errors.EMAIL_REQUIRED': 'Potrebna je e-mail adresa.',
      'errors.QUANTITY_LIMIT_EXCEEDED': 'Najviše {max_quantity} komada.',
    },
  });

  it('uses the catalog text and the English source for a missing key', () => {
    expect(bs.t(m.title)).toBe('Plaćanje');
    expect(bs.t(m.test_banner)).toBe(m.test_banner.source);
    expect(translator(null).t(m.title)).toBe('Checkout');
  });

  it('renders error codes and problems from the catalog, else the server message', () => {
    expect(errorText(bs, 'EMAIL_REQUIRED', 'An email address is required.')).toBe(
      'Potrebna je e-mail adresa.',
    );
    expect(errorText(bs, 'QUANTITY_LIMIT_EXCEEDED', 'Too many.', { max_quantity: 3 })).toBe(
      'Najviše 3 komada.',
    );
    // A missing param keeps the server's message rather than failing the page.
    expect(errorText(bs, 'QUANTITY_LIMIT_EXCEEDED', 'Too many.')).toBe('Too many.');
    expect(errorText(bs, 'UNKNOWN_CODE', 'Server text.')).toBe('Server text.');
  });

  it('takes the first preferred language of the visitor', () => {
    expect(firstLanguage('bs-BA,bs;q=0.9,en;q=0.5')).toBe('bs-BA');
    expect(firstLanguage(null)).toBe('en');
    expect(firstLanguage('*')).toBe('en');
  });
});

describe('formatting in the shopper languages of Bosnia and Herzegovina (§8.9)', () => {
  // Chromium has no Bosnian ICU data and formats `bs` as English; the page formats with a
  // neighbour that has the same rules, so the server and every browser show the same text.
  it('formats Bosnian with the Croatian rules of Bosnia and Herzegovina, Serbian in Latin', () => {
    expect(formattingLocale('bs')).toBe('hr-BA');
    expect(formattingLocale('bs-BA')).toBe('hr-BA');
    expect(formattingLocale('hr')).toBe('hr');
    expect(formattingLocale('sr')).toBe('sr-Latn');
    expect(formattingLocale('sr-BA')).toBe('sr-Latn-BA');
    expect(formattingLocale('sr-Cyrl')).toBe('sr-Cyrl');
    expect(formattingLocale(null)).toBe('en');
    expect(formattingLocale('not a locale')).toBe('en');
  });

  it.each(['bs', 'sr', 'hr-BA'])('shows money, numbers and countries in %s', (locale) => {
    expect(money('1234.5', 'BAM', locale).replace(/\s/gu, ' ')).toBe('1.234,50 KM');
    const t = translator({
      locale,
      messages: { 'hosted_checkout.summary.loyalty_balance': 'Imate {points, number} bodova' },
    });
    expect(t.t(m.loyalty_balance, { points: 1500 })).toBe('Imate 1.500 bodova');
    expect(countryNames(locale)?.of('BA')).toBe('Bosna i Hercegovina');
  });

  it('shows checkout problems in the page language', () => {
    const t = translator({
      locale: 'bs',
      messages: { 'hosted_checkout.problem.DELIVERY_METHOD_REQUIRED': 'Izaberite način dostave.' },
    });
    const problem = { code: 'DELIVERY_METHOD_REQUIRED', message: 'Choose a delivery method.' };
    expect(problemText(t, problem)).toBe('Izaberite način dostave.');
    expect(problemText(translator(null), problem)).toBe('Choose a delivery method.');
  });
});
