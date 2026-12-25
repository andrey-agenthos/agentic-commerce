import { decodePublicId } from '@commerce/contracts';
import { db, inArray, newId, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/** F11.18 the §12.9 health checklist: relation coverage, products without relations, opportunities. */

let app: CatalogApp;
let admin: string;
type Ref = { id: string };
type Health = {
  products: number;
  with_complements: number;
  without_relations: number;
  unrelated: { product: Ref; units_30d: number }[];
  opportunities: {
    source_category: { id: string; name: string };
    target_category: { id: string; name: string };
    lift: string;
    orders: number;
    products: number;
    covered: number;
  }[];
  orders: number | null;
};
let suits: Ref & { name: string };
let shirts: Ref & { name: string };
let suit: Ref[];
let shirt: Ref[];

const raw = (ref: string) => decodePublicId(ref.slice(0, 3), ref) as string;
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const post = (url: string, body: Json) => app.call(admin, 'POST', url, body);
const health = async () => ok<Health>(await app.call(admin, 'GET', '/merchandising-health'));
const edge = (
  source: Ref | undefined,
  target: Ref | undefined,
  values: Partial<typeof schema.productRelation.$inferInsert> = {},
) =>
  app.inEnvironment(() =>
    db.insert(schema.productRelation).values({
      source_product_id: raw(source?.id ?? ''),
      target_product_id: raw(target?.id ?? ''),
      relation_type: 'complementary',
      origin: 'manual',
      origin_detail: 'manual',
      status: 'active',
      score: '0.8',
      ...values,
    }),
  );
/** A category pair as the mining run stores it. */
const pair = (source: Ref, target: Ref, lift: string, score: string) =>
  app.inEnvironment(() =>
    db.insert(schema.copurchaseStat).values({
      signal: 'co_purchase',
      level: 'category',
      antecedent_id: raw(source.id),
      consequent_id: raw(target.id),
      window_days: 365,
      pair_count: '80',
      pair_count_raw: 80,
      antecedent_count: '100',
      consequent_count: '200',
      total_count: '1000',
      support: '0.08',
      confidence: '0.8',
      lift,
      score,
      computed_at: new Date(),
    }),
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merch-health' });
  admin = await app.seedKey([
    'merchandising:read',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
  ]);
  const type = ok<Ref>(
    await post('/product-type', { name: uniqueName('Clothes'), has_variants: false }),
    201,
  );
  const category = async (name: string) =>
    ok<Ref & { name: string }>(await post('/category', { name: uniqueName(name) }), 201);
  suits = await category('Suits');
  shirts = await category('Shirts');
  const make = async (name: string, primary: Ref) =>
    ok<Ref>(
      await post('/product', {
        product_type: type.id,
        name: uniqueName(name),
        primary_category: primary.id,
      }),
      201,
    );
  suit = [];
  shirt = [];
  for (let i = 0; i < 3; i += 1) {
    suit.push(await make('Suit', suits));
    shirt.push(await make('Shirt', shirts));
  }
  const draft = await make('Draft suit', suits);
  await app.inEnvironment(() =>
    db
      .update(schema.product)
      .set({ status: 'active' })
      .where(
        inArray(
          schema.product.id,
          [...suit, ...shirt].map((product) => raw(product.id)),
        ),
      ),
  );
  // The first suit goes with every shirt; the draft suit and the rejected link do not count.
  for (const target of shirt) await edge(suit[0], target);
  await edge(suit[1], draft);
  await edge(draft, suit[1]);
  await edge(suit[2], shirt[0], { status: 'rejected' });
  await edge(shirt[0], suit[0], { relation_type: 'alternative' });
}, 240_000);

afterAll(() => app.stop());

describe('merchandising health (§12.9)', () => {
  it('counts coverage over active products and lists those without a relation', async () => {
    const result = await health();
    expect(result).toMatchObject({
      products: 6,
      with_complements: 1,
      without_relations: 4,
      opportunities: [],
      orders: null,
    });
    expect(result.unrelated.map((row) => row.product.id).sort()).toEqual(
      [suit[1], suit[2], shirt[1], shirt[2]].map((product) => product?.id).sort(),
    );
  });

  it('puts the best sellers without a relation first', async () => {
    await app.inEnvironment(() =>
      db.insert(schema.analyticsDailyProduct).values({
        channel_id: newId(),
        product_id: raw(shirt[2]?.id ?? ''),
        local_date: new Date().toISOString().slice(0, 10),
        currency: 'EUR',
        units_sold: 7,
        net_sales: '70',
      }),
    );
    const { unrelated } = await health();
    expect(unrelated[0]).toMatchObject({ product: { id: shirt[2]?.id }, units_30d: 7 });
  });

  it('names category pairs bought together that few products link, once per pair', async () => {
    await pair(suits, shirts, '4.2000', '0.8');
    await pair(shirts, suits, '4.2000', '0.7');
    const { opportunities } = await health();
    expect(opportunities).toEqual([
      {
        source_category: { id: suits.id, name: suits.name },
        target_category: { id: shirts.id, name: shirts.name },
        lift: '4.2000',
        orders: 80,
        products: 3,
        covered: 1,
      },
    ]);
    // Two of three suits linked: the pair is covered and the other way round takes its place.
    await edge(suit[1], shirt[0]);
    const after = await health();
    expect(after.opportunities.map((row) => row.source_category.id)).toEqual([shirts.id]);
  });
});
