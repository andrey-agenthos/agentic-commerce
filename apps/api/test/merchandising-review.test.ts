import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bucketOf, mostlyRejected } from '../src/merchandising/review-feedback.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.12 the suggestions inbox operations: conflicts (§8.7.3), category filters, approving by
 * filter, substitutes that become alternatives, evidence rules and the review statistics (§8.7.1).
 */

let app: CatalogApp;
let admin: string;
let reader: string;
type Product = { id: string };
let bench: Product;
let rack: Product;
let mat: Product;
let rope: Product;
let gym: string;
let racks: string;
let small: string;

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
const get = (url: string, key = admin) => app.call(key, 'GET', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const raw = (id: string) => decodePublicId('prd', id) as string;

type Relation = {
  id: string;
  status: string;
  relation_type: string;
  conflicts: string[];
  source_product: { id: string };
  target_product: { id: string };
};
type Page = { items: Relation[]; total_count: number };
type Review = { results: { id: string; error: { code: string } | null }[]; remaining: number };

const list = async (filter: Json) =>
  ok<Page>(
    await get(`/relation?include_total=true&filter=${encodeURIComponent(JSON.stringify(filter))}`),
  );

async function edge(
  source: Product,
  target: Product,
  values: Partial<typeof schema.productRelation.$inferInsert> = {},
): Promise<string> {
  const id = newId();
  await app.inEnvironment(() =>
    db.insert(schema.productRelation).values({
      id,
      source_product_id: raw(source.id),
      target_product_id: raw(target.id),
      relation_type: 'frequently_bought_together',
      origin: 'algorithm',
      origin_detail: 'copurchase',
      status: 'suggested',
      score: '0.5',
      ...values,
    }),
  );
  return encodePublicId('rel', id);
}
const clear = () =>
  app.inEnvironment(async () => {
    await db.execute(sql`delete from product_relation`);
    await db.execute(sql`delete from copurchase_stat`);
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merch-review' });
  admin = await app.seedKey([
    'merchandising:read',
    'merchandising:write',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
  ]);
  reader = await app.seedKey(['merchandising:read']);
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Gym'), has_variants: false }),
    201,
  ).id;
  const category = async (name: string, parent?: string) =>
    ok<{ id: string }>(
      await post('/category', {
        name: uniqueName(name),
        ...(parent === undefined ? {} : { parent_id: parent }),
      }),
      201,
    ).id;
  gym = await category('Gym');
  racks = await category('Racks', gym);
  small = await category('Small');
  const make = async (name: string, primary: string) =>
    ok<Product>(
      await post('/product', {
        product_type: type,
        name: uniqueName(name),
        primary_category: primary,
        variants: [{ sku: `RV-${newId().slice(-12)}` }],
      }),
      201,
    );
  bench = await make('Bench', gym);
  rack = await make('Rack', racks);
  mat = await make('Mat', small);
  rope = await make('Rope', small);
}, 300_000);

afterAll(() => app.stop());

describe('conflicts (§8.7.3)', () => {
  it('names every conflict of an edge and filters by it', async () => {
    await clear();
    const active = { status: 'active' as const };
    const both = await edge(bench, rack, { ...active, relation_type: 'complementary' });
    const alternative = await edge(rack, bench, { ...active, relation_type: 'alternative' });
    const oneSided = await edge(mat, rope, { ...active, relation_type: 'alternative' });
    await edge(rope, mat, { status: 'rejected', relation_type: 'alternative' });
    const substitute = await edge(bench, mat);
    await edge(bench, rope);
    await app.inEnvironment(() =>
      db.insert(schema.copurchaseStat).values({
        environment_id: app.env.id,
        signal: 'co_purchase',
        level: 'product',
        antecedent_id: raw(bench.id),
        consequent_id: raw(mat.id),
        window_days: 365,
        pair_count: '3',
        pair_count_raw: 3,
        antecedent_count: '10',
        consequent_count: '10',
        total_count: '100',
        support: '0.03',
        confidence: '0.3',
        lift: '3',
        score: '0.4',
        classification: 'substitute',
        computed_at: new Date(),
      }),
    );
    const { items, total_count } = await list({ conflict: { eq: true } });
    expect(total_count).toBe(4);
    expect(Object.fromEntries(items.map((row) => [row.id, row.conflicts]))).toEqual({
      [both]: ['complement_and_alternative'],
      [alternative]: ['complement_and_alternative'],
      [oneSided]: ['inverse_rejected'],
      [substitute]: ['substitute'],
    });
    expect((await list({ conflict: { eq: false } })).total_count).toBe(2);
  });
});

describe('category filters', () => {
  it('takes the products of the category and its subcategories', async () => {
    await clear();
    const fromBench = await edge(bench, mat);
    const fromRack = await edge(rack, mat);
    await edge(mat, rack);
    const ids = async (filter: Json) => (await list(filter)).items.map((row) => row.id).sort();
    expect(await ids({ source_category_id: { eq: gym } })).toEqual([fromBench, fromRack].sort());
    expect(
      await ids({
        and: [{ source_category_id: { eq: racks } }, { target_category_id: { eq: small } }],
      }),
    ).toEqual([fromRack]);
    const refused = await get(
      `/relation?filter=${encodeURIComponent('{"source_category_id":{"eq":"nope"}}')}`,
    );
    expect(refused.status).toBe(422);
  });
});

describe('approving by filter (§12.3)', () => {
  it('approves only the suggested edges the filter matches', async () => {
    await clear();
    const high = await edge(bench, rack, { score: '0.9' });
    const low = await edge(bench, mat, { score: '0.2' });
    const rejected = await edge(bench, rope, { score: '0.95', status: 'rejected' });
    const answer = ok<Review>(await post('/relation/approve', { filter: { score: { gte: 0.5 } } }));
    expect(answer.results.map((row) => [row.id, row.error])).toEqual([[high, null]]);
    expect(answer.remaining).toBe(0);
    const status = Object.fromEntries(
      (await list({ status: { in: ['active', 'suggested', 'rejected'] } })).items.map((row) => [
        row.id,
        row.status,
      ]),
    );
    expect(status).toEqual({ [high]: 'active', [low]: 'suggested', [rejected]: 'rejected' });
  });

  it('takes either ids or a filter', async () => {
    expect((await post('/relation/approve', {})).status).toBe(422);
    expect((await post('/relation/approve', { ids: ['rel_x'], filter: {} })).status).toBe(422);
    expect((await post('/relation/approve', { filter: {} }, reader)).status).toBe(403);
  });
});

describe('substitutes (§8.7.1)', () => {
  it('turns the pair of a rejected complement into alternatives, or approves the suggested one', async () => {
    await clear();
    const complement = await edge(bench, rack);
    const other = await edge(bench, mat);
    const suggested = await edge(bench, mat, {
      relation_type: 'alternative',
      origin_detail: 'coview',
    });
    ok(
      await post('/relation/reject', {
        ids: [complement, other],
        rejection_reason_code: 'substitute_not_complement',
        create_alternative: true,
      }),
    );
    const { items } = await list({ relation_type: { eq: 'alternative' } });
    const pairs = items.map((row) => [row.source_product.id, row.target_product.id, row.status]);
    expect(pairs).toHaveLength(3);
    expect(pairs).toEqual(
      expect.arrayContaining([
        [bench.id, rack.id, 'active'],
        [rack.id, bench.id, 'active'],
        [bench.id, mat.id, 'active'],
      ]),
    );
    expect(items.some((row) => row.id === suggested)).toBe(true);
  });
});

describe('review statistics (§8.7.1)', () => {
  it('counts decisions per source and the category pairs held for review', async () => {
    await clear();
    const reviewed = { reviewed_at: new Date(), reviewed_by_type: 'user' as const };
    await edge(bench, rack, { status: 'active' });
    await edge(bench, mat, { status: 'rejected', ...reviewed });
    await edge(rack, mat, { status: 'active', ...reviewed });
    await edge(rack, rope);
    const stats = ok<{ sources: Json[]; held_buckets: number }>(
      await get('/relation-review-stats', reader),
    );
    expect(stats).toEqual({
      sources: [{ origin_detail: 'copurchase', suggested: 1, approved: 1, rejected: 1 }],
      held_buckets: 0,
    });
  });

  it('holds a bucket once most of enough decisions are rejections, the latest ones', () => {
    const bucket = bucketOf('copurchase', 'cross_sell', 'a', null);
    const decisions = (approved: number, rejected: number) => [
      ...Array.from({ length: rejected }, () => ({ bucket, approved: false })),
      ...Array.from({ length: approved }, () => ({ bucket, approved: true })),
    ];
    expect(mostlyRejected(decisions(10, 20), 30)).toEqual(new Set([bucket]));
    expect(mostlyRejected(decisions(10, 19), 30).size).toBe(0);
    expect(mostlyRejected(decisions(15, 15), 30).size).toBe(0);
    // Only the last 200 count.
    expect(mostlyRejected(decisions(500, 110), 30).size).toBe(1);
  });
});
