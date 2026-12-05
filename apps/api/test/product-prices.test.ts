import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { and, asc, db, eq, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '../src/products/listings.js';
import { productPricing } from '../src/products/pricing.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F07.4: the price ledger, the EU Omnibus reduction period and prior price, `variant.price_changed`,
 * the discounted-price operation F13 calls and the clamp of a stale promotion price.
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'products:publish',
  'product_types:read',
  'product_types:write',
  'attributes:read',
  'attributes:write',
];
const DAY = 86_400_000;

type Listing = {
  price: string | null;
  compare_at: string | null;
  discounted_price: string | null;
  effective_price: string | null;
  prior_price: string | null;
  reduction_started_at: string | null;
};
type ProductBody = {
  id: string;
  variants: { id: string; channel_listings: Listing[] }[];
  channel_listings: { price_min: string | null; discounted_price_min: string | null }[];
};

let app: CatalogApp;
let clock = new Date();
let key: string;
let pl: { uuid: string; id: string };
let typeId: string;
const pricing = productPricing({ now: () => clock });

const daysAgo = (days: number) => new Date(clock.getTime() - days * DAY);
let sequence = 0;
const sku = (base: string) => `${base}-${String((sequence += 1))}`;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'prices', products: { now: () => clock } });
  pl = await app.seedChannel('PL', 'PLN');
  key = await app.seedKey(PERMISSIONS);
  const made = await app.call(key, 'POST', '/product-type', {
    name: uniqueName('Type'),
    has_variants: true,
  });
  typeId = made.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

const post = (url: string, body: Json) => app.call(key, 'POST', url, body);

async function product(): Promise<ProductBody> {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: sku('P') }],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const body = made.body as unknown as ProductBody;
  const listed = await post(`/product/${body.id}/update-channel-listings`, {
    add_or_update: [{ channel: pl.id }],
  });
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  return body;
}

async function setPrice(variant: string, extra: Json) {
  const result = await post(`/variant/${variant}/update-channel-listings`, {
    add_or_update: [{ channel: pl.id, ...extra }],
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as {
    channel_listings: Listing[];
    warnings: { code: string }[];
  };
}

const rawVariant = (variant: string) => decodePublicId('var', variant) as string;

/** What F13 does: write the promotion price of a listing, as the system. */
const discount = (variant: string, price: string | null, promotion = randomUUID()) =>
  app.inEnvironment(() =>
    pricing.setDiscountedPrices(systemContext(randomUUID()), [
      {
        variant_id: rawVariant(variant),
        channel_id: pl.uuid,
        discounted_price: price,
        promotion_id: promotion,
      },
    ]),
  );

const listing = async (item: ProductBody): Promise<Listing> => {
  const result = await app.call(key, 'GET', `/product/${item.id}`);
  const body = result.body as unknown as ProductBody;
  return body.variants[0]?.channel_listings[0] as Listing;
};

const history = (variant: string, kind: 'price' | 'discounted_price' | 'compare_at') =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.variantPriceHistory)
      .where(
        and(
          eq(schema.variantPriceHistory.variant_id, rawVariant(variant)),
          eq(schema.variantPriceHistory.price_kind, kind),
        ),
      )
      .orderBy(asc(schema.variantPriceHistory.valid_from)),
  );

const byTime = <T extends { id: string; occurred_at: Date }>(events: T[]) =>
  [...events].sort(
    (a, b) => a.occurred_at.getTime() - b.occurred_at.getTime() || a.id.localeCompare(b.id),
  );
const priceEvents = async (variant: string) =>
  byTime(await app.eventsOf('variant.price_changed')).filter(
    (event) => (event.data as { variant_id: string }).variant_id === variant,
  );
const tick = () => {
  clock = new Date(clock.getTime() + 1000);
};

/** A variant priced 100.00 for 40 days and 120.00 for the last 10 (AC-F07-14). */
async function pricedFor50Days(): Promise<{ item: ProductBody; variant: string }> {
  const item = await product();
  const variant = item.variants[0]?.id as string;
  const now = clock;
  clock = daysAgo(50);
  await setPrice(variant, { price: '100.00' });
  clock = new Date(now.getTime() - 10 * DAY);
  await setPrice(variant, { price: '120.00' });
  clock = now;
  return { item, variant };
}

describe('price history (BR-F07-34)', () => {
  it('writes a row for every price write and ends the previous row of the kind (AC-F07-18)', async () => {
    const { variant } = await pricedFor50Days();
    const rows = await history(variant, 'price');
    expect(rows.map((row) => [row.amount, row.previous_amount, row.source])).toEqual([
      ['100.0000', null, 'api'],
      ['120.0000', '100.0000', 'api'],
    ]);
    expect(rows[0]?.valid_to?.getTime()).toBe(rows[1]?.valid_from.getTime());
    expect(rows[1]?.valid_to).toBeNull();
    expect(rows[1]).toMatchObject({ effective_amount: '120.0000', currency: 'PLN' });

    await setPrice(variant, { compare_at: '150.00' });
    const compare = await history(variant, 'compare_at');
    expect(compare).toHaveLength(1);
    expect(compare[0]).toMatchObject({ amount: '150.0000', effective_amount: '120.0000' });
    // An unchanged price writes nothing.
    await setPrice(variant, { price: '120.00' });
    expect(await history(variant, 'price')).toHaveLength(2);
  });

  it('records the removal of a listing and emits the price change', async () => {
    const item = await product();
    const variant = item.variants[0]?.id as string;
    await setPrice(variant, { price: '15.00' });
    const removed = await post(`/variant/${variant}/update-channel-listings`, {
      remove_channels: [pl.id],
    });
    expect(removed.status).toBe(200);
    const rows = await history(variant, 'price');
    expect(rows.map((row) => row.amount)).toEqual(['15.0000', null]);
    const events = await priceEvents(variant);
    expect(events.at(-1)?.data).toMatchObject({
      old_effective_price: '15.00',
      new_effective_price: null,
      purchasable: false,
    });
  });
});

describe('the reduction period and the prior price (§8.6)', () => {
  it('starts a reduction at the lowest price of the last 30 days (AC-F07-14)', async () => {
    const { variant, item } = await pricedFor50Days();
    const result = await discount(variant, '90.00', randomUUID());
    expect(result).toMatchObject([{ outcome: 'changed', clamped: false }]);

    const current = await listing(item);
    expect(current).toMatchObject({
      price: '120.00',
      discounted_price: '90.00',
      effective_price: '90.00',
      prior_price: '100.00',
    });
    expect(current.reduction_started_at).toBe(clock.toISOString());

    const events = await priceEvents(variant);
    expect(events.at(-1)?.data).toMatchObject({
      old_price: '120.00',
      new_price: '120.00',
      old_effective_price: '120.00',
      new_effective_price: '90.00',
      prior_price: '100.00',
      change_percent: '-25.00',
      cause: 'promotion',
      purchasable: true,
    });
    const discounted = await history(variant, 'discounted_price');
    expect(discounted[0]).toMatchObject({ amount: '90.0000', source: 'promotion' });
    expect((await listing(item)).prior_price).toBe('100.00');
    // The product's price caches follow the promotion.
    const stored = await app.call(key, 'GET', `/product/${item.id}`);
    expect((stored.body as unknown as ProductBody).channel_listings[0]).toMatchObject({
      discounted_price_min: '90.00',
    });
  });

  it('keeps the reduction when the promotion price is lowered further (AC-F07-15)', async () => {
    const { variant, item } = await pricedFor50Days();
    await discount(variant, '90.00');
    const first = await listing(item);
    tick();
    await discount(variant, '70.00');
    const second = await listing(item);
    expect(second.reduction_started_at).toBe(first.reduction_started_at);
    expect(second.prior_price).toBe('100.00');
    expect((await priceEvents(variant)).at(-1)?.data).toMatchObject({
      old_effective_price: '90.00',
      new_effective_price: '70.00',
    });
  });

  it('ends the reduction with the promotion (AC-F07-16)', async () => {
    const { variant, item } = await pricedFor50Days();
    await discount(variant, '90.00');
    tick();
    await discount(variant, null);
    expect(await listing(item)).toMatchObject({
      discounted_price: null,
      reduction_started_at: null,
      prior_price: null,
    });
    expect((await priceEvents(variant)).at(-1)?.data).toMatchObject({
      old_effective_price: '90.00',
      new_effective_price: '120.00',
    });
  });

  it('counts a compare-at price above the effective price as a reduction', async () => {
    const item = await product();
    const variant = item.variants[0]?.id as string;
    await setPrice(variant, { price: '79.00', compare_at: '99.00' });
    const current = await listing(item);
    expect(current.reduction_started_at).toBe(clock.toISOString());
    // A new product has no history to look back on.
    expect(current.prior_price).toBeNull();
    await setPrice(variant, { compare_at: null });
    expect(await listing(item)).toMatchObject({ reduction_started_at: null, prior_price: null });
  });

  it('warns when the compare-at price is above the prior price (BR-F07-37)', async () => {
    const { variant } = await pricedFor50Days();
    await discount(variant, '90.00');
    const saved = await setPrice(variant, { compare_at: '150.00' });
    expect(saved.warnings.map((warning) => warning.code)).toContain(
      'OMNIBUS_COMPARE_AT_ABOVE_PRIOR',
    );
    const fine = await setPrice(variant, { compare_at: '100.00' });
    expect(fine.warnings.map((warning) => warning.code)).not.toContain(
      'OMNIBUS_COMPARE_AT_ABOVE_PRIOR',
    );
  });
});

describe('the promotion price (BR-F07-36)', () => {
  it('clears a promotion price a lower base price would exceed (AC-F07-17)', async () => {
    const item = await product();
    const variant = item.variants[0]?.id as string;
    await setPrice(variant, { price: '100.00' });
    await discount(variant, '85.00');
    tick();
    const dirtyBefore = (await app.eventsOf('catalog.pricing_dirty')).length;

    const lowered = await setPrice(variant, { price: '80.00' });
    expect(lowered.channel_listings[0]).toMatchObject({
      price: '80.00',
      discounted_price: null,
      effective_price: '80.00',
    });
    const dirty = byTime(await app.eventsOf('catalog.pricing_dirty'));
    expect(dirty).toHaveLength(dirtyBefore + 1);
    expect(dirty.at(-1)?.data).toMatchObject({
      variant_id: variant,
      channel_id: pl.id,
    });
    const discounted = await history(variant, 'discounted_price');
    expect(discounted.map((row) => [row.amount, row.source])).toEqual([
      ['85.0000', 'promotion'],
      [null, 'system'],
    ]);
    // One event for the whole change: base 100 → 80, effective 85 → 80.
    expect((await priceEvents(variant)).at(-1)?.data).toMatchObject({
      old_price: '100.00',
      new_price: '80.00',
      old_effective_price: '85.00',
      new_effective_price: '80.00',
      cause: 'api',
    });
  });

  it('refuses a promotion price that is not below the base price', async () => {
    const item = await product();
    const variant = item.variants[0]?.id as string;
    await setPrice(variant, { price: '50.00' });
    expect(await discount(variant, '50.00')).toMatchObject([
      { outcome: 'unchanged', clamped: true },
    ]);
    expect((await listing(item)).discounted_price).toBeNull();
    expect(await discount(variant, '40.00')).toMatchObject([{ outcome: 'changed' }]);
    expect(await discount(variant, '40.00')).toMatchObject([{ outcome: 'unchanged' }]);
    expect(await discount(variant, '60.00')).toMatchObject([{ outcome: 'changed', clamped: true }]);
    expect((await listing(item)).discounted_price).toBeNull();
  });

  it('skips listings that do not exist', async () => {
    const item = await product();
    const variant = item.variants[0]?.id as string;
    expect(await discount(variant, '1.00')).toMatchObject([{ outcome: 'not_found' }]);
  });

  it('takes at most 1 000 rows', async () => {
    const rows = Array.from({ length: 1001 }, () => ({
      variant_id: randomUUID(),
      channel_id: pl.uuid,
      discounted_price: null,
      promotion_id: null,
    }));
    await expect(
      app.inEnvironment(() => pricing.setDiscountedPrices(systemContext('r'), rows)),
    ).rejects.toThrow(RangeError);
  });

  it('does not take the promotion price in a public input', async () => {
    const item = await product();
    const variant = item.variants[0]?.id as string;
    const result = await post(`/variant/${variant}/update-channel-listings`, {
      add_or_update: [{ channel: pl.id, price: '10.00', discounted_price: '5.00' }],
    });
    expect(result.status).toBe(422);
  });
});
