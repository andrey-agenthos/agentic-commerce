import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.1–F11.2 relations and the F11.7 read path (MVP part, B1A.7/B1A.9): manual edges with
 * inverses and tombstones, review of suggestions, and `recommendations.get` from the graph.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let pk: string;
let channel: { uuid: string; id: string };
type Product = { id: string; variants: { id: string }[] };
let bench: Product;
let rack: Product;
let plates: Product;
let assembly: Product;
let hidden: Product;
let other: Product;
let bench2: Product;

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string, key = admin) => app.call(key, 'GET', url);
const del = (url: string) => app.call(admin, 'DELETE', url);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: { status: number; body: Json }) =>
  (result.body as { errors?: { code: string; details?: Json }[] }).errors?.[0]?.code;

type Relation = {
  id: string;
  relation_type: string;
  origin: string;
  origin_detail: string;
  status: string;
  sort_order: number | null;
  is_pinned: boolean;
  inverse_relation_id: string | null;
  conflict: boolean;
  version: number;
  source_product: { id: string; name: string };
  target_product: { id: string };
};
type Recommendations = {
  request_id: string;
  placement: { key: string; surface: string };
  items: {
    position: number;
    product: { id: string; name: string };
    relation: { type: string; origin: string; relation_id: string };
    reason: { code: string; label: string; message_key: string | null } | null;
    suggested_quantity: number | null;
  }[];
  empty_reason: string | null;
};

const relate = async (source: Product, target: Product, type: string, extra: Json = {}) =>
  ok<{ relation: Relation; inverse: Relation | null }>(
    await post('/relation', {
      source_product_id: source.id,
      target_product_id: target.id,
      relation_type: type,
      ...extra,
    }),
    201,
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merchandising' });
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
    'merchandising:delete',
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
  reader = await app.seedKey(['merchandising:read', 'products:read']);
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
    await post('/product-type', { name: uniqueName('Gym'), has_variants: false }),
    201,
  );
  const category = ok<{ id: string }>(await post('/category', { name: uniqueName('Gym') }), 201);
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
  const make = async (name: string, options: { published?: boolean; stock?: number } = {}) => {
    const product = ok<Product>(
      await post('/product', {
        product_type: type.id,
        name: uniqueName(name),
        status: 'active',
        primary_category: category.id,
        channel_listings: [
          {
            channel: channel.id,
            is_published: options.published ?? true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
            available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        variants: [
          {
            sku: `${name.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-${String(Math.random()).slice(2, 8)}`,
            channel_listings: [{ channel: channel.id, price: '100.00' }],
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
  bench = await make('Bench');
  rack = await make('Rack');
  plates = await make('Plates');
  assembly = await make('Assembly');
  hidden = await make('Hidden', { published: false });
  other = await make('Empty', { stock: 0 });
  bench2 = await make('Bench Pro');
}, 240_000);

afterAll(() => app.stop());

describe('relations (F11.2)', () => {
  it('creates a symmetric edge with its inverse and a directional one without (BR-F11-03/04)', async () => {
    const created = await relate(bench, rack, 'complementary', { sort_order: 1 });
    expect(created.relation.origin).toBe('manual');
    expect(created.inverse?.origin_detail).toBe('inverse');
    expect(created.relation.inverse_relation_id).toBe(created.inverse?.id);
    expect(created.inverse?.inverse_relation_id).toBe(created.relation.id);
    const addOn = await relate(bench, assembly, 'add_on', { suggested_quantity: 1 });
    expect(addOn.inverse).toBeNull();
    const byType = ok<{ by_type: Record<string, Relation[]>; counts: Record<string, number> }>(
      await get(`/product/${rack.id}/relations`, reader),
    );
    expect(byType.by_type['complementary']?.[0]?.target_product.id).toBe(bench.id);
    expect(byType.counts['add_on']).toBe(0);
  });

  it('refuses duplicates, self edges, mined types and foreign variants (BR-F11-01/02/05/06)', async () => {
    const again = await post('/relation', {
      source_product_id: bench.id,
      target_product_id: rack.id,
      relation_type: 'complementary',
    });
    expect(again.status).toBe(409);
    expect(code(again)).toBe('UNIQUE');
    expect(
      code(
        await post('/relation', {
          source_product_id: bench.id,
          target_product_id: bench.id,
          relation_type: 'complementary',
        }),
      ),
    ).toBe('INVALID');
    expect(
      code(
        await post('/relation', {
          source_product_id: bench.id,
          target_product_id: plates.id,
          relation_type: 'frequently_bought_together',
        }),
      ),
    ).toBe('INVALID');
    expect(
      code(
        await post('/relation', {
          source_product_id: bench.id,
          target_product_id: plates.id,
          target_variant_id: rack.variants[0]?.id,
          relation_type: 'accessory',
        }),
      ),
    ).toBe('INVALID');
    expect(
      (
        await post(
          '/relation',
          { source_product_id: bench.id, target_product_id: plates.id, relation_type: 'accessory' },
          reader,
        )
      ).status,
    ).toBe(403);
  });

  it('reorders, pins and updates with the version lock', async () => {
    const plate = await relate(bench, plates, 'complementary', { create_inverse: false });
    const list = ok<{ by_type: Record<string, Relation[]> }>(
      await get(`/product/${bench.id}/relations`),
    );
    const ids = (list.by_type['complementary'] ?? []).map((relation) => relation.id);
    const reordered = ok<{ items: Relation[] }>(
      await post('/relation/reorder', {
        source_product_id: bench.id,
        relation_type: 'complementary',
        ordered_ids: [...ids].reverse(),
      }),
    );
    expect(reordered.items.map((relation) => relation.sort_order)).toEqual([0, 1]);
    const current = ok<Relation>(await get(`/relation/${plate.relation.id}`));
    const pinned = ok<Relation>(
      await patch(`/relation/${plate.relation.id}`, {
        is_pinned: true,
        expected_version: current.version,
      }),
    );
    expect(pinned.is_pinned).toBe(true);
    const stale = await patch(`/relation/${plate.relation.id}`, {
      is_pinned: false,
      expected_version: current.version,
    });
    expect(stale.status).toBe(409);
  });

  it('tombstones an automated edge, reviews suggestions and flags conflicts (BR-F11-07/08/10)', async () => {
    const [suggestedId, minedId] = (await app.inEnvironment(async () => {
      const values = (target: Product, detail: string, status: string) => ({
        id: newId(),
        environment_id: app.env.id,
        source_product_id: decode(bench.id),
        target_product_id: decode(target.id),
        relation_type: 'alternative' as const,
        origin: 'algorithm' as const,
        origin_detail: detail as 'coview',
        status: status as 'suggested',
        score: '0.7',
      });
      const rows = await db
        .insert(schema.productRelation)
        .values([values(bench2, 'coview', 'suggested'), values(rack, 'coview', 'active')])
        .returning({ id: schema.productRelation.id });
      return rows.map((row) => row.id);
    })) as [string, string];
    const approved = ok<{
      results: { relation: Relation | null; error: { code: string } | null }[];
    }>(await post('/relation/approve', { ids: [encode(suggestedId), encode(minedId)] }));
    expect(approved.results[0]?.relation?.status).toBe('active');
    expect(approved.results[1]?.error?.code).toBe('STATE_TRANSITION');
    // bench ↔ rack is complementary and alternative: a conflict on both edges.
    const listed = ok<{ by_type: Record<string, Relation[]> }>(
      await get(`/product/${bench.id}/relations`),
    );
    expect(
      listed.by_type['alternative']?.find((r) => r.target_product.id === rack.id)?.conflict,
    ).toBe(true);
    expect(
      listed.by_type['complementary']?.find((r) => r.target_product.id === rack.id)?.conflict,
    ).toBe(true);
    const removed = ok<{ result: string }>(await del(`/relation/${encode(minedId)}`));
    expect(removed.result).toBe('tombstoned');
    expect(ok<Relation>(await get(`/relation/${encode(minedId)}`)).status).toBe('rejected');
    const restored = ok<{ results: { relation: Relation | null }[] }>(
      await post('/relation/unreject', { ids: [encode(minedId)] }),
    );
    expect(restored.results[0]?.relation?.status).toBe('suggested');
    ok(
      await post('/relation/reject', {
        ids: [encode(minedId)],
        rejection_reason_code: 'not_complementary',
      }),
    );
  });
});

describe('recommendations.get (F11.7 MVP)', () => {
  const recommend = (placement: string, context: Json) =>
    store(
      `/recommendations?placement=${placement}&channel=${channel.id}&context=${encodeURIComponent(JSON.stringify(context))}`,
    );

  it('answers the complements of a product: pinned first, visible and in stock only', async () => {
    await relate(bench, hidden, 'accessory');
    await relate(bench, other, 'accessory');
    const body = ok<Recommendations>(
      await recommend('pdp_complete_the_look', { product_id: bench.id }),
    );
    expect(body.placement.surface).toBe('pdp');
    expect(body.request_id).toMatch(/^rrq_/);
    expect(body.items.map((item) => item.product.id)).toEqual([plates.id, rack.id]);
    expect(body.items[0]?.reason).toMatchObject({
      code: 'merchant_pick',
      message_key: 'merch.reason.merchant_pick',
    });
  });

  it('offers the add-on services of a product with the suggested quantity (B1A.7)', async () => {
    const body = ok<Recommendations>(
      await recommend('add_to_cart_addons', { product_id: bench.id }),
    );
    expect(body.items.map((item) => item.product.id)).toEqual([assembly.id]);
    expect(body.items[0]?.suggested_quantity).toBe(1);
    expect(body.items[0]?.reason?.code).toBe('service');
  });

  it('keeps substitutes out of cart cross-sell and the cart lines out of the answer (BR-F11-10/26/27)', async () => {
    // The mined alternative bench → rack was rejected above; a merchant one makes the pair a conflict.
    await relate(bench, rack, 'alternative', { create_inverse: false });
    const body = ok<Recommendations>(
      await recommend('cart_fbt', { lines: [{ variant_id: bench.variants[0]?.id, quantity: 1 }] }),
    );
    const ids = body.items.map((item) => item.product.id);
    expect(ids).toContain(plates.id);
    expect(ids).not.toContain(rack.id);
    expect(ids).not.toContain(bench.id);
    const similar = ok<Recommendations>(await recommend('pdp_similar', { product_id: bench.id }));
    expect(similar.items.map((item) => item.product.id).sort()).toEqual(
      [bench2.id, rack.id].sort(),
    );
  });

  it('answers unknown placements and missing context with their errors', async () => {
    expect(code(await recommend('nope_nope', { product_id: bench.id }))).toBe(
      'PLACEMENT_NOT_FOUND',
    );
    expect(code(await recommend('pdp_fbt', {}))).toBe('INVALID_CONTEXT');
    const none = ok<Recommendations>(await recommend('pdp_upgrade', { product_id: rack.id }));
    expect(none.items).toEqual([]);
    expect(none.empty_reason).toBe('insufficient_candidates');
  });
});

function decode(id: string): string {
  return decodePublicId('prd', id) as string;
}
function encode(id: string): string {
  return encodePublicId('rel', id);
}
