import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  analyzerFor,
  fold,
  identifierForm,
  textSearchConfig,
} from '../src/search/engine/analyzers.js';
import { filterPath, variantPath } from '../src/search/engine/filter-path.js';
import {
  niceBuckets,
  PostgresSearchEngine,
  valuesAt,
} from '../src/search/engine/postgres-engine.js';
import { describeEngineConformance } from './search-engine/conformance.js';
import { startCatalogApp, type CatalogApp } from './support/catalog-app.js';

/** F22.2 built-in engine (§8.2, §8.12): the conformance suite plus its analysis helpers. */

let app: CatalogApp;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'f22-search-engine' });
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('F22.2 analysis', () => {
  it('maps locales to analyzers, overrides first (§8.2)', () => {
    expect(analyzerFor('en-GB')).toBe('english');
    expect(analyzerFor('pl')).toBe('polish_morfologik');
    expect(analyzerFor('bs')).toBe('standard_folding');
    expect(analyzerFor('bs', { bs: 'german' })).toBe('german');
    expect(textSearchConfig('english')).toBe('english');
    // No Postgres stemmer: folding only.
    expect(textSearchConfig('polish_morfologik')).toBe('simple');
  });

  it('folds symmetrically and strips identifiers', () => {
    expect(fold('Łóżko Đak ČOKO')).toBe('lozko dak coko');
    expect(identifierForm('TSH-BLK_M .2')).toBe('tshblkm2');
  });

  it('picks values along array paths and makes nice buckets', () => {
    const doc = { categories: [{ path_ids: ['a', 'b'] }, { path_ids: ['c'] }], name: 'x' };
    expect(valuesAt(doc, 'categories.path_ids')).toEqual(['a', 'b', 'c']);
    expect(valuesAt(doc, 'missing.path')).toEqual([]);
    expect(niceBuckets(3500, 25000)).toEqual([0, 5000, 10000, 15000, 20000, 25000]);
  });

  it('compiles filters to path predicates with bound values', () => {
    const compiled = filterPath({
      and: [
        { term: { path: 'brand.id', value: 'brd_x' } },
        { not: { range: { path: 'price_min', gte: 10 } } },
      ],
    });
    expect(compiled.path).toBe(
      '$ ? ((exists($."brand"."id" ? (@ == $v0)) && !(exists($."price_min" ? (@ >= $v1)))))',
    );
    expect(compiled.vars).toEqual({ v0: 'brd_x', v1: 10 });
    expect(() => filterPath({ exists: { path: 'a") || true || ("' } })).toThrow();
    expect(variantPath({ term: { path: 'x', value: 1 } })).toBeNull();
  });
});

describeEngineConformance('built_in', {
  engine: () => new PostgresSearchEngine(),
  run: (work) => app.inEnvironment(work),
});
