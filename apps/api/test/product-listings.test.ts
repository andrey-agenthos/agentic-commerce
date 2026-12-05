import { encodePublicId } from '@commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productVisibilityScheduler } from '../src/products/scheduler.js';
import {
  errorOf,
  errorsOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';
import { randomUUID } from 'node:crypto';
const sk = (base: string) => uniqueName(base).replace(' ', '-');

/**
 * F07.3: channel listings of products and variants: visibility and its events, the scheduler,
 * purchasability, currency and price rules, cost and channel permissions, price caches.
 */

const BASE = [
  'products:read',
  'products:write',
  'products:publish',
  'products:delete',
  'product_types:read',
  'product_types:write',
  'attributes:read',
  'attributes:write',
];

type Listing = {
  id: string;
  channel: string;
  is_published: boolean;
  is_visible: boolean;
  availability: string;
  price_min: string | null;
  price_max: string | null;
  discounted_price_min: string | null;
  is_on_sale: boolean;
  currency: string;
};
type VariantListing = {
  channel: string;
  price: string | null;
  compare_at: string | null;
  cost?: string | null;
  purchasable: boolean;
  unpurchasable_reason: string | null;
  effective_price: string | null;
};
type VariantBody = { id: string; channel_listings: VariantListing[] };
type ProductBody = {
  id: string;
  status: string;
  first_published_at: string | null;
  channel_listings: Listing[];
  variants: VariantBody[];
  warnings?: { code: string; field?: string }[];
};

let app: CatalogApp;
let clock = new Date();
let writer: string;
let noCost: string;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let eur: { uuid: string; id: string };
let restricted: string;
let typeId: string;

const category = () => encodePublicId('cat', randomUUID());
const minutes = (n: number) => new Date(clock.getTime() + n * 60_000).toISOString();

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'listings', products: { now: () => clock } });
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'PLN');
  eur = await app.seedChannel('EU', 'EUR');
  writer = await app.seedKey([...BASE, 'products:read_cost']);
  noCost = await app.seedKey(BASE);
  restricted = await app.seedKey([...BASE, 'products:read_cost'], [pl.uuid]);
  const made = await app.call(writer, 'POST', '/product-type', {
    name: uniqueName('Type'),
    has_variants: true,
  });
  typeId = made.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

const call = (
  token: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: Json,
) => app.call(token, method, url, body);
const post = (url: string, body: Json, token = writer) => call(token, 'POST', url, body);
const patch = (url: string, body: Json, token = writer) => call(token, 'PATCH', url, body);

async function product(extra: Json = {}): Promise<ProductBody> {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: category(),
    variants: [{ sku: sk('SKU') }],
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as ProductBody;
}
const get = async (id: string, token = writer) =>
  (await call(token, 'GET', `/product/${id}`)).body as unknown as ProductBody;

async function listIn(id: string, channel: string, extra: Json = {}) {
  const result = await post(`/product/${id}/update-channel-listings`, {
    add_or_update: [{ channel, ...extra }],
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as ProductBody;
}
async function price(variant: string, channel: string, extra: Json = {}) {
  const result = await post(`/variant/${variant}/update-channel-listings`, {
    add_or_update: [{ channel, price: '10.00', ...extra }],
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as VariantBody & { warnings: { code: string }[] };
}
const eventsFor = async (type: string, productId: string) =>
  (await app.eventsOf(type)).filter((event) => {
    const data = event.data as { id?: string; product?: { id: string } };
    return data.id === productId || data.product?.id === productId;
  });

describe('product listings and visibility', () => {
  it('creates a product with its listing, prices and visibility in one call (AC-F07-01)', async () => {
    const made = await post('/product', {
      product_type: typeId,
      name: uniqueName('Tee'),
      primary_category: category(),
      status: 'active',
      channel_listings: [
        {
          channel: pl.id,
          is_published: true,
          available_for_purchase_at: minutes(-1),
        },
      ],
      variants: [
        {
          sku: sk('A'),
          channel_listings: [{ channel: pl.id, price: '79.00', cost: '21.50' }],
        },
        { sku: sk('B'), channel_listings: [{ channel: pl.id, price: '99.50' }] },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const body = made.body as unknown as ProductBody;
    expect(body.channel_listings).toHaveLength(1);
    expect(body.channel_listings[0]).toMatchObject({
      is_visible: true,
      availability: 'available',
      price_min: '79.00',
      price_max: '99.50',
      currency: 'PLN',
    });
    expect(body.first_published_at).toEqual(expect.any(String));
    expect(body.variants[0]?.channel_listings[0]).toMatchObject({
      price: '79.00',
      cost: '21.50',
      purchasable: true,
      unpurchasable_reason: null,
    });
    const published = await eventsFor('product.published', body.id);
    expect(published).toHaveLength(1);
    expect((published[0]?.data as { channel_id: string }).channel_id).toBe(pl.id);
  });

  it('is visible only for an active, published product (BR-F07-11, 13)', async () => {
    const item = await product();
    const listed = await listIn(item.id, pl.id, { is_published: true });
    expect(listed.channel_listings[0]).toMatchObject({ is_published: true, is_visible: false });
    expect(await eventsFor('product.published', item.id)).toHaveLength(0);

    const activated = await post(`/product/${item.id}/activate`, {});
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);
    expect((activated.body as unknown as ProductBody).channel_listings[0]?.is_visible).toBe(true);
    expect(await eventsFor('product.published', item.id)).toHaveLength(1);

    // Activating again changes nothing: exactly one event per transition.
    await post(`/product/${item.id}/activate`, {});
    expect(await eventsFor('product.published', item.id)).toHaveLength(1);

    await post(`/product/${item.id}/archive`, {});
    expect((await get(item.id)).channel_listings[0]?.is_visible).toBe(false);
    expect(await eventsFor('product.unpublished', item.id)).toHaveLength(1);
    // Listings stay for a later restore (BR-F07-14).
    expect((await get(item.id)).channel_listings).toHaveLength(1);
    await post(`/product/${item.id}/unarchive`, {});
    expect((await get(item.id)).channel_listings[0]?.is_visible).toBe(false);
  });

  it('unpublishes on delete (BR-F07-13)', async () => {
    const item = await product({ status: 'active' });
    await listIn(item.id, pl.id, { is_published: true });
    expect(await eventsFor('product.published', item.id)).toHaveLength(1);
    await call(writer, 'DELETE', `/product/${item.id}`, {});
    const events = await eventsFor('product.unpublished', item.id);
    expect(events).toHaveLength(1);
    expect((events[0]?.data as { cause: string }).cause).toBe('delete');
  });

  it('flips at the scheduled times and emits once each (AC-F07-07, 08)', async () => {
    const item = await product({ status: 'active' });
    await listIn(item.id, pl.id, {
      is_published: true,
      published_at: minutes(60),
      unpublish_at: minutes(180),
    });
    const scheduler = productVisibilityScheduler({ now: () => clock });
    expect((await get(item.id)).channel_listings[0]).toMatchObject({
      is_visible: false,
      availability: 'scheduled',
    });
    await scheduler.tick();
    expect(await eventsFor('product.published', item.id)).toHaveLength(0);

    clock = new Date(clock.getTime() + 61 * 60_000);
    await scheduler.tick();
    await scheduler.tick();
    const published = await eventsFor('product.published', item.id);
    expect(published).toHaveLength(1);
    expect((published[0]?.data as { cause: string }).cause).toBe('schedule');
    expect((await get(item.id)).channel_listings[0]?.is_visible).toBe(true);

    clock = new Date(clock.getTime() + 120 * 60_000);
    await scheduler.tick();
    const gone = await eventsFor('product.unpublished', item.id);
    expect(gone).toHaveLength(1);
    expect((gone[0]?.data as { cause: string }).cause).toBe('schedule');
    expect((await get(item.id)).channel_listings[0]).toMatchObject({
      is_visible: false,
      availability: 'expired',
    });
  });

  it('refuses an unpublish time before the publish time (BR-F07-17)', async () => {
    const item = await product();
    const refused = await post(`/product/${item.id}/update-channel-listings`, {
      add_or_update: [
        {
          channel: pl.id,
          is_published: true,
          published_at: minutes(120),
          unpublish_at: minutes(60),
        },
      ],
    });
    expect(errorOf(refused)).toMatchObject({
      code: 'INVALID',
      field: 'add_or_update[0].unpublish_at',
    });
  });

  it('runs the publish gate when publishing and needs products:publish (BR-F07-12)', async () => {
    const noGate = await post('/product', { product_type: typeId, name: uniqueName('No cat') });
    const body = noGate.body as unknown as ProductBody;
    const refused = await post(`/product/${body.id}/update-channel-listings`, {
      add_or_update: [{ channel: pl.id, is_published: true }],
    });
    expect(errorOf(refused)?.code).toBe('PRIMARY_CATEGORY_REQUIRED');
    const writerOnly = await app.seedKey(['products:read', 'products:write']);
    const forbidden = await post(
      `/product/${body.id}/update-channel-listings`,
      { add_or_update: [{ channel: pl.id, is_published: true }] },
      writerOnly,
    );
    expect(forbidden.status).toBe(403);
    // Without publish fields a writer may list the product (hidden).
    const hidden = await post(
      `/product/${body.id}/update-channel-listings`,
      { add_or_update: [{ channel: pl.id, visible_in_listings: false }] },
      writerOnly,
    );
    expect(hidden.status).toBe(200);
  });

  it('removes a channel only with its priced variant listings confirmed (BR-F07-16)', async () => {
    const item = await product();
    await listIn(item.id, pl.id);
    const variant = item.variants[0] as VariantBody;
    await price(variant.id, pl.id);
    const refused = await post(`/product/${item.id}/update-channel-listings`, {
      remove_channels: [pl.id],
    });
    expect(errorOf(refused)?.code).toBe('DEPENDENCY');
    const removed = await post(`/product/${item.id}/update-channel-listings`, {
      remove_channels: [pl.id],
      remove_variant_listings: true,
    });
    expect(removed.status).toBe(200);
    expect((removed.body as unknown as ProductBody).channel_listings).toHaveLength(0);
    expect((await get(item.id)).variants[0]?.channel_listings).toHaveLength(0);
  });
});

describe('variant listings', () => {
  it('needs the product in the channel (BR-F07-16)', async () => {
    const item = await product();
    const refused = await post(
      `/variant/${item.variants[0]?.id as string}/update-channel-listings`,
      {
        add_or_update: [{ channel: pl.id, price: '5.00' }],
      },
    );
    expect(errorOf(refused)).toMatchObject({
      code: 'PRODUCT_NOT_IN_CHANNEL',
      field: 'add_or_update[0].channel',
    });
  });

  it('refuses a currency other than the channel one and too many decimals (AC-F07-11, 12)', async () => {
    const item = await product();
    await listIn(item.id, pl.id);
    const variant = item.variants[0] as VariantBody;
    const mismatch = await patch(`/variant/${variant.id}`, {
      channel_listings: [{ channel: pl.id, price: '10.00', currency: 'EUR' }],
    });
    expect(errorOf(mismatch)).toMatchObject({
      code: 'CURRENCY_MISMATCH',
      field: 'channel_listings[0].currency',
    });
    const precise = await patch(`/variant/${variant.id}`, {
      channel_listings: [{ channel: pl.id, price: '19.999' }],
    });
    expect(precise.status).toBe(422);
    expect(errorOf(precise)).toMatchObject({ code: 'INVALID', field: 'channel_listings[0].price' });
    const fine = await patch(`/variant/${variant.id}`, {
      channel_listings: [{ channel: pl.id, price: '19.99', currency: 'PLN' }],
    });
    expect(fine.status, JSON.stringify(fine.body)).toBe(200);
  });

  it('keeps cost to the permission (AC-F07-13)', async () => {
    const item = await product();
    await listIn(item.id, pl.id);
    const variant = item.variants[0] as VariantBody;
    await price(variant.id, pl.id, { cost: '4.00' });
    const asReader = (await get(item.id, noCost)).variants[0]?.channel_listings[0];
    expect(asReader).toBeDefined();
    expect(asReader).not.toHaveProperty('cost');
    const asOwner = (await get(item.id)).variants[0]?.channel_listings[0];
    expect(asOwner?.cost).toBe('4.00');
    const denied = await post(
      `/variant/${variant.id}/update-channel-listings`,
      { add_or_update: [{ channel: pl.id, cost: '1.00' }] },
      noCost,
    );
    expect(denied.status).toBe(403);
    expect(errorOf(denied)).toMatchObject({
      code: 'PERMISSION_DENIED',
      field: 'add_or_update[0].cost',
    });
    // Events never carry it.
    const events = await app.eventsOf('variant.channel_listing.updated');
    expect(JSON.stringify(events.map((event) => event.data))).not.toContain('"cost"');
  });

  it('warns about a compare-at price that is not higher (AC-F07-45)', async () => {
    const item = await product();
    await listIn(item.id, pl.id);
    const variant = item.variants[0] as VariantBody;
    const saved = await price(variant.id, pl.id, { price: '50.00', compare_at: '50.00' });
    expect(saved.warnings.map((warning) => warning.code)).toContain('COMPARE_AT_NOT_HIGHER');
    const better = await price(variant.id, pl.id, { price: '50.00', compare_at: '60.00' });
    expect(better.warnings).toHaveLength(0);
    expect((await get(item.id)).channel_listings[0]?.is_on_sale).toBe(true);
  });

  it('explains why a variant cannot be bought (§8.1, AC-F07-09, 10)', async () => {
    const item = await post('/product', {
      product_type: typeId,
      name: uniqueName('Reasons'),
      primary_category: category(),
      status: 'active',
      channel_listings: [{ channel: pl.id, is_published: true }],
      variants: [{ sku: sk('R1') }, { sku: sk('R2') }],
    });
    const body = item.body as unknown as ProductBody;
    const [one, two] = body.variants as [VariantBody, VariantBody];
    await price(one.id, pl.id, { price: '12.00' });
    await price(two.id, pl.id, { price: null });
    let current = await get(body.id);
    // Visible but "coming soon": available_for_purchase_at is empty.
    expect(current.channel_listings[0]?.availability).toBe('coming_soon');
    expect(current.variants[0]?.channel_listings[0]).toMatchObject({
      purchasable: false,
      unpurchasable_reason: 'not_yet_available',
    });
    await listIn(body.id, pl.id, { available_for_purchase_at: minutes(-1) });
    current = await get(body.id);
    expect(current.variants[0]?.channel_listings[0]).toMatchObject({
      purchasable: true,
      unpurchasable_reason: null,
    });
    // No price: not purchasable and out of the price caches.
    expect(current.variants[1]?.channel_listings[0]).toMatchObject({
      purchasable: false,
      unpurchasable_reason: 'no_price',
    });
    expect(current.channel_listings[0]).toMatchObject({ price_min: '12.00', price_max: '12.00' });
    await price(one.id, pl.id, { is_available_for_purchase: false });
    current = await get(body.id);
    expect(current.variants[0]?.channel_listings[0]?.unpurchasable_reason).toBe('disabled');
    expect(current.channel_listings[0]?.price_min).toBeNull();
  });

  it('caches the price range of the channel and clamps a stale promotion price (BR-F07-36)', async () => {
    const item = await product({
      variants: [{ sku: sk('C1') }, { sku: sk('C2') }],
    });
    await listIn(item.id, pl.id);
    const [one, two] = item.variants as [VariantBody, VariantBody];
    await price(one.id, pl.id, { price: '30.00' });
    await price(two.id, pl.id, { price: '20.00' });
    expect((await get(item.id)).channel_listings[0]).toMatchObject({
      price_min: '20.00',
      price_max: '30.00',
      discounted_price_min: '20.00',
    });
    await call(writer, 'DELETE', `/variant/${two.id}`, {});
    expect((await get(item.id)).channel_listings[0]).toMatchObject({
      price_min: '30.00',
      price_max: '30.00',
    });
  });

  it('prices each channel in its own currency', async () => {
    const item = await product();
    await listIn(item.id, eur.id);
    const variant = item.variants[0] as VariantBody;
    const saved = await price(variant.id, eur.id, { price: '9.50', currency: 'EUR' });
    expect(saved.channel_listings[0]).toMatchObject({ currency: 'EUR', price: '9.50' });
    const wrong = await post(`/variant/${variant.id}/update-channel-listings`, {
      add_or_update: [{ channel: eur.id, price: '9.50', currency: 'PLN' }],
    });
    expect(errorOf(wrong)?.code).toBe('CURRENCY_MISMATCH');
  });

  it('lists every problem of a batch at once', async () => {
    const item = await product();
    await listIn(item.id, pl.id);
    const refused = await post(
      `/variant/${item.variants[0]?.id as string}/update-channel-listings`,
      {
        add_or_update: [
          { channel: pl.id, price: '1.234' },
          { channel: de.id, price: '1.00' },
          { channel: pl.id, price: '2.00', currency: 'USD' },
        ],
      },
    );
    const pairs = errorsOf(refused).map((item) => `${item.code}@${item.field}`);
    expect(pairs).toEqual(
      expect.arrayContaining([
        'INVALID@add_or_update[0].price',
        'PRODUCT_NOT_IN_CHANNEL@add_or_update[1].channel',
        'CURRENCY_MISMATCH@add_or_update[2].currency',
      ]),
    );
  });
});

describe('channel restriction (BR-F07-18)', () => {
  it('refuses a channel the key is not scoped to (AC-F07-39)', async () => {
    const item = await product();
    const allowed = await post(
      `/product/${item.id}/update-channel-listings`,
      { add_or_update: [{ channel: pl.id }] },
      restricted,
    );
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    const refused = await post(
      `/product/${item.id}/update-channel-listings`,
      { add_or_update: [{ channel: pl.id }, { channel: de.id }] },
      restricted,
    );
    expect(refused.status).toBe(403);
    expect(errorOf(refused)).toMatchObject({
      code: 'PERMISSION_DENIED',
      field: 'add_or_update[1].channel',
    });
    const viaUpdate = await patch(
      `/product/${item.id}`,
      { channel_listings: [{ channel: de.id }] },
      restricted,
    );
    expect(errorOf(viaUpdate)).toMatchObject({ field: 'channel_listings[0].channel' });
  });
});
