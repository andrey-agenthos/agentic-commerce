import { decodePublicId } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema } from '@commerce/db';
import { generateToken } from '../src/api-keys/token.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AudiencePrice, AudiencePriceHistory } from '../src/price-lists/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F12.9 storefront pricing: `storefront_price.for_variants` and `storefront_price.tiers` (F12 §9.7)
 * with lists for everyone, for signed-in shoppers and catalogue promotions under each
 * `promotion_policy` (AC-F12-20 on the storefront), and the Omnibus hook of consumer-facing lists
 * (§8.11).
 */

class RecordingHistory implements AudiencePriceHistory {
  readonly rows: AudiencePrice[] = [];
  readonly priors = new Map<string, string>();
  recordEffective(rows: readonly AudiencePrice[]): Promise<void> {
    this.rows.push(...rows);
    return Promise.resolve();
  }
  priorPrices(audience: string, _channel: string, variantIds: readonly string[]) {
    const out = new Map<string, string>();
    for (const id of variantIds) {
      const prior = this.priors.get(`${audience}:${id}`);
      if (prior) out.set(id, prior);
    }
    return Promise.resolve(out);
  }
}

type Amount = { gross: string; net: string; display: string; currency: string };
type Price = {
  variant_id: string;
  price: Amount;
  base_price: Amount;
  compare_at: Amount | null;
  prior_price: Amount | null;
  source: 'list' | 'channel';
  label: string | null;
  promotion_name: string | null;
  tiers_available: boolean;
  next_tier: { min_quantity: number; unit_price: Amount } | null;
  tax_rate: string;
  is_estimate: boolean;
};
type Made = { id: string; variants: { id: string }[] };

const history = new RecordingHistory();
const PASSWORD = 'Plavi konj 2026!';
let app: CatalogApp;
let admin: string;
let pk: string;
let bam: { uuid: string; id: string };
let productType: string;
let category: string;
let sequence = 0;
let ip = 10;

const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const post = (url: string, body: Json) => app.call(admin, 'POST', url, body);

async function sf(
  method: 'GET' | 'POST',
  path: string,
  body?: Json,
  token?: string,
): Promise<{ status: number; body: Json }> {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(token ? { 'x-customer-token': token } : {}),
    },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function prices(variantIds: string[], extra: Json = {}, token?: string): Promise<Price[]> {
  return ok<{ items: Price[] }>(
    await sf(
      'POST',
      '/price/for-variants',
      { channel: bam.id, variant_ids: variantIds, ...extra },
      token,
    ),
  ).items;
}

async function product(price: string, published = true): Promise<string> {
  const made = ok<Made>(
    await post('/product', {
      product_type: productType,
      name: uniqueName('Item'),
      status: 'active',
      primary_category: category,
      channel_listings: [
        {
          channel: bam.id,
          is_published: published,
          published_at: minutes(-5),
          available_for_purchase_at: minutes(-1),
        },
      ],
      variants: [
        {
          sku: `SF-${String((sequence += 1))}-${newId().slice(0, 8)}`,
          channel_listings: [{ channel: bam.id, price }],
        },
      ],
    }),
    201,
  );
  return made.variants[0]?.id as string;
}

async function priceList(extra: Json, items: Json[], audience = 'everyone'): Promise<string> {
  const list = ok<{ id: string }>(
    await post('/price-list', {
      name: uniqueName('List'),
      channel_id: bam.id,
      assignments: [{ type: 'channel_audience', audience_scope: audience }],
      activate: true,
      ...extra,
    }),
    201,
  );
  ok(await post(`/price-list/${list.id}/entries`, { items }));
  return list.id;
}

async function publishable(): Promise<string> {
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
  return generated.token;
}

/** A registered, confirmed shopper's customer token. */
async function shopper(): Promise<string> {
  const email = `shopper.${String((sequence += 1))}.${String(Date.now())}@example.com`;
  const made = ok<{ customer: { id: string } }>(
    await sf('POST', '/customer/register', { email, password: PASSWORD, channel: bam.id }),
  );
  const requested = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .find((data) => data['customer_id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('POST', '/customer/confirm-account', { token: requested?.['token'] }),
  );
  return confirmed.tokens.token;
}

async function cataloguePromotion(percent: number): Promise<string> {
  const made = ok<{ id: string }>(
    await post('/promotion', {
      name: uniqueName('Promo'),
      type: 'catalogue',
      rules: [
        {
          reward_type: 'item_discount',
          reward_value_type: 'percentage',
          reward_value: percent,
          catalogue_predicate: { field: 'category', op: 'in', value: [category] },
          channels: [{ channel_id: bam.id }],
        },
      ],
    }),
    201,
  );
  ok(await post(`/promotion/${made.id}/activate`, {}));
  return made.id;
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'price-storefront',
    priceLists: { audienceHistory: history },
  });
  bam = await app.seedChannel('BA', 'BAM');
  await app.inEnvironment(() =>
    db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, bam.uuid)),
  );
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'customers:read',
    'customers:write',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'price_lists:read',
    'price_lists:write',
  ]);
  pk = await publishable();
  productType = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
  category = ok<{ id: string }>(await post('/category', { name: uniqueName('Shop') }), 201).id;
}, 180_000);
afterAll(() => app.stop());

describe('storefront_price.for_variants', () => {
  it('prices a guest from a list open to everyone, with its label, and the channel price otherwise', async () => {
    const listed = await product('100.00');
    const plain = await product('50.00');
    await priceList({ storefront_label: 'Club price' }, [
      { variant_id: listed, price_amount: '80.00' },
    ]);
    const [a, b] = await prices([listed, plain]);
    expect(a).toMatchObject({
      variant_id: listed,
      source: 'list',
      label: 'Club price',
      promotion_name: null,
      is_estimate: true,
    });
    expect(a?.price.display).toBe('80.00');
    expect(a?.price.currency).toBe('BAM');
    expect(a?.base_price.display).toBe('80.00');
    // compare_at_mode base_price: the channel price is struck through.
    expect(a?.compare_at?.display).toBe('100.00');
    expect(b).toMatchObject({
      variant_id: plain,
      source: 'channel',
      label: null,
      compare_at: null,
    });
    expect(b?.price.display).toBe('50.00');
  });

  it('leaves out variants not shown in the channel and refuses nothing', async () => {
    const hidden = await product('30.00', false);
    expect(await prices([hidden, 'var_unknown'])).toEqual([]);
  });

  it('gives a guest the channel price for a logged-in list; the shopper gets the list (AC-F12-21)', async () => {
    const variant = await product('40.00');
    await priceList({}, [{ variant_id: variant, price_amount: '30.00' }], 'logged_in');
    const [guest] = await prices([variant]);
    expect(guest?.source).toBe('channel');
    expect(guest?.price.display).toBe('40.00');
    const token = await shopper();
    const [member] = await prices([variant], {}, token);
    expect(member?.source).toBe('list');
    expect(member?.price.display).toBe('30.00');
  });

  it('applies promotion_policy with the catalogue promotion (AC-F12-20)', async () => {
    const exclusive = await product('100.00');
    const bestTie = await product('100.00');
    const bestWins = await product('100.00');
    const stacked = await product('100.00');
    const plain = await product('100.00');
    await priceList({ promotion_policy: 'exclusive', priority: 1 }, [
      { variant_id: exclusive, price_amount: '80.00' },
    ]);
    await priceList({ promotion_policy: 'best_of', priority: 2 }, [
      { variant_id: bestTie, price_amount: '80.00' },
      { variant_id: bestWins, price_amount: '76.00' },
    ]);
    await priceList({ promotion_policy: 'stack', priority: 3 }, [
      { variant_id: stacked, price_amount: '80.00' },
    ]);
    const promo = await cataloguePromotion(20);
    const result = await prices([exclusive, bestTie, bestWins, stacked, plain]);
    const by = new Map(result.map((item) => [item.variant_id, item]));
    // exclusive: no promotion on the list price.
    expect(by.get(exclusive)).toMatchObject({ source: 'list', promotion_name: null });
    expect(by.get(exclusive)?.price.display).toBe('80.00');
    // best_of: 80.00 against 100 × 0.8 = 80.00 → the list (a tie keeps the list).
    expect(by.get(bestTie)).toMatchObject({ source: 'list', promotion_name: null });
    expect(by.get(bestTie)?.price.display).toBe('80.00');
    // best_of: 76.00 beats 80.00 → the list.
    expect(by.get(bestWins)?.price.display).toBe('76.00');
    // stack: F13 `exclude_price_list_items` defaults to true, so the promotion stays off.
    expect(by.get(stacked)?.price.display).toBe('80.00');
    // Without a list: the promoted channel price.
    expect(by.get(plain)).toMatchObject({ source: 'channel' });
    expect(by.get(plain)?.price.display).toBe('80.00');
    expect(by.get(plain)?.promotion_name).not.toBeNull();
    expect(by.get(plain)?.compare_at?.display).toBe('100.00');
    ok(await post(`/promotion/${promo}/end`, {}));
  });

  it('best_of gives the promoted channel price when it is cheaper (AC-F12-20)', async () => {
    const variant = await product('100.00');
    await priceList({ promotion_policy: 'best_of', priority: 4 }, [
      { variant_id: variant, price_amount: '80.00' },
    ]);
    const promo = await cataloguePromotion(25);
    const [item] = await prices([variant]);
    expect(item).toMatchObject({ source: 'channel', label: null });
    expect(item?.price.display).toBe('75.00');
    expect(item?.base_price.display).toBe('100.00');
    expect(item?.promotion_name).not.toBeNull();
    ok(await post(`/promotion/${promo}/end`, {}));
  });

  it('reports tiers and the next cheaper tier at a quantity', async () => {
    const variant = await product('10.00');
    await priceList({ priority: 5 }, [
      { variant_id: variant, min_quantity: 1, price_amount: '10.00' },
      { variant_id: variant, min_quantity: 10, price_amount: '8.50' },
      { variant_id: variant, min_quantity: 50, price_amount: '7.90' },
    ]);
    const [twelve] = await prices([variant], { quantity: 12 });
    expect(twelve?.price.display).toBe('8.50');
    expect(twelve?.tiers_available).toBe(true);
    expect(twelve?.next_tier?.min_quantity).toBe(50);
    expect(twelve?.next_tier?.unit_price.display).toBe('7.90');
  });
});

describe('storefront_price.tiers', () => {
  it('lists the tiers with savings against the channel price', async () => {
    const variant = await product('10.00');
    await priceList({ priority: 6 }, [
      { variant_id: variant, min_quantity: 1, price_amount: '10.00' },
      { variant_id: variant, min_quantity: 10, price_amount: '8.50' },
      { variant_id: variant, min_quantity: 50, price_amount: '7.90' },
    ]);
    const tiers = ok<{
      items: { min_quantity: number; unit_price: Amount; savings_percent: string }[];
    }>(await sf('GET', `/price/tiers/${variant}?channel=${bam.id}`));
    expect(
      tiers.items.map((tier) => [tier.min_quantity, tier.unit_price.display, tier.savings_percent]),
    ).toEqual([
      [1, '10.00', '0.00'],
      [10, '8.50', '15.00'],
      [50, '7.90', '21.00'],
    ]);
  });

  it('is empty for a guest when the only list is for signed-in shoppers', async () => {
    const variant = await product('10.00');
    await priceList(
      {},
      [{ variant_id: variant, min_quantity: 5, price_amount: '9.00' }],
      'logged_in',
    );
    const tiers = ok<{ items: unknown[] }>(
      await sf('GET', `/price/tiers/${variant}?channel=${bam.id}`),
    );
    expect(tiers.items).toEqual([]);
  });

  it('is NOT_FOUND for a variant the channel does not show', async () => {
    const hidden = await product('10.00', false);
    const result = await sf('GET', `/price/tiers/${hidden}?channel=${bam.id}`);
    expect(result.status).toBe(404);
    expect(errorOf(result)?.code).toBe('NOT_FOUND');
  });
});

describe('Omnibus for consumer-facing lists (§8.11)', () => {
  it('records list prices per audience when the list goes live, changes and ends', async () => {
    const variant = await product('100.00');
    const b2b = await priceList({ priority: -5 }, [{ variant_id: variant, price_amount: '70.00' }]);
    const list = await priceList({ is_consumer_facing: true, priority: 7 }, [
      { variant_id: variant, price_amount: '90.00' },
    ]);
    const ofList = (id: string) =>
      history.rows.filter(
        (row) =>
          row.source_ref === decodeList(id) &&
          row.channel_id === bam.uuid &&
          row.variant_id === decodeVariant(variant),
      );
    // Activation (with entries added after) recorded the 90.00.
    expect(ofList(list).at(-1)).toMatchObject({ amount: '90.00', currency: 'BAM' });
    // A B2B list records nothing.
    expect(ofList(b2b)).toEqual([]);
    ok(
      await post(`/price-list/${list}/entries`, {
        items: [{ variant_id: variant, price_amount: '85.00' }],
      }),
    );
    expect(ofList(list).at(-1)?.amount).toBe('85.00');
    // The storefront shows the audience's prior price for list-priced units.
    history.priors.set(`${decodeList(list)}:${decodeVariant(variant)}`, '95.00');
    const [item] = await prices([variant]);
    expect(item?.price.display).toBe('85.00');
    expect(item?.prior_price?.display).toBe('95.00');
    ok(await post(`/price-list/${list}/deactivate`, {}));
    expect(ofList(list).at(-1)?.amount).toBeNull();
  });
});

function decodeId(prefix: string, id: string): string {
  const raw = decodePublicId(prefix, id);
  if (raw === undefined) throw new Error(`not a ${prefix} id: ${id}`);
  return raw;
}
const decodeList = (id: string) => decodeId('prl', id);
const decodeVariant = (id: string) => decodeId('var', id);
