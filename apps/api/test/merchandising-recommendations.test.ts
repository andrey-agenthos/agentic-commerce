import { decodePublicId, PlacementDiversitySchema } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  chooseReason,
  chooseVariant,
  compareRanked,
  diversify,
  renderLabel,
  sourceMatches,
  stepWeight,
} from '../src/merchandising/recommend-rank.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.7 recommendation read path: the strategy chain with fallbacks, scoring with the rule and
 * mined evidence, filters, diversity, reasons, the response cache and determinism, the batch
 * operation and `placement.preview` explain (AC-F11-11, 12, 13, 28, 30).
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
type Product = { id: string; variants: { id: string }[] };
let ties: Product[];
let shirts: Product[];
let suit: Product;
let suit2: Product;
let suit3: Product;
let soldOut: Product;
let pricey: Product;

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
const store = (url: string, method: 'GET' | 'POST' = 'GET', body?: Json) =>
  app.call(pk, method, url, body, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const raw = (id: string) => decodePublicId('prd', id) as string;

type Item = {
  position: number;
  product: { id: string };
  variant_id: string | null;
  relation: { type: string; origin: string; relation_id: string };
  reason: {
    code: string;
    label: string;
    message_key: string | null;
    params?: Record<string, string | number>;
  } | null;
  score: number;
  source?: string;
};
type Recommendations = {
  request_id: string;
  items: Item[];
  cache: { hit: boolean; ttl_seconds: number };
  empty_reason: string | null;
};
type Preview = Omit<Recommendations, 'items'> & {
  items: (Item & {
    explain: {
      signals: Record<string, number>;
      base_score: number;
      final_score: number;
      pinned: boolean;
      filters_passed: string[];
      diversity: string;
      variant_choice: string;
    } | null;
  })[];
  filtered_out: { product_id: string; reason: string; relation_ids: string[] }[];
  steps: { source: string; weight: number; candidates: number; skipped: string | null }[];
};

const recommend = (placement: string, context: Json, limit?: number) =>
  store(
    `/recommendations?placement=${placement}&channel=${channel.id}&context=${encodeURIComponent(JSON.stringify(context))}${limit === undefined ? '' : `&limit=${String(limit)}`}`,
  );
const preview = (body: Json) => post('/placement/preview', { channel_id: channel.id, ...body });
const ids = (body: { items: Item[] }) => body.items.map((item) => item.product.id);

/** An edge as F11.4 / F11.6 write it (rule origin unless overridden). */
async function edge(source: Product, target: Product, values: Json = {}) {
  await app.inEnvironment(() =>
    db.insert(schema.productRelation).values({
      id: newId(),
      environment_id: app.env.id,
      source_product_id: raw(source.id),
      target_product_id: raw(target.id),
      relation_type: 'complementary',
      origin: 'rule',
      origin_detail: 'rule',
      status: 'active',
      score: '0.5',
      origin_scores: { rule: 0.5 },
      ...(values as object),
    }),
  );
}

async function placement(key: string, values: Json) {
  await app.inEnvironment(() =>
    db.insert(schema.recommendationPlacement).values({
      environment_id: app.env.id,
      key,
      name: key,
      surface: 'pdp',
      context_type: 'product',
      relation_types: ['complementary', 'accessory', 'frequently_bought_together'],
      strategy: { steps: [{ source: 'manual' }, { source: 'rules' }, { source: 'copurchase' }] },
      filters: {},
      ...(values as object),
    }),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merch-reco' });
  channel = await app.seedChannel('BA', 'BAM');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`),
  );
  admin = await app.seedKey([
    'merchandising:read',
    'merchandising:write',
    'channels:read',
    'channels:write',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
  ]);
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  pk = generated.token;
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Wear'), has_variants: false }),
    201,
  );
  const category = async (name: string) =>
    ok<{ id: string }>(await post('/category', { name: uniqueName(name), is_visible: true }), 201);
  const suits = await category('Suits');
  const tieCategory = await category('Ties');
  const shirtCategory = await category('Shirts');
  const warehouse = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Main'),
      address: {
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
    }),
    201,
  );
  ok(
    await post('/channel-warehouse/assign', {
      channel_id: channel.id,
      warehouse_ids: [warehouse.id],
    }),
  );
  const make = async (
    name: string,
    options: { category: string; price?: string; stock?: number },
  ) => {
    const product = ok<Product>(
      await post('/product', {
        product_type: type.id,
        name: uniqueName(name),
        status: 'active',
        primary_category: options.category,
        channel_listings: [
          {
            channel: channel.id,
            is_published: true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
            available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        variants: [
          {
            sku: `${name.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-${String(Math.random()).slice(2, 8)}`,
            channel_listings: [{ channel: channel.id, price: options.price ?? '50.00' }],
          },
        ],
      }),
      201,
    );
    ok(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: product.variants[0]?.id,
            warehouse_id: warehouse.id,
            set_quantity: options.stock ?? 5,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
    return product;
  };
  suit = await make('Suit', { category: suits.id, price: '1000.00' });
  suit2 = await make('Suit Two', { category: suits.id, price: '1000.00' });
  suit3 = await make('Suit Three', { category: suits.id, price: '1000.00' });
  ties = [];
  for (const n of [1, 2, 3, 4, 5]) {
    ties.push(await make(`Tie ${String(n)}`, { category: tieCategory.id }));
  }
  shirts = [
    await make('Shirt 1', { category: shirtCategory.id }),
    await make('Shirt 2', { category: shirtCategory.id }),
  ];
  soldOut = await make('Sold Out', { category: shirtCategory.id, stock: 0 });
  pricey = await make('Pricey', { category: shirtCategory.id, price: '5000.00' });
}, 300_000);

afterAll(() => app.stop());

describe('ranking helpers (§8.8)', () => {
  it('orders pinned, manual order, score, then product id (BR-F11-28)', () => {
    const list = [
      { productId: 'b', pinned: false, manualRank: null, score: 0.5 },
      { productId: 'a', pinned: false, manualRank: null, score: 0.5 },
      { productId: 'c', pinned: false, manualRank: 1, score: 0.1 },
      { productId: 'd', pinned: true, manualRank: null, score: 0 },
    ];
    expect([...list].sort(compareRanked).map((entry) => entry.productId)).toEqual([
      'd',
      'c',
      'a',
      'b',
    ]);
  });

  it('caps categories and brands and relaxes rather than return too few (§8.8.4)', () => {
    const caps = PlacementDiversitySchema.parse({});
    const make = (id: string, category: string, pinned = false) => ({
      id,
      category,
      brand: null,
      pinned,
    });
    const ordered = [
      make('t1', 'tie'),
      make('t2', 'tie'),
      make('t3', 'tie'),
      make('s1', 'shirt'),
      make('t0', 'tie', true),
    ];
    const four = diversify(ordered, caps, 4);
    expect(four.chosen.map((entry) => [entry.item.id, entry.decision])).toEqual([
      ['t1', 'kept'],
      ['t2', 'kept'],
      ['s1', 'kept'],
      ['t0', 'pinned'],
    ]);
    expect(four.dropped.map((entry) => entry.id)).toEqual(['t3']);
    const five = diversify(ordered, caps, 5);
    expect(five.chosen.at(-1)).toEqual({ item: ordered[2], decision: 'relaxed' });
  });

  it('chooses the relation variant, then the anchor match, then the default (§8.8.5)', () => {
    const available = (id: string) => id !== 'v1';
    const base = { variants: ['v1', 'v2', 'v3'], available, strict: false };
    expect(chooseVariant({ ...base, relationVariants: ['v3'], anchorMatch: undefined })).toEqual({
      variantId: 'v3',
      choice: 'relation',
    });
    expect(
      chooseVariant({ ...base, relationVariants: [], anchorMatch: new Map([['v3', 2]]) }),
    ).toEqual({ variantId: 'v3', choice: 'anchor_match' });
    expect(chooseVariant({ ...base, relationVariants: [], anchorMatch: undefined })).toEqual({
      variantId: 'v2',
      choice: 'first_available',
    });
    // anchor_matching_variant: the matching variant is sold out, so nothing is shown.
    expect(
      chooseVariant({
        ...base,
        strict: true,
        relationVariants: [],
        anchorMatch: new Map([['v1', 1]]),
      }),
    ).toBeNull();
  });

  it('reads evidence on other edges, weights from settings and renders labels', () => {
    const row = {
      origin: 'manual',
      origin_detail: 'manual',
      origin_scores: { copurchase: 0.4 },
      relation_type: 'complementary',
      reason_code: null,
      is_pinned: false,
    } as unknown as schema.ProductRelationRow;
    expect(sourceMatches('copurchase', row)).toBe(true);
    expect(sourceMatches('rules', row)).toBe(false);
    expect(stepWeight({ source: 'rules' }, {})).toBe(0.85);
    expect(stepWeight({ source: 'rules' }, { rule: 0.3 })).toBe(0.3);
    expect(chooseReason([row], false)?.code).toBe('merchant_pick');
    expect(
      renderLabel('Pasuje {{color}} {anchor_type}', { color: 'navy', anchor_type: 'Suits' }),
    ).toBe('Pasuje navy Suits');
    expect(renderLabel('Matches your {color}', {})).toBeNull();
  });
});

describe('recommendations.get (F11.7)', () => {
  it('keeps a pinned manual tie at position 0 regardless of score (AC-F11-11)', async () => {
    await placement('t_pinned', { max_items: 4 });
    for (const [index, tie] of ties.slice(0, 3).entries()) {
      await edge(suit, tie, { origin_scores: { rule: 0.9 - index * 0.1 }, score: '0.9' });
    }
    await edge(suit, ties[4] as Product, {
      origin: 'manual',
      origin_detail: 'manual',
      origin_scores: {},
      is_pinned: true,
      performance_factor: '0.5',
    });
    const body = ok<Recommendations>(await recommend('t_pinned', { product_id: suit.id }));
    expect(body.items[0]?.product.id).toBe(ties[4]?.id);
    expect(body.items[0]?.reason?.code).toBe('merchant_pick');
    expect(body.items[0]?.score).toBeLessThan(body.items[1]?.score ?? 0);
    // Pinned items ignore the category cap; the others hold to it (two ties).
    expect(ids(body)).toEqual([ties[4]?.id, ties[0]?.id, ties[1]?.id, ties[2]?.id]);
  });

  it('holds at most two ties per category unless too few remain elsewhere (AC-F11-13)', async () => {
    await placement('t_diverse', { max_items: 4 });
    for (const [index, tie] of ties.entries()) {
      await edge(suit2, tie, { origin_scores: { rule: 0.95 - index * 0.01 } });
    }
    for (const shirt of shirts) await edge(suit2, shirt, { origin_scores: { rule: 0.3 } });
    const four = ok<Recommendations>(await recommend('t_diverse', { product_id: suit2.id }));
    expect(ids(four)).toEqual([ties[0]?.id, ties[1]?.id, shirts[0]?.id, shirts[1]?.id]);
    // Six slots, only two shirts: the deferred ties fill up after them.
    const six = ok<Recommendations>(await recommend('t_diverse', { product_id: suit2.id }, 6));
    expect(ids(six)).toEqual([
      ties[0]?.id,
      ties[1]?.id,
      shirts[0]?.id,
      shirts[1]?.id,
      ties[2]?.id,
      ties[3]?.id,
    ]);
  });

  it('never returns what is in the cart (AC-F11-12) and explains why (AC-F11-28)', async () => {
    await placement('t_cart', {
      surface: 'cart',
      context_type: 'cart',
      max_items: 8,
      filters: { price_band: { min_ratio: null, max_ratio: 1.0 } },
    });
    for (const target of [ties[0], soldOut, pricey, shirts[0]] as Product[]) {
      await edge(suit3, target, { origin_scores: { rule: 0.8 } });
    }
    await edge(ties[0] as Product, shirts[1] as Product, { origin_scores: { rule: 0.7 } });
    const lines = [
      { variant_id: suit3.variants[0]?.id, quantity: 1 },
      { variant_id: ties[0]?.variants[0]?.id, quantity: 1 },
    ];
    const body = ok<Recommendations>(await recommend('t_cart', { lines }));
    expect(ids(body)).not.toContain(ties[0]?.id);
    expect(ids(body).sort()).toEqual([shirts[0]?.id, shirts[1]?.id].sort());

    const explained = ok<Preview>(await preview({ placement: 't_cart', context: { lines } }));
    expect(ids(explained).sort()).toEqual(ids(body).sort());
    const reasons = Object.fromEntries(
      explained.filtered_out.map((entry) => [entry.product_id, entry.reason]),
    );
    expect(reasons[ties[0]?.id as string]).toBe('in_cart');
    expect(reasons[soldOut.id]).toBe('out_of_stock');
    expect(reasons[pricey.id]).toBe('price_band');
    for (const item of explained.items) {
      expect(item.explain?.signals['rules']).toBeGreaterThan(0);
      expect(item.explain?.final_score).toBe(item.score);
      expect(item.explain?.filters_passed).toContain('price_band');
    }
    // The heavier line (the suit) weighs more: its complement ranks first.
    expect(explained.items[0]?.product.id).toBe(shirts[0]?.id);
  });

  it('answers the same order for the same input, cached until an edge changes (AC-F11-30)', async () => {
    await placement('t_stable', { max_items: 6, diversity: { max_per_category: null } });
    // Equal scores: the order is by product id.
    for (const tie of ties) await edge(shirts[1] as Product, tie, { origin_scores: { rule: 0.6 } });
    const first = ok<Recommendations>(await recommend('t_stable', { product_id: shirts[1]?.id }));
    const second = ok<Recommendations>(await recommend('t_stable', { product_id: shirts[1]?.id }));
    expect(ids(second)).toEqual(ids(first));
    expect(ids(first)).toEqual(
      [...ties].map((tie) => tie.id).sort((a, b) => (raw(a) < raw(b) ? -1 : 1)),
    );
    expect(first.cache.hit).toBe(false);
    expect(second.cache.hit).toBe(true);
    expect(second.request_id).not.toBe(first.request_id);
    // A changed edge is a new cache key at once.
    await app.inEnvironment(() =>
      db
        .update(schema.productRelation)
        .set({ origin_scores: { rule: 0.99 } })
        .where(
          sql`source_product_id = ${raw(shirts[1]?.id as string)} and target_product_id = ${raw(ties[4]?.id as string)}`,
        ),
    );
    const third = ok<Recommendations>(await recommend('t_stable', { product_id: shirts[1]?.id }));
    expect(third.cache.hit).toBe(false);
    expect(third.items[0]?.product.id).toBe(ties[4]?.id);
  });

  it('runs fallback-only steps only when the earlier ones fall short, and stops a filled chain', async () => {
    const anchor = shirts[0] as Product;
    await placement('t_fallback', {
      max_items: 2,
      strategy: {
        steps: [
          { source: 'manual' },
          { source: 'copurchase', fallback_only: true },
          { source: 'bestsellers_in_category' },
        ],
      },
    });
    await edge(anchor, ties[0] as Product, {
      origin: 'manual',
      origin_detail: 'manual',
      origin_scores: {},
    });
    for (const [index, tie] of [ties[1], ties[2]].entries()) {
      await edge(anchor, tie as Product, {
        relation_type: 'frequently_bought_together',
        origin: 'algorithm',
        origin_detail: 'copurchase',
        origin_scores: { copurchase: 0.8 - index * 0.2 },
      });
    }
    const short = ok<Preview>(
      await preview({ placement: 't_fallback', context: { product_id: anchor.id } }),
    );
    expect(ids(short)).toEqual([ties[0]?.id, ties[1]?.id]);
    expect(short.items[1]?.source).toBe('copurchase');
    expect(short.steps.map((step) => step.skipped)).toEqual([null, null, 'source_not_available']);

    await edge(anchor, ties[3] as Product, {
      origin: 'manual',
      origin_detail: 'manual',
      origin_scores: {},
    });
    const full = ok<Preview>(
      await preview({ placement: 't_fallback', context: { product_id: anchor.id } }),
    );
    expect(ids(full).sort()).toEqual([ties[0]?.id, ties[3]?.id].sort());
    expect(full.steps[1]?.skipped).toBe('fallback_not_needed');

    // chain_fill: once the manual step fills max_items × overfetch, later steps are not read.
    const chained = ok<Preview>(
      await preview({
        placement: 't_fallback',
        context: { product_id: anchor.id },
        strategy: {
          mode: 'chain_fill',
          overfetch: 1,
          steps: [{ source: 'manual' }, { source: 'copurchase' }],
        },
      }),
    );
    expect(chained.steps[1]?.skipped).toBe('chain_filled');
  });

  it('blends manual edges with the co-purchase evidence F11.6 writes on them', async () => {
    const body = ok<Preview>(
      await preview({
        placement: 'pdp_complete_the_look',
        context: { product_id: suit.id },
        strategy: { steps: [{ source: 'manual' }, { source: 'copurchase' }] },
      }),
    );
    expect(body.items.length).toBeGreaterThan(0);
    await app.inEnvironment(() =>
      db
        .update(schema.productRelation)
        .set({ origin_scores: { copurchase: 0.5 } })
        .where(
          sql`source_product_id = ${raw(suit.id)} and target_product_id = ${raw(ties[4]?.id as string)}`,
        ),
    );
    const blended = ok<Preview>(
      await preview({
        placement: 'pdp_complete_the_look',
        context: { product_id: suit.id },
        strategy: { steps: [{ source: 'manual' }, { source: 'copurchase' }] },
      }),
    );
    const pinned = blended.items.find((item) => item.product.id === ties[4]?.id);
    expect(pinned?.explain?.signals).toEqual({ manual: 1, copurchase: 0.5 });
  });

  it('renders reason parameters and the store labels (§8.9.3)', async () => {
    await placement('t_reason', {});
    await edge(suit, shirts[1] as Product, {
      origin_scores: { rule: 0.2 },
      reason_code: 'color_match',
      reason_params: { color: 'navy' },
    });
    const body = ok<Recommendations>(await recommend('t_reason', { product_id: suit.id }));
    const shirt = body.items.find((item) => item.product.id === shirts[1]?.id);
    expect(shirt?.reason?.code).toBe('color_match');
    expect(shirt?.reason?.message_key).toBe('merch.reason.color_match');
    expect(shirt?.reason?.label).toMatch(/^Matches your navy /);
    expect(shirt?.reason?.params?.['color']).toBe('navy');
    await app.inEnvironment(() =>
      db.insert(schema.merchandisingSettings).values({
        environment_id: app.env.id,
        reason_labels: { color_match: { en: 'Uz {{color}}' } },
      }),
    );
    const own = ok<Recommendations>(await recommend('t_reason', { product_id: suit.id }));
    const relabelled = own.items.find((item) => item.product.id === shirts[1]?.id);
    expect(relabelled?.reason).toMatchObject({ label: 'Uz navy', message_key: null });
  });

  it('answers several placements in one call with per-request errors (get_batch)', async () => {
    await app.inEnvironment(() =>
      db
        .update(schema.recommendationPlacement)
        .set({ status: 'paused' })
        .where(sql`key = 't_reason'`),
    );
    const body = ok<{
      responses: {
        placement: string;
        response: Recommendations | null;
        error: { code: string } | null;
      }[];
    }>(
      await store('/recommendations/batch', 'POST', {
        channel: channel.id,
        requests: [
          { placement: 't_diverse', context: { product_id: suit2.id } },
          { placement: 'nope_nope', context: { product_id: suit2.id } },
          { placement: 't_reason', context: { product_id: suit.id } },
        ],
      }),
    );
    expect(body.responses[0]?.response?.items).toHaveLength(4);
    expect(body.responses[1]?.error?.code).toBe('PLACEMENT_NOT_FOUND');
    expect(body.responses[2]?.response?.empty_reason).toBe('paused');
  });
});
