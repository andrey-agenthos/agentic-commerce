import { describe, expect, it } from 'vitest';
import {
  canonicalLocaleTag,
  fallbackChain,
  resolveTranslated,
  type LocaleRef,
} from '../src/locales.js';

const locale = (tag: string, extra: Partial<LocaleRef> = {}): LocaleRef => ({
  locale: tag,
  fallback_locale: null,
  is_active: true,
  is_default: false,
  sort_order: 0,
  ...extra,
});
const LOCALES = [
  locale('en', { is_default: true }),
  locale('de-DE', { sort_order: 1 }),
  locale('de-AT', { sort_order: 2, fallback_locale: 'de-DE' }),
  locale('fr-FR', { sort_order: 3, is_active: false }),
];

describe('fallbackChain (F05 §8.5)', () => {
  it('follows the explicit fallback before the default', () => {
    expect(fallbackChain('de-AT', LOCALES)).toEqual(['de-AT', 'de-DE', 'en']);
  });

  it('finds a sibling of the same language and the channel default', () => {
    expect(fallbackChain('de-CH', LOCALES)).toEqual(['de-DE', 'de-AT', 'en']);
    expect(fallbackChain('pl', LOCALES, 'de-DE')).toEqual(['de-DE', 'en']);
  });

  it('skips inactive locales and survives a fallback cycle', () => {
    expect(fallbackChain('fr-FR', LOCALES)).toEqual(['en']);
    const loop = [
      locale('en', { is_default: true }),
      locale('a', { fallback_locale: 'b' }),
      locale('b', { fallback_locale: 'a' }),
    ];
    expect(fallbackChain('a', loop)).toEqual(['a', 'b', 'en']);
  });

  it('canonicalizes the request', () => {
    expect(canonicalLocaleTag('zh-hant-tw')).toBe('zh-Hant-TW');
    expect(canonicalLocaleTag('not a tag')).toBeNull();
    expect(fallbackChain('de-at', LOCALES)[0]).toBe('de-AT');
  });
});

describe('resolveTranslated', () => {
  const chain = fallbackChain('de-AT', LOCALES);
  const translations = new Map([
    ['de-DE', { value: 'Schuh', published: true }],
    ['de-AT', { value: null, published: true }],
  ]);

  it('returns the German name with the locale that supplied it (AC-F05-14)', () => {
    expect(
      resolveTranslated({
        chain,
        requested: 'de-AT',
        defaultLocale: 'en',
        source: 'Shoe',
        translations,
      }),
    ).toEqual({ value: 'Schuh', locale: 'de-DE', is_fallback: true });
  });

  it('ignores drafts unless asked and falls back to the source', () => {
    const drafts = new Map([['de-DE', { value: 'Schuh', published: false }]]);
    const base = {
      chain,
      requested: 'de-AT',
      defaultLocale: 'en',
      source: 'Shoe',
      translations: drafts,
    };
    expect(resolveTranslated(base)).toEqual({ value: 'Shoe', locale: 'en', is_fallback: true });
    expect(resolveTranslated({ ...base, includeDrafts: true }).value).toBe('Schuh');
  });
});
