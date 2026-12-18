import { describe, expect, it } from 'vitest';
import type { IndexSchema, SearchEngine, SearchRequest } from '../../src/search/engine/contract.js';

/**
 * F22.2 adapter conformance suite (§8.12): what every engine must do, run against the built-in
 * engine here and against the F24 connectors in F22.12. `run` wraps each call in the caller's
 * environment scope.
 */
export type ConformanceHarness = {
  engine: () => SearchEngine;
  run: <T>(work: () => Promise<T>) => Promise<T>;
};

export const PRODUCT_SCHEMA: IndexSchema = {
  fields: [
    { path: 'name', type: 'text', weight: 10, sort: true, autocomplete: true },
    { path: 'description', type: 'text', weight: 1 },
    { path: 'brand.name', type: 'text', weight: 6, autocomplete: true },
    { path: 'brand.id', type: 'keyword', filter: true, facet: true },
    { path: 'categories.name', type: 'text', weight: 5, autocomplete: true },
    { path: 'categories.path_ids', type: 'keyword', filter: true, facet: true },
    { path: 'variants.sku', type: 'identifier', weight: 10 },
    { path: 'variants.gtin', type: 'identifier' },
    { path: 'variants.name', type: 'text', weight: 7 },
    { path: 'price_min', type: 'number', filter: true, facet: true, sort: true },
    { path: 'in_stock', type: 'boolean', filter: true, facet: true },
    { path: 'rating_avg', type: 'number', filter: true, facet: true, sort: true },
    { path: 'published_at', type: 'date', filter: true, sort: true },
  ],
};

const variant = (id: string, sku: string, size: string, color: string, inStock = true) => ({
  id,
  sku,
  gtin: `387${id.replaceAll(/\D/g, '').padStart(10, '0')}`,
  name: `${size} / ${color}`,
  attributes: { size: { values: [size] }, color: { values: [color] } },
  in_stock: inStock,
});

export const DOCS = [
  {
    id: 'prd_bench',
    doc: {
      name: 'Klupa za bench press',
      description: 'Čvrsta klupa za teretanu',
      brand: { id: 'brd_olymp', name: 'Olymp' },
      categories: [{ name: 'Klupe', path_ids: ['cat_gym', 'cat_benches'] }],
      variants: [variant('var_b1', 'KLP-100', 'M', 'crna')],
      price_min: 25000,
      in_stock: true,
      rating_avg: 4.5,
      published_at: '2026-11-01T00:00:00.000Z',
    },
  },
  {
    id: 'prd_bed',
    doc: {
      name: 'Łóżko za oporavak',
      description: 'Krevet',
      brand: { id: 'brd_relax', name: 'Relax' },
      categories: [{ name: 'Oporavak', path_ids: ['cat_recovery'] }],
      variants: [variant('var_l1', 'LZK-1', 'L', 'bijela')],
      price_min: 90000,
      in_stock: false,
      rating_avg: 3.2,
      published_at: '2026-10-01T00:00:00.000Z',
    },
  },
  {
    id: 'prd_shirt',
    doc: {
      name: 'Majica Olymp',
      description: 'Pamučna majica',
      brand: { id: 'brd_olymp', name: 'Olymp' },
      categories: [{ name: 'Odjeća', path_ids: ['cat_clothes'] }],
      variants: [
        variant('var_s1', 'TSH-BLK-M', 'M', 'crna'),
        variant('var_s2', 'TSH-RED-M', 'M', 'crvena', false),
        variant('var_s3', 'TSH-RED-L', 'L', 'crvena'),
      ],
      price_min: 3500,
      in_stock: true,
      rating_avg: 4.9,
      published_at: '2026-12-01T00:00:00.000Z',
    },
  },
  {
    id: 'prd_dumbbell',
    doc: {
      name: 'Bučica 10 kg',
      description: 'Teg za trening',
      brand: { id: 'brd_iron', name: 'Iron' },
      categories: [{ name: 'Tegovi', path_ids: ['cat_gym', 'cat_weights'] }],
      variants: [variant('var_d1', 'BUC-10', 'Std', 'crna')],
      price_min: 6000,
      in_stock: true,
      rating_avg: 4.0,
      published_at: '2026-09-01T00:00:00.000Z',
    },
  },
];

const request = (extra: Partial<SearchRequest> = {}): SearchRequest => ({
  tokens: [],
  offset: 0,
  limit: 20,
  ...extra,
});
const words = (text: string) => text.split(' ').map((token) => ({ text: token }));
const ids = (result: { hits: { id: string }[] }) => result.hits.map((hit) => hit.id);

export function describeEngineConformance(label: string, harness: ConformanceHarness) {
  const { run } = harness;
  const engine = () => harness.engine();
  const name = `conformance_${label}`;

  describe(`${label}: §8.12 engine conformance`, () => {
    it('declares its capabilities', () => {
      const capabilities = engine().capabilities();
      expect(capabilities.max_result_window).toBeGreaterThanOrEqual(1000);
      expect(capabilities.analyzers).toContain('standard_folding');
      expect(typeof capabilities.nested_variants).toBe('boolean');
    });

    it('creates indexes idempotently and indexes documents in bulk', async () => {
      await run(() => engine().createIndex(name, PRODUCT_SCHEMA, { analyzer: 'standard_folding' }));
      await run(() =>
        engine().createIndex(name, PRODUCT_SCHEMA, {
          analyzer: 'standard_folding',
          typo: { enabled: true, min_word_length_one_typo: 4, min_word_length_two_typos: 8 },
        }),
      );
      const result = await run(() =>
        engine().bulk(
          [name],
          DOCS.map((entry) => ({ op: 'upsert' as const, id: entry.id, doc: entry.doc })),
        ),
      );
      expect(result).toEqual({ succeeded: 4, failed: [] });
      expect(await run(() => engine().count(name))).toBe(4);
      expect(await run(() => engine().getDocument(name, 'prd_shirt'))).toMatchObject({
        name: 'Majica Olymp',
      });
      expect(await run(() => engine().getDocument(name, 'prd_none'))).toBeNull();
      await expect(
        run(() =>
          engine().bulk(
            [name],
            Array.from({ length: 1001 }, (_, index) => ({
              op: 'delete' as const,
              id: String(index),
            })),
          ),
        ),
      ).rejects.toThrow();
    });

    it('matches text with folding, prefixes, typos and weights', async () => {
      const folded = await run(() => engine().query(name, request({ tokens: words('lozko') })));
      expect(ids(folded)).toEqual(['prd_bed']);
      const accented = await run(() => engine().query(name, request({ tokens: words('BUČICA') })));
      expect(ids(accented)).toEqual(['prd_dumbbell']);
      const prefix = await run(() => engine().query(name, request({ tokens: words('klupa ben') })));
      expect(ids(prefix)).toEqual(['prd_bench']);
      const typo = await run(() => engine().query(name, request({ tokens: words('majca') })));
      expect(ids(typo)).toEqual(['prd_shirt']);
      const strict = await run(() =>
        engine().query(
          name,
          request({
            tokens: words('majca'),
            typo: { enabled: false, min_word_length_one_typo: 4, min_word_length_two_typos: 8 },
          }),
        ),
      );
      expect(ids(strict)).toEqual([]);
      // A name match outranks a description match.
      const weighted = await run(() => engine().query(name, request({ tokens: words('klupa') })));
      expect(ids(weighted)[0]).toBe('prd_bench');
      expect(weighted.hits[0]?.highlights['name']).toContain('<em>');
    });

    it('expands synonyms one level, from the request or the index settings (BR-F22-021)', async () => {
      const expanded = await run(() =>
        engine().query(
          name,
          request({ tokens: [{ text: 'teg', expansions: ['bučica', 'uteg'] }] }),
        ),
      );
      expect(ids(expanded)).toEqual(['prd_dumbbell']);
      await run(() =>
        engine().pushSettings(name, {
          analyzer: 'standard_folding',
          synonyms: [{ type: 'one_way', input_terms: ['postelja'], synonyms: ['łóżko'] }],
          typo: { enabled: true, min_word_length_one_typo: 4, min_word_length_two_typos: 8 },
        }),
      );
      const fromSettings = await run(() =>
        engine().query(name, request({ tokens: words('postelja') })),
      );
      expect(ids(fromSettings)).toEqual(['prd_bed']);
    });

    it('filters with the AST, variant conditions on one variant (BR-F22-010)', async () => {
      const brand = await run(() =>
        engine().query(
          name,
          request({ filter: { term: { path: 'brand.id', value: 'brd_olymp' } } }),
        ),
      );
      expect(ids(brand).sort()).toEqual(['prd_bench', 'prd_shirt']);
      const ancestors = await run(() =>
        engine().query(
          name,
          request({ filter: { term: { path: 'categories.path_ids', value: 'cat_gym' } } }),
        ),
      );
      expect(ids(ancestors).sort()).toEqual(['prd_bench', 'prd_dumbbell']);
      const range = await run(() =>
        engine().query(
          name,
          request({
            filter: {
              and: [
                { range: { path: 'price_min', gte: 5000, lt: 90000 } },
                { not: { term: { path: 'in_stock', value: false } } },
              ],
            },
          }),
        ),
      );
      expect(ids(range).sort()).toEqual(['prd_bench', 'prd_dumbbell']);
      const sameVariant = await run(() =>
        engine().query(
          name,
          request({
            filter: {
              and: [
                {
                  nested: {
                    path: 'variants',
                    filter: {
                      and: [
                        { term: { path: 'attributes.size.values', value: 'M' } },
                        { term: { path: 'attributes.color.values', value: 'crvena' } },
                        { term: { path: 'in_stock', value: true } },
                      ],
                    },
                  },
                },
              ],
            },
          }),
        ),
      );
      // M/crvena exists but is out of stock; L/crvena is in stock: no single variant fits.
      expect(ids(sameVariant)).toEqual([]);
      const matching = await run(() =>
        engine().query(
          name,
          request({
            filter: {
              nested: {
                path: 'variants',
                filter: { terms: { path: 'attributes.color.values', values: ['crvena'] } },
              },
            },
          }),
        ),
      );
      expect(matching.hits[0]?.matched_variant_ids).toEqual(['var_s2', 'var_s3']);
      await expect(
        run(() =>
          engine().query(name, request({ filter: { term: { path: 'bad path', value: 1 } } })),
        ),
      ).rejects.toThrow();
    });

    it('counts facets disjunctively, with ranges and booleans (§8.5)', async () => {
      const result = await run(() =>
        engine().query(
          name,
          request({
            facet_filters: { brand: { terms: { path: 'brand.id', values: ['brd_olymp'] } } },
            facets: [
              { key: 'brand', type: 'terms', path: 'brand.id', selected: ['brd_olymp'] },
              { key: 'in_stock', type: 'boolean', path: 'in_stock' },
              { key: 'price', type: 'range', path: 'price_min', buckets: 'auto' },
              {
                key: 'rating',
                type: 'range',
                path: 'rating_avg',
                buckets: [4, 3],
                mode: 'at_least',
              },
            ],
          }),
        ),
      );
      expect(result.total).toBe(2);
      const brand = result.facets.find((facet) => facet.key === 'brand');
      // Its own filter is left out: every brand keeps its count.
      expect(brand).toEqual({
        key: 'brand',
        type: 'terms',
        values: [
          { value: 'brd_olymp', count: 2 },
          { value: 'brd_iron', count: 1 },
          { value: 'brd_relax', count: 1 },
        ],
      });
      expect(result.facets.find((facet) => facet.key === 'in_stock')).toEqual({
        key: 'in_stock',
        type: 'boolean',
        count: 2,
      });
      const price = result.facets.find((facet) => facet.key === 'price');
      expect(price).toMatchObject({ type: 'range', min: 3500, max: 25000 });
      const rating = result.facets.find((facet) => facet.key === 'rating');
      expect(rating).toMatchObject({
        buckets: [
          { from: 3, to: null, count: 2 },
          { from: 4, to: null, count: 2 },
        ],
      });
    });

    it('sorts, pages, boosts and excludes', async () => {
      const cheap = await run(() =>
        engine().query(
          name,
          request({ sort: [{ path: 'price_min', direction: 'asc' }], limit: 2 }),
        ),
      );
      expect(ids(cheap)).toEqual(['prd_shirt', 'prd_dumbbell']);
      expect(cheap.total).toBe(4);
      const next = await run(() =>
        engine().query(
          name,
          request({ sort: [{ path: 'price_min', direction: 'asc' }], offset: 2, limit: 2 }),
        ),
      );
      expect(ids(next)).toEqual(['prd_bench', 'prd_bed']);
      const boosted = await run(() =>
        engine().query(
          name,
          request({
            boosts: [{ filter: { term: { path: 'brand.id', value: 'brd_iron' } }, factor: 5 }],
            exclusions: [{ term: { path: 'brand.id', value: 'brd_relax' } }],
          }),
        ),
      );
      expect(ids(boosted)[0]).toBe('prd_dumbbell');
      expect(ids(boosted)).not.toContain('prd_bed');
      await expect(
        run(() =>
          engine().query(name, request({ sort: [{ path: 'description', direction: 'asc' }] })),
        ),
      ).rejects.toThrow();
    });

    it('finds identifiers raw and stripped (BR-F22-013)', async () => {
      expect(await run(() => engine().lookupIdentifier(name, 'tsh-red-l'))).toEqual([
        { product_id: 'prd_shirt', variant_id: 'var_s3' },
      ]);
      expect(await run(() => engine().lookupIdentifier(name, 'TSHREDL'))).toEqual([
        { product_id: 'prd_shirt', variant_id: 'var_s3' },
      ]);
      const viaQuery = await run(() =>
        engine().query(name, request({ tokens: words('KLP-100'), identifier: 'KLP-100' })),
      );
      expect(ids(viaQuery)[0]).toBe('prd_bench');
    });

    it('updates partially, deletes, and swaps aliases atomically', async () => {
      const partial = await run(() =>
        engine().bulk(
          [name],
          [
            { op: 'partial', id: 'prd_bed', fields: { name: 'Krevet za oporavak' } },
            { op: 'partial', id: 'prd_missing', fields: { name: 'x' } },
            { op: 'delete', id: 'prd_dumbbell' },
          ],
        ),
      );
      expect(partial.succeeded).toBe(2);
      expect(partial.failed.map((failure) => failure.id)).toEqual(['prd_missing']);
      expect(await run(() => engine().count(name))).toBe(3);

      const next = `${name}_v2`;
      await run(() => engine().createIndex(next, PRODUCT_SCHEMA, { analyzer: 'english' }));
      await run(() =>
        engine().bulk(
          [next],
          [{ op: 'upsert', id: 'prd_only', doc: { name: 'Benches and bars' } }],
        ),
      );
      await run(() => engine().swapAlias(`${name}_live`, name));
      expect(await run(() => engine().count(`${name}_live`))).toBe(3);
      await run(() => engine().swapAlias(`${name}_live`, next));
      expect(await run(() => engine().resolveAlias(`${name}_live`))).toBe(next);
      // English stemming: "bench" finds "Benches".
      const stemmed = await run(() =>
        engine().query(`${name}_live`, request({ tokens: words('bench') })),
      );
      expect(ids(stemmed)).toEqual(['prd_only']);
      await run(() => engine().deleteIndex(next));
      expect(await run(() => engine().resolveAlias(`${name}_live`))).toBeNull();
      await expect(run(() => engine().count(next))).rejects.toThrow();
      expect((await run(() => engine().health())).status).toBe('ok');
    });
  });
}
