import { describe, expect, it } from 'vitest';
import {
  aggregateCompleteness,
  buildManifest,
  buildNamespaceCatalog,
  catalogPath,
  compareVersions,
  contentHash,
  fallbackChainProblem,
  indexTranslations,
  pseudoAccented,
  pseudoRtl,
  serializePayload,
  servableStatuses,
  type CatalogLocale,
  type CatalogMessage,
  type CatalogTranslation,
} from '../src/catalog/index.js';
import { analyzeIcu } from '../src/tooling.js';

const locale = (over: Partial<CatalogLocale> & { code: string }): CatalogLocale => ({
  status: 'ga',
  is_pseudo: false,
  direction: 'ltr',
  fallback_chain: ['en'],
  plural_categories: ['one', 'other'],
  ordinal_categories: ['other'],
  surfaces: ['dashboard', 'emails', 'api_messages'],
  ...over,
});
const EN = locale({ code: 'en' });
const PL = locale({ code: 'pl', plural_categories: ['one', 'few', 'many', 'other'] });
const locales = new Map([EN, PL].map((l) => [l.code, l]));

const message = (
  key: string,
  source: string,
  over: Partial<CatalogMessage> = {},
): CatalogMessage => ({
  key,
  namespace: key.split('.')[0] ?? '',
  source_text: source,
  source_hash: `h:${source}`,
  placeholders: [],
  allowed_tags: [],
  max_length: null,
  status: 'active',
  introduced_in_version: '0.1.0',
  invalidate_on_change: false,
  ...over,
});
const tr = (
  key: string,
  text: string,
  over: Partial<CatalogTranslation> = {},
): CatalogTranslation => ({
  message_key: key,
  locale: 'pl',
  text,
  status: 'translated',
  source_hash: `h:${key}`,
  ...over,
});

const NS = { key: 'orders', surface: 'dashboard' };
const COUNT = message('orders.list.count', '{count, plural, one {# order} other {# orders}}', {
  placeholders: [{ name: 'count', type: 'integer', example: 3 }],
});

describe('versions', () => {
  it('compares numerically', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.2.3', '1.10.0')).toBe(-1);
  });
});

describe('servable statuses (BR-F26-20)', () => {
  it('serves translated and above in beta and ga, everything in alpha, machine in storefront-only', () => {
    expect(servableStatuses({ status: 'ga', surfaces: ['dashboard'] })).toEqual([
      'translated',
      'reviewed',
      'approved',
    ]);
    expect(servableStatuses({ status: 'alpha', surfaces: ['dashboard'] })).toContain('machine');
    expect(servableStatuses({ status: 'beta', surfaces: ['storefront_messages'] })).toContain(
      'machine',
    );
    expect(servableStatuses({ status: 'planned', surfaces: ['dashboard'] })).toEqual([]);
  });
});

describe('fallback chain rules (F26 §5.1)', () => {
  const known = new Map([
    ['en', ['en']],
    ['pt', ['en']],
    ['pt-BR', ['pt', 'en']],
  ]);
  it('accepts a chain that ends in en', () => {
    expect(fallbackChainProblem('pt-BR', ['pt', 'en'], known)).toBeUndefined();
    expect(fallbackChainProblem('en', ['en'], known)).toBeUndefined();
  });
  it('rejects the wrong end, unknown members, cycles and long chains', () => {
    expect(fallbackChainProblem('pl', ['pt'], known)).toMatch(/last locale/);
    expect(fallbackChainProblem('pl', ['xx', 'en'], known)).toMatch(/not a locale/);
    expect(fallbackChainProblem('pt', ['pt-BR', 'en'], known)).toMatch(/falls back to/);
    expect(fallbackChainProblem('pl', ['pt', 'pt', 'en'], known)).toMatch(/repeated/);
    expect(fallbackChainProblem('pl', ['en', 'en', 'en', 'en', 'en'], known)).toMatch(
      /one to four/,
    );
  });
});

describe('namespace build', () => {
  const messages = [
    message('orders.a.one', 'One'),
    message('orders.a.two', 'Two'),
    message('orders.a.three', 'Three'),
    message('orders.a.old', 'Old', { status: 'deprecated' }),
    message('orders.a.gone', 'Gone', { status: 'removed' }),
    message('orders.a.future', 'Future', { introduced_in_version: '2.0.0' }),
  ];
  const build = (translations: CatalogTranslation[], loc = PL) =>
    buildNamespaceCatalog({
      version: '1.0.0',
      locale: loc,
      locales,
      namespace: NS,
      messages,
      translations: indexTranslations(translations),
    });

  it('ships non-removed keys introduced by the version and falls back to English', () => {
    const result = build([tr('orders.a.one', 'Jeden', { source_hash: 'h:One' })]);
    expect(Object.keys(result.payload.messages)).toEqual([
      'orders.a.old',
      'orders.a.one',
      'orders.a.three',
      'orders.a.two',
    ]);
    expect(result.payload.messages['orders.a.one']).toBe('Jeden');
    expect(result.payload.messages['orders.a.two']).toBe('Two');
    expect(result.message_count).toBe(3);
    expect(result.translated_count).toBe(1);
    expect(result.completeness).toBe(0.3333);
  });

  it('counts an outdated translation as served but not complete (§8.6)', () => {
    const result = build([
      tr('orders.a.one', 'Jeden', { source_hash: 'h:One' }),
      tr('orders.a.two', 'Dwa', { source_hash: 'stale' }),
    ]);
    expect(result.payload.messages['orders.a.two']).toBe('Dwa');
    expect(result.translated_count).toBe(2);
    expect(result.completeness).toBe(0.3333);
  });

  it('does not serve an outdated translation of an invalidate_on_change message', () => {
    const strict = message('orders.a.x', 'X', { invalidate_on_change: true });
    const result = buildNamespaceCatalog({
      version: '1.0.0',
      locale: PL,
      locales,
      namespace: NS,
      messages: [strict],
      translations: indexTranslations([tr('orders.a.x', 'Iks', { source_hash: 'stale' })]),
    });
    expect(result.payload.messages['orders.a.x']).toBe('X');
  });

  it('does not serve drafts and machine texts in a ga locale, but does in alpha', () => {
    const draft = tr('orders.a.one', 'Jeden', { status: 'draft', source_hash: 'h:One' });
    expect(build([draft]).payload.messages['orders.a.one']).toBe('One');
    const alpha = locale({ ...PL, status: 'alpha' });
    expect(build([draft], alpha).payload.messages['orders.a.one']).toBe('Jeden');
  });

  it('counts reviewed and approved translations as reviewed completeness', () => {
    const result = build([
      tr('orders.a.one', 'Jeden', { status: 'reviewed', source_hash: 'h:One' }),
      tr('orders.a.two', 'Dwa', { source_hash: 'h:Two' }),
    ]);
    expect(result.completeness).toBe(0.6667);
    expect(result.reviewed_completeness).toBe(0.3333);
  });

  it('rejects an invalid translation and serves the fallback instead (AC-F26-05)', () => {
    const result = buildNamespaceCatalog({
      version: '1.0.0',
      locale: PL,
      locales,
      namespace: NS,
      messages: [COUNT],
      translations: indexTranslations([
        tr('orders.list.count', '{count, plural, one {# zamówienie} other {# zamówień}}', {
          source_hash: COUNT.source_hash,
        }),
      ]),
    });
    expect(result.invalid.map((i) => i.errors[0]?.code)).toEqual(['PLURAL_CATEGORY_MISSING']);
    expect(result.payload.messages['orders.list.count']).toBe(COUNT.source_text);
    expect(result.completeness).toBe(0);
  });

  it('builds the source locale from the source texts', () => {
    const result = build([], EN);
    expect(result.payload.messages['orders.a.one']).toBe('One');
    expect(result.completeness).toBe(1);
    expect(result.translated_count).toBe(3);
  });

  it('is deterministic: the same input gives the same bytes and hash', () => {
    const a = serializePayload(build([]).payload);
    const b = serializePayload(build([]).payload);
    expect(contentHash(a)).toBe(contentHash(b));
    expect(catalogPath('1.0.0', 'pl', 'orders', contentHash(a))).toMatch(
      /^i18n\/1\.0\.0\/pl\/orders\.[0-9a-f]{16}\.json$/,
    );
  });

  it('builds a pseudo-locale from the source and reports it complete', () => {
    const xa = locale({ code: 'en-XA', is_pseudo: true, status: 'alpha' });
    const result = buildNamespaceCatalog({
      version: '1.0.0',
      locale: xa,
      locales: new Map([...locales, [xa.code, xa]]),
      namespace: NS,
      messages: [COUNT],
      translations: indexTranslations([]),
    });
    const text = result.payload.messages['orders.list.count'] ?? '';
    expect(text.startsWith('［')).toBe(true);
    expect(text.endsWith('］')).toBe(true);
    expect(result.completeness).toBe(1);
    expect(analyzeIcu(text).plurals).toHaveLength(1);
  });
});

describe('pseudo-localization (§8.7)', () => {
  it('accents letters, pads and wraps, keeping placeholders and structure', () => {
    const source =
      'Delete {name}? <b>This</b> removes {count, plural, one {# item} other {# items}}.';
    const out = pseudoAccented(source);
    expect(out).toMatch(/^［.*~~+］$/);
    expect(out).toContain('Ðéļéţé');
    const before = analyzeIcu(source);
    const after = analyzeIcu(out);
    expect(after.args.map((a) => a.name).sort()).toEqual(before.args.map((a) => a.name).sort());
    expect(after.tags).toEqual(before.tags);
    expect(after.plurals[0]?.categories).toEqual(before.plurals[0]?.categories);
  });

  it('pads at least two characters and about 35 % of the text', () => {
    expect(pseudoAccented('Ok')).toBe('［Óķ~~］');
    const long = 'a'.repeat(100);
    expect(pseudoAccented(long).match(/~/g)?.length).toBe(35);
  });

  it('keeps quoted braces valid', () => {
    expect(() => analyzeIcu(pseudoAccented("Use '{'braces'}' like this"))).not.toThrow();
  });

  it('wraps ar-XB in RLO and PDF', () => {
    expect(pseudoRtl('Save')).toBe('‮Save‬');
  });
});

describe('manifest and completeness', () => {
  it('lists the namespaces sorted, with the highest revision', () => {
    const manifest = buildManifest('1.0.0', PL, [
      {
        namespace: 'orders',
        url: 'u2',
        hash: 'b',
        revision: 2,
        message_count: 3,
        translated_count: 1,
      },
      {
        namespace: 'auth',
        url: 'u1',
        hash: 'a',
        revision: 1,
        message_count: 2,
        translated_count: 2,
      },
    ]);
    expect(Object.keys(manifest.namespaces)).toEqual(['auth', 'orders']);
    expect(manifest.revision).toBe(2);
    expect(manifest.fallback_chain).toEqual(['en']);
  });

  it('weights _dashboard by key count over dashboard namespaces only', () => {
    const result = aggregateCompleteness([
      { namespace: 'orders', surface: 'dashboard', message_count: 30, completeness: 1 },
      { namespace: 'auth', surface: 'dashboard', message_count: 10, completeness: 0.5 },
      { namespace: 'errors', surface: 'shared', message_count: 60, completeness: 0 },
    ]);
    expect(result._dashboard).toBe(0.875);
    expect(result._overall).toBe(0.35);
    expect(result.orders).toBe(1);
  });
});
