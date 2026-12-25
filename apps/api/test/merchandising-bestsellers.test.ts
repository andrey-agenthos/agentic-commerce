import { decodePublicId } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import type { Purchase } from '../src/merchandising/ports.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.7 / F11.16 the bestsellers sources (§8.8.2, E7), bestsellers as threshold fillers
 * (§8.11.3), `exclude_purchased_within_days`, `margin_floor_percent` and the repurchase interval
 * of `buy_again`.
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let shopperToken: string;
/** What the signed-in customer bought (the port of F18 orders). */
let purchases: Purchase[] = [];
type Product = { id: string; variants: { id: string }[] };
let jacket: Product;
let coat: Product;
let parka: Product;
let belt: Product;
let braces: Product;
let hat: Product;
let blades: Product;

const PASSWORD = 'Plavi konj 2026!';

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const raw = (id: string) => decodePublicId('prd', id) as string;
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Item = {
  product: { id: string };
  relation: { type: string } | null;
  reason: { code: string; label: string; message_key: string | null } | null;
  source?: string;
  score: number;
};
type Answer = {
  items: Item[];
  filtered_out: { product_id: string; reason: string }[];
  steps: { source: string; candidates: number; skipped: string | null }[];
};
const ids = (answer: Answer) => answer.items.map((item) => item.product.id);
const preview = async (body: Json) =>
  ok<Answer>(await post('/placement/preview', { channel_id: pl.id, ...body }));

/** `recommendations.get` as the storefront, with the customer's token. */
async function recommend(placement: string, context: Json, token?: string) {
  const response = await app.app.inject({
    method: 'GET',
    url: `/storefront/api/recommendations?placement=${placement}&channel=${pl.id}&context=${encodeURIComponent(JSON.stringify(context))}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(token === undefined ? {} : { 'x-customer-token': token }),
    },
  });
  return ok<Answer>({ status: response.statusCode, body: response.json<Json>() });
}

const edge = (source: Product, target: Product, type = 'complementary') =>
  app.inEnvironment(() =>
    db.insert(schema.productRelation).values({
      source_product_id: raw(source.id),
      target_product_id: raw(target.id),
      relation_type: type as 'complementary',
      origin: 'manual',
      origin_detail: 'manual',
      status: 'active',
      score: '0.8',
    }),
  );

const placement = (key: string, values: Json) =>
  app.inEnvironment(() =>
    db.insert(schema.recommendationPlacement).values({
      key,
      name: key,
      surface: 'pdp',
      context_type: 'product',
      relation_types: ['complementary', 'spare_part'],
      strategy: { steps: [{ source: 'manual' }] },
      filters: {},
      ...(values as object),
    }),
  );

async function signIn(): Promise<string> {
  const email = `best.${String(Date.now())}@example.com`;
  const made = ok<{ customer: { id: string } }>(
    await app.call(
      pk,
      'POST',
      '/customer/register',
      { email, password: PASSWORD, channel: pl.id },
      'storefront',
    ),
  );
  const [requested] = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .filter((data) => data['customer_id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await app.call(
      pk,
      'POST',
      '/customer/confirm-account',
      { token: requested?.['token'] },
      'storefront',
    ),
  );
  return confirmed.tokens.token;
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'merch-best',
    merchandising: { purchases: { recent: () => Promise.resolve(purchases) } },
  });
  pl = await app.seedChannel('PLN', 'PLN');
  await app.inEnvironment(async () => {
    await db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid));
    await db.insert(schema.channelCountry).values([{ channel_id: pl.uuid, country_code: 'PL' }]);
  });
  admin = await app.seedKey([
    'merchandising:read',
    'merchandising:write',
    'products:read',
    'products:write',
    'products:read_cost',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'shipping:read',
    'shipping:write',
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
  const warehouse = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Main'),
      address: {
        street_address_1: 'ul. Prosta 1',
        city: 'Warszawa',
        postal_code: '00-950',
        country: 'PL',
      },
    }),
    201,
  );
  ok(await post('/channel-warehouse/assign', { channel_id: pl.id, warehouse_ids: [warehouse.id] }));
  const zone = ok<{ id: string }>(
    await post('/shipping-zone', {
      name: uniqueName('Poland'),
      countries: [{ country: 'PL' }],
      channel_ids: [pl.id],
      warehouse_ids: [warehouse.id],
    }),
    201,
  );
  ok(
    await post('/shipping-method', {
      shipping_zone_id: zone.id,
      name: uniqueName('Courier'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id, price: '15.00', free_above: '200.00' }],
    }),
    201,
  );
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Wear'), has_variants: false }),
    201,
  ).id;
  const categories = new Map<string, string>();
  const make = async (name: string, category: string, price: string, cost?: string) => {
    const known =
      categories.get(category) ??
      ok<{ id: string }>(await post('/category', { name: uniqueName(category) }), 201).id;
    categories.set(category, known);
    const product = ok<Product>(
      await post('/product', {
        product_type: type,
        name: uniqueName(name),
        status: 'active',
        primary_category: known,
        channel_listings: [
          {
            channel: pl.id,
            is_published: true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
            available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        variants: [
          {
            sku: `BS-${newId().slice(-12)}`,
            channel_listings: [{ channel: pl.id, price, ...(cost === undefined ? {} : { cost }) }],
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
            set_quantity: 5,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
    return product;
  };
  jacket = await make('Jacket', 'Jackets', '170.00');
  coat = await make('Coat', 'Jackets', '300.00');
  parka = await make('Parka', 'Jackets', '280.00');
  belt = await make('Belt', 'Accessories', '35.00', '30.00');
  braces = await make('Braces', 'Accessories', '40.00', '10.00');
  hat = await make('Hat', 'Accessories', '60.00');
  blades = await make('Blades', 'Accessories', '15.00');
  // Only the coat has a complement; its category tells what goes with jackets.
  await edge(coat, hat);
  await app.inEnvironment(() =>
    db.insert(schema.analyticsDailyProduct).values(
      (
        [
          [parka, 3],
          [belt, 9],
          [braces, 4],
        ] as const
      ).map(([product, units]) => ({
        local_date: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10),
        channel_id: pl.uuid,
        product_id: raw(product.id),
        currency: 'PLN',
        units_sold: units,
      })),
    ),
  );
  shopperToken = await signIn();
}, 300_000);

afterAll(() => app.stop());

describe('bestsellers sources (§8.8.2, E7)', () => {
  it('falls back to the bestsellers of the complementary categories, without a relation', async () => {
    const answer = await recommend('pdp_complete_the_look', { product_id: jacket.id });
    expect(ids(answer)).toEqual([belt.id, braces.id]);
    expect(answer.items[0]).toMatchObject({
      relation: null,
      source: 'bestsellers_in_complementary_categories',
      reason: { code: 'bestseller', label: 'Bestseller', message_key: 'merch.reason.bestseller' },
    });
  });

  it('puts related products before the fallback', async () => {
    const answer = await recommend('pdp_complete_the_look', { product_id: coat.id });
    expect(ids(answer)).toEqual([hat.id, belt.id, braces.id]);
  });

  it('offers the bestsellers of the own category as similar products', async () => {
    const answer = await recommend('pdp_similar', { product_id: jacket.id });
    expect(ids(answer)).toEqual([parka.id]);
  });

  it('fills a threshold gap with bestsellers in the price window (§8.11.3)', async () => {
    const answer = await preview({
      placement: 'cart_threshold_fillers',
      context: { lines: [{ variant_id: jacket.variants[0]?.id, quantity: 1 }] },
    });
    // 30 are missing to free shipping: the window is 30 to 45.
    expect(ids(answer)).toEqual([belt.id, braces.id]);
    expect(answer.items[0]?.reason?.code).toBe('threshold_filler');
  });
});

describe('filters (§8.8.3)', () => {
  it('leaves out what the customer bought recently, but not spare parts', async () => {
    await edge(parka, belt);
    await edge(parka, braces);
    await edge(parka, blades, 'spare_part');
    await placement('t_bought', { filters: { exclude_purchased_within_days: 30 } });
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    purchases = [
      { productId: raw(blades.id), purchasedAt: daysAgo(2) },
      { productId: raw(belt.id), purchasedAt: daysAgo(10) },
      { productId: raw(braces.id), purchasedAt: daysAgo(60) },
    ];
    const context = { product_id: parka.id };
    const own = await recommend('t_bought', context, shopperToken);
    expect(ids(own).sort()).toEqual([blades.id, braces.id].sort());
    const guest = await recommend('t_bought', context);
    expect(guest.items).toHaveLength(3);
  });

  it('keeps the margin floor; a product without a cost passes unless a cost is required', async () => {
    // Margins: belt 14 %, braces 75 %, blades without a cost.
    const reasons = async (filters: Json) => {
      const answer = await preview({
        placement: 't_bought',
        context: { product_id: parka.id },
        filters,
      });
      return Object.fromEntries(
        answer.filtered_out.map((entry) => [entry.product_id, entry.reason]),
      );
    };
    expect(await reasons({ margin_floor_percent: 20 })).toEqual({ [belt.id]: 'margin' });
    expect(await reasons({ margin_floor_percent: 20, require_cost: true })).toEqual({
      [belt.id]: 'margin',
      [blades.id]: 'margin',
    });
  });
});

describe('buy_again (§8.8.2)', () => {
  it('scores by the median repurchase interval of the product', async () => {
    purchases = [{ productId: raw(parka.id), purchasedAt: new Date(Date.now() - 15 * 86_400_000) }];
    const score = async () =>
      (await recommend('account_reorder_parts', {}, shopperToken)).items.map((item) => [
        item.product.id,
        item.score,
      ]);
    // 15 of the default 30 days, then 15 of 60.
    expect(await score()).toEqual([[blades.id, 0.5]]);
    await app.inEnvironment(() =>
      db.insert(schema.productRepurchase).values({
        product_id: raw(blades.id),
        median_days: 60,
        intervals: 8,
        computed_at: new Date(),
      }),
    );
    expect(await score()).toEqual([[blades.id, 0.25]]);
  });
});
