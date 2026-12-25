import { decodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildBaskets,
  classify,
  COPURCHASE_DEFAULTS,
  countPairs,
  decayWeight,
  orderItems,
  pairScore,
  pairStats,
  repurchaseIntervals,
  type BrowsingSession,
  type StoredOrder,
} from '../src/merchandising/copurchase.js';
import { copurchaseTick } from '../src/merchandising/mining.js';
import { resolveMerchandisingDependencies } from '../src/merchandising/ports.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.6 co-purchase and co-view mining (§8.4–8.5): baskets, decayed counts, statistics,
 * classification and the `algorithm` edges (AC-F11-07, AC-F11-08), manual evidence, tombstones
 * (AC-F11-06 for mining) and idempotent re-runs.
 */

let app: CatalogApp;
let admin: string;
const NOW = new Date();
const DAY = 86_400_000;
const raw = (ref: string) => decodePublicId(ref.slice(0, 3), ref) as string;

type Product = { id: string };
let suit: Product;
let tie: Product;
let suitA: Product;
let suitB: Product;
let belt: Product;

type Stat = {
  consequent_id: string;
  confidence: string;
  lift: string;
  score: string;
  pair_count_raw: number;
  classification: string | null;
  seasonal_factor: string | null;
};
type Relation = {
  id: string;
  relation_type: string;
  origin: string;
  origin_detail: string;
  origin_scores: Record<string, number>;
  status: string;
  score: string;
  confidence: string | null;
  reason_code: string | null;
  reason_params: Json;
  target_product: { id: string };
};
type Job = { id: string; status: string; stats: Record<string, number> };

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const del = (url: string) => app.call(admin, 'DELETE', url);

/** The co-view source F19 will provide: sessions are injected here. */
let sessions: BrowsingSession[] = [];
const deps = resolveMerchandisingDependencies({
  sessions: { since: () => Promise.resolve(sessions) },
});

const relations = async (product: Product) => {
  const out = ok<{ by_type: Record<string, Relation[]> }>(
    await get(`/product/${product.id}/relations?include_suggested=true&include_rejected=true`),
  );
  return Object.values(out.by_type).flat();
};
const stats = async (product: Product, signal = 'co_purchase') =>
  ok<{ items: Stat[] }>(await get(`/product/${product.id}/copurchase-stats?signal=${signal}`))
    .items;

/** Queues a run (as the dashboard would) and runs the job once. */
async function mine(): Promise<Job> {
  const queued = ok<Job>(await post('/copurchase/run', { full: true }));
  expect(queued.status).toBe('queued');
  await copurchaseTick(deps, NOW);
  return ok<Job>(await get(`/merchandising-job/${queued.id}`));
}

/** `count` orders of the two products, placed a day ago, as the worker consumer stores them. */
async function baskets(count: number, a: string, b: string): Promise<void> {
  const line = (product: string) =>
    sql`jsonb_build_object('line_id', gen_random_uuid(), 'product_id', ${product}::text, 'quantity', 1,
      'cancelled', 0, 'returned', 0, 'refunded', 0, 'excluded', false)`;
  await app.inEnvironment(() =>
    db.execute(sql`
      insert into copurchase_order (order_id, placed_at, lines, order_version)
      select gen_random_uuid(), ${new Date(NOW.getTime() - DAY)}, jsonb_build_array(${line(a)}, ${line(b)}), 1
        from generate_series(1, ${count})`),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merch-copurchase' });
  admin = await app.seedKey([
    'merchandising:read',
    'merchandising:write',
    'merchandising:delete',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
  ]);
  const type = async (name: string) =>
    ok<{ id: string }>(
      await post('/product-type', { name: uniqueName(name), has_variants: false }),
      201,
    );
  const category = async (name: string) =>
    ok<{ id: string }>(await post('/category', { name: uniqueName(name) }), 201);
  const suits = await type('Suits');
  const accessories = await type('Accessories');
  const suitCategory = await category('Suits');
  const tieCategory = await category('Ties');
  const beltCategory = await category('Belts');
  const make = async (name: string, productType: { id: string }, primary: { id: string }) =>
    ok<Product>(
      await post('/product', {
        product_type: productType.id,
        name: uniqueName(name),
        primary_category: primary.id,
      }),
      201,
    );
  suit = await make('Suit', suits, suitCategory);
  tie = await make('Tie', accessories, tieCategory);
  suitA = await make('Navy suit', suits, suitCategory);
  suitB = await make('Charcoal suit', suits, suitCategory);
  belt = await make('Belt', accessories, beltCategory);

  // AC-F11-07: N = 10 000 baskets, Suit in 400, Tie in 900, both in 120 (all of the same age, so
  // the decay weights cancel out). Filler products are ids of no product.
  const [x, y, z, w] = [newId(), newId(), newId(), newId()];
  await baskets(120, raw(suit.id), raw(tie.id));
  await baskets(280, raw(suit.id), x);
  await baskets(780, raw(tie.id), y);
  // AC-F11-08: the two suits are bought together once and each with a belt 50 times.
  await baskets(1, raw(suitA.id), raw(suitB.id));
  await baskets(50, raw(suitA.id), raw(belt.id));
  await baskets(50, raw(suitB.id), raw(belt.id));
  await baskets(10_000 - 120 - 280 - 780 - 1 - 100, z, w);
  // …and viewed together in 30 of 100 sessions.
  const [p, q] = [newId(), newId()];
  sessions = [
    ...Array.from({ length: 30 }, () => ({
      viewed: [raw(suitA.id), raw(suitB.id)],
      carted: [],
      purchased_after: [],
    })),
    ...Array.from({ length: 10 }, () => ({
      viewed: [raw(suitA.id)],
      carted: [],
      purchased_after: [],
    })),
    ...Array.from({ length: 10 }, () => ({
      viewed: [raw(suitB.id)],
      carted: [],
      purchased_after: [],
    })),
    ...Array.from({ length: 50 }, () => ({ viewed: [p, q], carted: [], purchased_after: [] })),
  ];
  // A manual complement Tie → Suit: mining adds evidence to it instead of an FBT row (§8.4.3).
  ok(
    await post('/relation', {
      source_product_id: tie.id,
      target_product_id: suit.id,
      relation_type: 'complementary',
      create_inverse: false,
    }),
    201,
  );
}, 240_000);

afterAll(() => app.stop());

describe('basket building and statistics (§8.4.1–8.4.3)', () => {
  const order = (
    id: string,
    at: string,
    lines: Partial<StoredOrder['lines'][number]>[],
    customer: string | null = null,
    corrections: StoredOrder['corrections'] = {},
  ): StoredOrder => ({
    order_id: id,
    customer_key: customer,
    placed_at: new Date(at),
    corrections,
    lines: lines.map((line, index) => ({
      line_id: `l${String(index)}`,
      product_id: null,
      quantity: 1,
      cancelled: 0,
      returned: 0,
      refunded: 0,
      excluded: false,
      ...line,
    })),
  });

  it('keeps distinct products of lines with units left, without gifts and bundle children', () => {
    const items = orderItems(
      order(
        'o1',
        '2026-12-01T10:00:00Z',
        [
          { product_id: 'a', quantity: 2 },
          { product_id: 'a' },
          { product_id: 'b', quantity: 2, cancelled: 1, refunded: 1 },
          { product_id: 'c', returned: 1 },
          { product_id: 'd', excluded: true },
          { product_id: 'e', quantity: 2 },
        ],
        null,
        { ev1: { kind: 'returned', lines: { l5: 2 } } },
      ),
    );
    // b: the refund is of the cancelled unit, one unit stays; c and e are returned in full.
    expect(items.sort()).toEqual(['a', 'b']);
  });

  it("merges one customer's orders within 24 h and drops baskets of one item", () => {
    const built = buildBaskets(
      [
        order('o1', '2026-12-01T10:00:00Z', [{ product_id: 'suit' }], 'k1'),
        order('o2', '2026-12-01T20:00:00Z', [{ product_id: 'tie' }], 'k1'),
        order('o3', '2026-12-03T10:00:00Z', [{ product_id: 'belt' }], 'k1'),
        order('o4', '2026-12-01T10:00:00Z', [{ product_id: 'suit' }], null),
      ],
      COPURCHASE_DEFAULTS,
    );
    expect(built.map((basket) => basket.items)).toEqual([['suit', 'tie']]);
  });

  it('takes the median days between purchases of one customer (§8.8.2)', () => {
    const day = (n: number) => new Date(Date.UTC(2026, 0, n, 10)).toISOString();
    const blades = [{ product_id: 'blades' }];
    const orders = [
      // 30, 40 and 50 days; the second order of the same day is not a repurchase.
      ...[1, 31, 71, 121].map((n) => order(`a${String(n)}`, day(n), blades, 'k1')),
      {
        ...order('a-again', day(31), blades, 'k1'),
        placed_at: new Date(Date.UTC(2026, 0, 31, 15)),
      },
      // 20 and 60 days.
      ...[1, 21, 81].map((n) => order(`b${String(n)}`, day(n), blades, 'k2')),
      // Guests have no key; a razor bought twice has too few intervals.
      order('c', day(1), blades, null),
      order('d1', day(1), [{ product_id: 'razor' }], 'k1'),
      order('d2', day(90), [{ product_id: 'razor' }], 'k1'),
    ];
    expect(repurchaseIntervals(orders)).toEqual([
      { productId: 'blades', medianDays: 40, intervals: 5 },
    ]);
  });

  it('decays with the half-life and computes the AC-F11-07 figures', () => {
    const now = new Date('2026-12-31T00:00:00Z');
    expect(decayWeight(new Date('2026-10-02T00:00:00Z'), now, 90)).toBeCloseTo(0.5, 6);
    expect(decayWeight(new Date('2026-10-02T00:00:00Z'), now, 0)).toBe(1);
    const sets = [
      ...Array.from({ length: 120 }, () => ({ items: ['suit', 'tie'], weight: 1 })),
      ...Array.from({ length: 280 }, () => ({ items: ['suit', 'x'], weight: 1 })),
      ...Array.from({ length: 780 }, () => ({ items: ['tie', 'y'], weight: 1 })),
      ...Array.from({ length: 8820 }, () => ({ items: ['z', 'w'], weight: 1 })),
    ];
    const pair = pairStats(countPairs(sets), 3).find(
      (row) => row.antecedent === 'suit' && row.consequent === 'tie',
    );
    expect(pair?.confidence).toBeCloseTo(0.3, 10);
    expect(pair?.lift).toBeCloseTo(3.3333, 4);
    expect(pairScore(pair?.confidence ?? 0, pair?.lift ?? 0, pair?.raw ?? 0)).toBeCloseTo(0.52, 2);
  });

  it('classifies complements, multi-buys, substitutes and noise (§8.5.2)', () => {
    const base = {
      copurchaseKept: false,
      copurchaseLift: 0,
      copurchaseConfidence: 0,
      coviewConfidence: 0,
      viewThenBuyConfidence: 0,
      sameKind: false,
      minLift: 1.5,
    };
    expect(classify({ ...base, copurchaseKept: true, copurchaseLift: 3 })).toBe('complement');
    expect(classify({ ...base, copurchaseKept: true, copurchaseLift: 3, sameKind: true })).toBe(
      'ambiguous',
    );
    expect(classify({ ...base, coviewConfidence: 0.6, sameKind: true })).toBe('substitute');
    expect(classify({ ...base, viewThenBuyConfidence: 0.1, sameKind: true })).toBe('substitute');
    expect(classify({ ...base, coviewConfidence: 0.6 })).toBe('ambiguous');
    expect(classify({ ...base, coviewConfidence: 0.01, copurchaseConfidence: 0.01 })).toBe('noise');
  });
});

describe('co-purchase mining run (F11.6)', () => {
  let first: Job;

  it('creates the FBT edge of AC-F11-07 from the statistics', async () => {
    first = await mine();
    expect(first.status).toBe('completed');
    expect(first.stats).toMatchObject({ orders: 10_000, baskets: 10_000 });

    const pair = (await stats(suit)).find((row) => row.consequent_id === tie.id);
    expect(pair).toMatchObject({ confidence: '0.300000', pair_count_raw: 120 });
    expect(Number(pair?.lift)).toBeCloseTo(3.3333, 3);
    expect(Number(pair?.score)).toBeCloseTo(0.52, 2);
    expect(pair?.classification).toBe('complement');
    expect(pair?.seasonal_factor).toBe('1.0000');

    const edge = (await relations(suit)).find(
      (row) =>
        row.target_product.id === tie.id && row.relation_type === 'frequently_bought_together',
    );
    expect(edge).toMatchObject({
      origin: 'algorithm',
      origin_detail: 'copurchase',
      status: 'active',
      reason_code: 'frequently_bought_together',
      reason_params: { orders: 120 },
      confidence: '0.3000',
    });
    expect(Number(edge?.score)).toBeCloseTo(0.52, 2);
  });

  it('adds co-purchase evidence to a manual complement instead of an FBT row', async () => {
    const tieEdges = (await relations(tie)).filter((row) => row.target_product.id === suit.id);
    expect(tieEdges.map((row) => row.relation_type)).toEqual(['complementary']);
    expect(tieEdges[0]).toMatchObject({ origin: 'manual', status: 'active' });
    // Tie → Suit: confidence 120/900, lift 3.33 ⇒ 0.533 × 0.523.
    expect(tieEdges[0]?.origin_scores['copurchase']).toBeCloseTo(0.2788, 3);
  });

  it('classifies the two suits as substitutes and suggests only an alternative (AC-F11-08)', async () => {
    const viewed = (await stats(suitA, 'co_view')).find((row) => row.consequent_id === suitB.id);
    expect(viewed?.classification).toBe('substitute');
    for (const [from, to] of [
      [suitA, suitB],
      [suitB, suitA],
    ] as const) {
      const edges = (await relations(from)).filter((row) => row.target_product.id === to.id);
      expect(edges.map((row) => row.relation_type)).toEqual(['alternative']);
      expect(edges[0]).toMatchObject({
        origin: 'algorithm',
        origin_detail: 'coview',
        status: 'suggested',
        reason_code: 'customers_also_viewed',
      });
    }
    const evidence = ok<{ classification: string; coview: Stat | null; copurchase: Stat | null }>(
      await get(`/relation-evidence?source_product_id=${suitA.id}&target_product_id=${suitB.id}`),
    );
    expect(evidence.classification).toBe('substitute');
    expect(evidence.copurchase).toBeNull();
    expect(evidence.coview?.pair_count_raw).toBe(30);
    // The suits are still complements of the belt they are bought with.
    const beltEdge = (await relations(suitA)).find((row) => row.target_product.id === belt.id);
    expect(beltEdge?.relation_type).toBe('frequently_bought_together');
    expect(await app.eventsOf('merchandising.relation.suggested')).toHaveLength(1);
    expect(await app.eventsOf('merchandising.job.completed')).toHaveLength(1);
  });

  it('answers CONFLICT while a run is queued; F11.4 job operations list and cancel mining runs', async () => {
    const queued = ok<Job>(await post('/copurchase/run', {}));
    const second = await post('/copurchase/run', {});
    expect(second.status).toBe(409);
    const filter = encodeURIComponent(JSON.stringify({ job_type: { eq: 'copurchase_mining' } }));
    const listed = ok<{ items: (Job & { rule_id: string | null })[] }>(
      await get(`/merchandising-job?filter=${filter}`),
    );
    expect(listed.items[0]).toMatchObject({ id: queued.id, status: 'queued', rule_id: null });
    expect(listed.items.filter((job) => job.status === 'completed').length).toBeGreaterThan(0);
    const cancelled = ok<Job>(await post(`/merchandising-job/${queued.id}/cancel`));
    expect(cancelled.status).toBe('cancelled');
    // A cancelled run is not mined, and a new one can be queued.
    expect(await copurchaseTick(deps, NOW)).toBe(0);
    ok(await post('/copurchase/run', {}));
    await copurchaseTick(deps, NOW);
  });

  it('changes nothing when it runs again on the same data', async () => {
    const before = await app.inEnvironment(() =>
      db.execute<{ edges: string; stats: string }>(sql`
        select (select count(*) from product_relation)::text as edges,
               (select count(*) from copurchase_stat)::text as stats`),
    );
    const again = await mine();
    expect(again.stats).toMatchObject({
      edges_created: 0,
      edges_updated: 0,
      edges_removed: 0,
      evidence_updated: 0,
      stats_rows: first.stats['stats_rows'],
    });
    const after = await app.inEnvironment(() =>
      db.execute<{ edges: string; stats: string }>(sql`
        select (select count(*) from product_relation)::text as edges,
               (select count(*) from copurchase_stat)::text as stats`),
    );
    expect(after.rows).toEqual(before.rows);
  });

  it('does not bring back an edge removed in the UI (tombstone, AC-F11-06)', async () => {
    const edge = (await relations(suit)).find(
      (row) =>
        row.target_product.id === tie.id && row.relation_type === 'frequently_bought_together',
    );
    expect(ok<{ result: string }>(await del(`/relation/${edge?.id ?? ''}`)).result).toBe(
      'tombstoned',
    );
    const run = await mine();
    expect(run.stats['skipped_rejected']).toBeGreaterThanOrEqual(1);
    const now = (await relations(suit)).filter(
      (row) =>
        row.target_product.id === tie.id && row.relation_type === 'frequently_bought_together',
    );
    expect(now.map((row) => row.status)).toEqual(['rejected']);
  });

  it('removes mined edges the data no longer supports', async () => {
    await app.inEnvironment(() =>
      db.execute(sql`
        update copurchase_order set is_void = true
         where lines @> ${JSON.stringify([{ product_id: raw(belt.id) }])}::jsonb`),
    );
    const run = await mine();
    // Suit ↔ belt both ways for both suits; the suits' only basket now has both, so their
    // alternatives go too (co-purchase confidence 1 ⇒ no longer substitutes).
    expect(run.stats['edges_removed']).toBe(6);
    const toBelt = (await relations(suitA)).filter((row) => row.target_product.id === belt.id);
    expect(toBelt).toEqual([]);
    expect((await relations(belt)).filter((row) => row.origin === 'algorithm')).toEqual([]);
    expect((await app.eventsOf('merchandising.relation.deleted')).length).toBeGreaterThanOrEqual(4);
  });

  it('keeps new edges for review where people rejected most of them (§8.7.1)', async () => {
    // One decision is enough here; the removed Suit → Tie edge is a rejection of its categories.
    await app.inEnvironment(() =>
      db.execute(sql`
        insert into merchandising_settings (environment_id, feedback)
        values (${app.env.id}, '{"min_decisions": 1}')
        on conflict (environment_id) do update set feedback = excluded.feedback`),
    );
    await baskets(400, raw(suitA.id), raw(tie.id));
    await mine();
    const status = async (from: Product, to: Product) =>
      (await relations(from)).find(
        (row) =>
          row.target_product.id === to.id && row.relation_type === 'frequently_bought_together',
      )?.status;
    expect(await status(suitA, tie)).toBe('suggested');
    expect(await status(tie, suitA)).toBe('active');
  });
});
