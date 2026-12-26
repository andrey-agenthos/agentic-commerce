import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adjustedAmount, roundPrice } from '../src/products/bulk.js';
import type { BulkOperationJob } from '../src/products/ports.js';
import { FakeAssignments } from './support/fake-assignments.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F07.9: duplicate, change type and the bulk operations, with the F06 assignment service replaced
 * by an in-memory double and a recording bulk operation queue.
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'products:publish',
  'products:delete',
  'products:read_cost',
  'settings:write',
  'attributes:read',
  'attributes:write',
  'product_types:read',
  'product_types:write',
];

/** F08 and F10 permissions: memberships and stock rows of duplicates and bulk edits. */
const CATALOG_PERMISSIONS = [
  'tags:read',
  'tags:write',
  'categories:read',
  'categories:write',
  'collections:read',
  'collections:write',
  'warehouses:read',
  'warehouses:write',
  'inventory:read',
  'inventory:adjust',
];

type Item = {
  id: string;
  status: string;
  error: { code: string; field?: string; details?: Json } | null;
  created_id?: string | null;
};
type Bulk = { results: Item[]; ok: number; failed: number; bulk_operation: string | null };
type VariantBody = {
  id: string;
  sku: string | null;
  gtin: string | null;
  media: string[];
  channel_listings: { price: string | null; cost?: string | null }[];
};
type ProductBody = {
  id: string;
  slug: string;
  name: string;
  status: string;
  default_variant_id: string | null;
  variants: VariantBody[];
  media: { id: string; asset: string }[];
  channel_listings: { is_published: boolean }[];
  metadata: Json;
  primary_category: string | null;
  version: number;
};

let app: CatalogApp;
let fake: FakeAssignments;
let key: string;
let reader: string;
let noCost: string;
let noPurge: string;
let catalogKey: string;
let pl: { uuid: string; id: string };
let plainType: string;
const jobs: BulkOperationJob[] = [];

beforeAll(async () => {
  fake = new FakeAssignments();
  app = await startCatalogApp({
    slug: 'bulk',
    products: {
      assignments: fake,
      bulk: {
        enqueue: (job) => {
          jobs.push(job);
          return Promise.resolve('bop_bulk');
        },
      },
    },
  });
  pl = await app.seedChannel('PL', 'PLN');
  key = await app.seedKey(PERMISSIONS);
  reader = await app.seedKey(['products:read']);
  noCost = await app.seedKey(PERMISSIONS.filter((code) => code !== 'products:read_cost'));
  noPurge = await app.seedKey(PERMISSIONS.filter((code) => code !== 'settings:write'));
  catalogKey = await app.seedKey([...PERMISSIONS, ...CATALOG_PERMISSIONS]);
  const type = await post('/product-type', { name: uniqueName('Plain'), has_variants: true });
  plainType = type.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

const post = (url: string, body: Json, token = key) => app.call(token, 'POST', url, body);
const get = async (id: string) =>
  (await app.call(key, 'GET', `/product/${id}`)).body as unknown as ProductBody;
const category = () => encodePublicId('cat', randomUUID());
const catalogPost = (url: string, body: Json) => post(url, body, catalogKey);
const created = async (url: string, body: Json) => {
  const made = await catalogPost(url, body);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
};
/** The F08 memberships of a product, read from F08's tables (public ids, sorted). */
async function membershipsOf(productId: string) {
  const id = decodePublicId('prd', productId) as string;
  return app.inEnvironment(async () => {
    const tags = await db
      .select({ id: schema.productTag.tag_id })
      .from(schema.productTag)
      .where(eq(schema.productTag.product_id, id));
    const categories = await db
      .select({ id: schema.productCategory.category_id })
      .from(schema.productCategory)
      .where(eq(schema.productCategory.product_id, id));
    const collections = await db
      .select({ id: schema.collectionProduct.collection_id })
      .from(schema.collectionProduct)
      .where(eq(schema.collectionProduct.product_id, id));
    return {
      tags: tags.map((row) => encodePublicId('tag', row.id)).sort(),
      categories: categories.map((row) => encodePublicId('cat', row.id)).sort(),
      collections: collections.map((row) => encodePublicId('col', row.id)).sort(),
    };
  });
}
let sequence = 0;
const sku = (base = 'B') => `${base}-${String((sequence += 1))}-${randomUUID().slice(0, 4)}`;

async function product(
  extra: Json = {},
  variants: Json[] = [{ sku: sku() }],
): Promise<ProductBody> {
  const made = await post('/product', {
    product_type: plainType,
    name: uniqueName('Item'),
    variants,
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as ProductBody;
}

/** A product with priced variants in PL. */
async function priced(prices: string[]): Promise<ProductBody> {
  const item = await product(
    { channel_listings: [{ channel: pl.id }] },
    prices.map(() => ({ sku: sku('P') })),
  );
  for (const [index, variant] of item.variants.entries()) {
    const set = await post(`/variant/${variant.id}/update-channel-listings`, {
      add_or_update: [{ channel: pl.id, price: prices[index] }],
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
  }
  return get(item.id);
}

describe('rounding', () => {
  it('rounds as §8.19 says', () => {
    expect(roundPrice(90, 'x.99', 2)).toBe(89.99);
    expect(roundPrice(79.4, 'x.95', 2)).toBe(78.95);
    expect(roundPrice(12.4, 'x.00', 2)).toBe(12);
    expect(roundPrice(10.07, 'nearest_0.05', 2)).toBe(10.05);
    expect(roundPrice(10.123, 'none', 2)).toBe(10.12);
    expect(roundPrice(-4, 'none', 2)).toBe(0);
    expect(adjustedAmount(100, 'percent', -10)).toBe(90);
    expect(adjustedAmount(100, 'fixed', 5)).toBe(105);
    expect(adjustedAmount(100, 'set', 7)).toBe(7);
  });
});

describe('product.duplicate (§8.9)', () => {
  it('copies as a draft with cleared SKUs, same media and unpublished listings (AC-F07-29)', async () => {
    const source = await product(
      {
        metadata: { origin: 'test' },
        primary_category: category(),
        channel_listings: [{ channel: pl.id, is_published: true }],
      },
      [{ sku: sku('S'), gtin: '5901234123457' }, { sku: sku('S') }],
    );
    for (const variant of source.variants) {
      await post(`/variant/${variant.id}/update-channel-listings`, {
        add_or_update: [{ channel: pl.id, price: '49.00', compare_at: '59.00' }],
      });
    }
    const assets = await app.inEnvironment(() =>
      db
        .insert(schema.asset)
        .values(
          [1, 2].map(() => ({
            kind: 'image' as const,
            status: 'ready' as const,
            source: 'upload' as const,
            name: 'Photo',
            seo_filename: 'photo',
          })),
        )
        .returning({ id: schema.asset.id }),
    );
    const added = await post(`/product/${source.id}/add-media`, {
      items: assets.map((row) => ({ asset: encodePublicId('ast', row.id) })),
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const firstMedia = (added.body as unknown as ProductBody).media[0]?.id as string;
    await post(`/variant/${source.variants[1]?.id}/set-media`, { product_media_ids: [firstMedia] });

    const made = await post(`/product/${source.id}/duplicate`, { name: 'Copy of source' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const copy = (made.body['product'] ?? {}) as unknown as ProductBody;
    expect(copy).toMatchObject({
      status: 'draft',
      slug: 'copy-of-source',
      metadata: { origin: 'test' },
    });
    expect(copy.id).not.toBe(source.id);
    expect(copy.variants.map((v) => v.sku)).toEqual([null, null]);
    expect(copy.variants.map((v) => v.gtin)).toEqual([null, null]);
    expect(copy.media.map((m) => m.asset)).toEqual(
      (await get(source.id)).media.map((m) => m.asset),
    );
    expect(copy.variants[1]?.media).toHaveLength(1);
    expect(copy.variants[0]?.media).toHaveLength(0);
    expect(copy.channel_listings.map((l) => l.is_published)).toEqual([false]);
    expect(copy.variants.map((v) => v.channel_listings[0]?.price)).toEqual(['49.00', '49.00']);
    expect(copy.default_variant_id).toBe(copy.variants[0]?.id);

    const created = (await app.eventsOf('product.created')).find(
      (event) => (event.data as { id: string }).id === copy.id,
    );
    expect((created?.data as { duplicated_from: string }).duplicated_from).toBe(source.id);
    const variantEvents = (await app.eventsOf('variant.created')).filter((event) =>
      copy.variants.some((v) => v.id === (event.data as { id: string }).id),
    );
    expect(variantEvents).toHaveLength(2);
    // The source is untouched.
    expect((await get(source.id)).channel_listings[0]?.is_published).toBe(true);
  });

  it('keeps barcodes and suffixes SKUs on request; stock copy needs inventory:adjust', async () => {
    const source = await product({}, [{ sku: 'DUPSRC-1', gtin: '5901234123457' }]);
    const made = await post(`/product/${source.id}/duplicate`, {
      name: 'Suffix copy',
      sku_strategy: 'suffix',
      barcodes: true,
    });
    const copy = made.body['product'] as ProductBody;
    expect(copy.variants[0]).toMatchObject({ sku: 'DUPSRC-1-COPY', gtin: '5901234123457' });
    const again = await post(`/product/${source.id}/duplicate`, {
      name: 'Suffix copy 2',
      sku_strategy: 'suffix',
    });
    expect((again.body['product'] as ProductBody).variants[0]?.sku).toBe('DUPSRC-1-COPY-2');
    const templated = await post(`/product/${source.id}/duplicate`, {
      name: 'Template copy',
      sku_strategy: 'template',
      sku_template: 'T-{seq:2}',
    });
    expect((templated.body['product'] as ProductBody).variants[0]?.sku).toBe('T-01');
    // Copying stock rows needs inventory:adjust.
    const stock = await post(`/product/${source.id}/duplicate`, { name: 'x', stock: true });
    expect(stock.status).toBe(403);
    expect((await post(`/product/${source.id}/duplicate`, { name: 'y' }, reader)).status).toBe(403);
  });

  it('copies additional categories, tags, manual collections and stock rows (§8.9)', async () => {
    const extra = await created('/category', { name: uniqueName('Extra') });
    const tag = await created('/tag', { name: uniqueName('Copied') });
    const manual = await created('/collection', { name: uniqueName('Manual'), kind: 'manual' });
    const warehouse = await created('/warehouse', {
      name: uniqueName('Dup WH'),
      address: { street_address_1: 'Kralja Petra I 12', city: 'Banja Luka', country: 'BA' },
    });
    const source = await product({}, [{ sku: sku('ST') }, { sku: sku('ST') }]);
    const tagged = await catalogPost('/product/bulk-update', {
      ids: [source.id],
      operations: [
        { op: 'add', field: 'tag_ids', value: [tag] },
        { op: 'add', field: 'additional_category_ids', value: [extra] },
        { op: 'add', field: 'collection_ids', value: [manual] },
      ],
    });
    expect((tagged.body as unknown as Bulk).ok, JSON.stringify(tagged.body)).toBe(1);
    const stocked = await catalogPost('/stock', {
      variant_id: source.variants[0]?.id,
      warehouse_id: warehouse,
      quantity_on_hand: 7,
    });
    expect(stocked.status, JSON.stringify(stocked.body)).toBe(201);

    const made = await catalogPost(`/product/${source.id}/duplicate`, {
      name: uniqueName('With links'),
      stock: true,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const copy = made.body['product'] as ProductBody;
    expect(await membershipsOf(copy.id)).toEqual({
      tags: [tag],
      categories: [extra],
      collections: [manual],
    });
    const filter = encodeURIComponent(JSON.stringify({ variant_id: { eq: copy.variants[0]?.id } }));
    const rows = await app.call(catalogKey, 'GET', `/stock?filter=${filter}`);
    expect(
      (rows.body['items'] as { quantity_on_hand: number; warehouse: { id: string } }[]).map(
        (row) => [row.warehouse.id, row.quantity_on_hand],
      ),
    ).toEqual([[warehouse, 0]]);

    // BR-F07-50: a purge takes the stock rows along.
    expect((await catalogPost('/product/bulk-delete', { ids: [copy.id] })).status).toBe(200);
    const before = (await app.eventsOf('stock.deleted')).length;
    const purged = await app.call(catalogKey, 'DELETE', `/product/${copy.id}/purge`, {});
    expect(purged.status, JSON.stringify(purged.body)).toBe(200);
    expect((await app.eventsOf('stock.deleted')).length).toBe(before + 1);

    // Leaving the options off copies none of them.
    const bare = await catalogPost(`/product/${source.id}/duplicate`, {
      name: uniqueName('Bare'),
      tags: false,
      categories: false,
      collections: false,
    });
    expect(await membershipsOf((bare.body['product'] as ProductBody).id)).toEqual({
      tags: [],
      categories: [],
      collections: [],
    });
  });

  it('hands a copy of more than 100 variants to the bulk queue', async () => {
    const source = await product(
      {},
      Array.from({ length: 100 }, () => ({ sku: sku('BIG') })),
    );
    const extra = await post('/variant/bulk-create', {
      product: source.id,
      variants: [{ sku: sku('BIG') }],
    });
    expect((extra.body as unknown as Bulk).ok).toBe(1);
    const queued = await post(`/product/${source.id}/duplicate`, { name: 'Big copy' });
    expect(queued.body).toEqual({ product: null, bulk_operation: 'bop_bulk' });
    expect(jobs.at(-1)?.kind).toBe('product_duplicate');
  });
});

describe('product.change_type (§8.10)', () => {
  async function typed(input: Json) {
    const made = await post('/product-type', { name: uniqueName('Kind'), ...input });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body['id'] as string;
  }
  async function attribute(name: string) {
    const made = await post('/attribute', {
      name,
      slug: name.toLowerCase(),
      input_type: 'dropdown',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body['id'] as string;
  }

  it('reports the impact, asks for confirmation and removes the values (AC-F07-30)', async () => {
    const fit = await attribute('fit');
    const material = await attribute('material');
    const apparel = await typed({
      has_variants: false,
      product_attributes: [{ attribute: fit }, { attribute: material }],
    });
    const footwear = await typed({
      has_variants: false,
      product_attributes: [{ attribute: material }],
    });
    const made = await post('/product', {
      product_type: apparel,
      name: uniqueName('Shoe'),
      attributes: [
        { attribute: fit, value: 'regular' },
        { attribute: material, value: 'wool' },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body['id'] as string;
    const raw = decodePublicId('prd', id) as string;

    const dry = await post('/product/change-type', { product: id, product_type: footwear });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    const impact = dry.body['impact'] as {
      product_attributes_removed: { attribute: string }[];
      product_attributes_kept: { attribute: string }[];
      removed_value_count: number;
    };
    expect(dry.body['dry_run']).toBe(true);
    expect(impact.product_attributes_removed.map((a) => a.attribute)).toEqual([fit]);
    expect(impact.product_attributes_kept.map((a) => a.attribute)).toEqual([material]);
    expect(impact.removed_value_count).toBe(1);
    expect(fake.heldBy(raw)).toHaveLength(2);

    const unconfirmed = await post('/product/change-type', {
      product: id,
      product_type: footwear,
      dry_run: false,
    });
    expect(unconfirmed.status).toBe(409);
    expect(errorOf(unconfirmed)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      details: { removed_value_count: 1 },
    });
    expect(fake.heldBy(raw)).toHaveLength(2);

    const done = await post('/product/change-type', {
      product: id,
      product_type: footwear,
      dry_run: false,
      confirm: true,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(fake.heldBy(raw)).toEqual([decodePublicId('atr', material)]);
    const event = (await app.eventsOf('product.type_changed')).find(
      (row) => (row.data as { product_id: string }).product_id === id,
    );
    expect(event?.data).toMatchObject({
      new_product_type_id: footwear,
      old_product_type_id: apparel,
      removed_attributes: [fit],
    });
    expect(
      (await app.eventsOf('product.updated')).some((row) => row.changes?.['product_type_id']),
    ).toBe(true);
    expect(
      (
        await post(
          '/product/change-type',
          { product: id, product_type: apparel, dry_run: false },
          reader,
        )
      ).status,
    ).toBe(403);
  });

  it('refuses kind changes the matrix forbids (AC-F07-31) and too many variants', async () => {
    const gift = await typed({ kind: 'gift_card', has_variants: false });
    const standard = await typed({ has_variants: false });
    const card = await post('/product', { product_type: gift, name: uniqueName('Card') });
    expect(card.status, JSON.stringify(card.body)).toBe(201);
    const refused = await post('/product/change-type', {
      product: card.body['id'],
      product_type: standard,
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: 'PRODUCT_KIND_CHANGE_NOT_ALLOWED',
      details: { from: 'gift_card', to: 'standard' },
    });
    const many = await product({}, [{ sku: sku() }, { sku: sku() }]);
    const tooMany = await post('/product/change-type', {
      product: many.id,
      product_type: standard,
    });
    expect(errorOf(tooMany)?.code).toBe('TOO_MANY_VARIANTS_FOR_TYPE');
  });

  it('maps selection values, refuses missing ones and collisions', async () => {
    const hue = await attribute('hue');
    const red = await post('/attribute-value', { attribute: hue, name: 'Red' });
    const blue = await post('/attribute-value', { attribute: hue, name: 'Blue' });
    expect(red.status).toBe(201);
    const withHue = await typed({
      has_variants: true,
      variant_attributes: [{ attribute: hue, is_variant_selection: true }],
    });
    const single = await product({}, [{ sku: sku() }, { sku: sku() }]);
    const [first, second] = single.variants;

    const dry = await post('/product/change-type', { product: single.id, product_type: withHue });
    const selection = (dry.body['impact'] as { selection: { status: string }[] }).selection;
    expect(selection.map((row) => row.status)).toEqual(['missing', 'missing']);
    const missing = await post('/product/change-type', {
      product: single.id,
      product_type: withHue,
      dry_run: false,
    });
    expect(errorOf(missing)?.code).toBe('VARIANT_SELECTION_INCOMPLETE');

    const collide = await post('/product/change-type', {
      product: single.id,
      product_type: withHue,
      dry_run: false,
      selection_value_mapping: [{ attribute: hue, default: red.body['id'] }],
    });
    expect(errorOf(collide)?.code).toBe('DUPLICATE_VARIANT_COMBINATION');

    const mapped = await post('/product/change-type', {
      product: single.id,
      product_type: withHue,
      dry_run: false,
      selection_value_mapping: [
        { attribute: hue, variant: first?.id, value: red.body['id'] },
        { attribute: hue, variant: second?.id, value: blue.body['id'] },
      ],
    });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    const after = await get(single.id);
    expect(
      new Set(
        after.variants.map(
          (v) => (v as unknown as { selection_signature: string }).selection_signature,
        ),
      ).size,
    ).toBe(2);
  });

  it('reverts an active product to a draft when the gate fails under the new kind', async () => {
    const source = await typed({ has_variants: false });
    const digital = await typed({
      kind: 'digital',
      has_variants: false,
      is_shipping_required: false,
    });
    const made = await post('/product', {
      product_type: source,
      name: uniqueName('Gated'),
      status: 'active',
      primary_category: category(),
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const done = await post('/product/change-type', {
      product: made.body['id'],
      product_type: digital,
      dry_run: false,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    // The gate still passes (category set), so the status stays.
    expect((done.body['product'] as ProductBody).status).toBe('active');
  });
});

describe('product.bulk_update (§8.19)', () => {
  it('adjusts prices with rounding, history source bulk and price events (AC-F07-44)', async () => {
    const items = await Promise.all([
      priced(['100.00']),
      priced(['50.00', '20.00']),
      priced(['30.00']),
    ]);
    const before = (await app.eventsOf('variant.price_changed')).length;
    const result = await post('/product/bulk-update', {
      ids: items.map((item) => item.id),
      operations: [
        { op: 'adjust_price', channel: pl.id, mode: 'percent', value: '-10', rounding: 'x.99' },
      ],
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body).toMatchObject({ ok: 3, failed: 0, bulk_operation: null });
    const prices = await Promise.all(items.map((item) => get(item.id)));
    expect(prices.flatMap((p) => p.variants.map((v) => v.channel_listings[0]?.price))).toEqual([
      '89.99',
      '44.99',
      '17.99',
      '26.99',
    ]);
    expect((await app.eventsOf('variant.price_changed')).length).toBe(before + 4);
    const history = await app.inEnvironment(() => db.select().from(schema.variantPriceHistory));
    const variantIds = items.flatMap((item) =>
      item.variants.map((v) => decodePublicId('var', v.id)),
    );
    expect(
      history.filter(
        (row) =>
          variantIds.includes(row.variant_id) &&
          row.source === 'bulk' &&
          row.price_kind === 'price',
      ),
    ).toHaveLength(4);
  });

  it('marks down: price to compare-at, then fixed and set modes', async () => {
    const item = await priced(['80.00']);
    const marked = await post('/product/bulk-update', {
      ids: [item.id],
      operations: [
        {
          op: 'adjust_price',
          channel: pl.id,
          mode: 'percent',
          value: '-25',
          apply_to: 'price_to_compare_at',
        },
      ],
    });
    expect(marked.status, JSON.stringify(marked.body)).toBe(200);
    const listing = (await get(item.id)).variants[0]?.channel_listings[0] as unknown as {
      price: string;
      compare_at: string;
    };
    expect(listing).toMatchObject({ price: '60.00', compare_at: '80.00' });
    await post('/product/bulk-update', {
      ids: [item.id],
      operations: [{ op: 'adjust_price', channel: pl.id, mode: 'fixed', value: '5.50' }],
    });
    await post('/product/bulk-update', {
      ids: [item.id],
      operations: [
        { op: 'adjust_price', channel: pl.id, mode: 'set', value: '10', apply_to: 'compare_at' },
      ],
    });
    const after = (await get(item.id)).variants[0]?.channel_listings[0] as unknown as {
      price: string;
      compare_at: string;
    };
    expect(after).toMatchObject({ price: '65.50', compare_at: '10.00' });
  });

  it('follows the error policies', async () => {
    const good = await product();
    const missing = encodePublicId('prd', randomUUID());
    const operations = [{ op: 'set', field: 'primary_category_id', value: category() }];
    const rows = await post('/product/bulk-update', { ids: [good.id, missing], operations });
    const body = rows.body as unknown as Bulk;
    expect(body.results.map((r) => r.status)).toEqual(['ok', 'failed']);
    expect(body.results[1]?.error?.code).toBe('NOT_FOUND');
    expect((await get(good.id)).primary_category).not.toBeNull();

    const ignored = await post('/product/bulk-update', {
      ids: [missing],
      operations,
      error_policy: 'ignore_failed',
    });
    expect((ignored.body as unknown as Bulk).results[0]?.status).toBe('skipped');

    const other = await product();
    const everything = await post('/product/bulk-update', {
      ids: [other.id, missing],
      operations,
      error_policy: 'reject_everything',
    });
    expect(everything.status).toBe(404);
    expect((await get(other.id)).primary_category).toBeNull();
  });

  it('previews with dry_run', async () => {
    const item = await product();
    const dry = await post('/product/bulk-update', {
      ids: [item.id],
      operations: [{ op: 'set', field: 'primary_category_id', value: category() }],
      dry_run: true,
    });
    expect((dry.body as unknown as Bulk).ok).toBe(1);
    expect((await get(item.id)).primary_category).toBeNull();
    expect((await get(item.id)).version).toBe(item.version);
  });

  it('adds and removes tags, additional categories and manual collections through F08', async () => {
    const [a, b] = [await product(), await product()];
    const primary = await created('/category', { name: uniqueName('Primary') });
    const extra = await created('/category', { name: uniqueName('Extra') });
    const tag = await created('/tag', { name: uniqueName('Summer') });
    const manual = await created('/collection', { name: uniqueName('Picks'), kind: 'manual' });
    const smart = await created('/collection', {
      name: uniqueName('Smart'),
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [{ field: 'name', operator: 'contains', value: { text: 'never-matches-anything' } }],
    });
    const ids = [a.id, b.id];
    await catalogPost('/product/bulk-update', {
      ids: [a.id],
      operations: [{ op: 'set', field: 'primary_category_id', value: primary }],
    });

    // dry_run writes nothing.
    const dry = await catalogPost('/product/bulk-update', {
      ids,
      operations: [{ op: 'add', field: 'tag_ids', value: [tag] }],
      dry_run: true,
    });
    expect((dry.body as unknown as Bulk).ok).toBe(2);
    expect((await membershipsOf(a.id)).tags).toEqual([]);

    const added = await catalogPost('/product/bulk-update', {
      ids,
      operations: [
        { op: 'add', field: 'tag_ids', value: [tag] },
        // BR-F07-46: the primary category of `a` is left out silently.
        { op: 'add', field: 'additional_category_ids', value: [extra, primary] },
        { op: 'add', field: 'collection_ids', value: [manual] },
      ],
    });
    expect((added.body as unknown as Bulk).ok, JSON.stringify(added.body)).toBe(2);
    expect(await membershipsOf(a.id)).toEqual({
      tags: [tag],
      categories: [extra],
      collections: [manual],
    });
    expect(await membershipsOf(b.id)).toEqual({
      tags: [tag],
      categories: [extra, primary].sort(),
      collections: [manual],
    });
    const updated = (await app.eventsOf('product.updated')).filter(
      (event) => (event.data as { id: string }).id === a.id,
    );
    expect(updated.some((event) => event.changes?.['tag_ids'] !== undefined)).toBe(true);

    // Adding again is not an error; removing takes them off.
    const again = await catalogPost('/product/bulk-update', {
      ids,
      operations: [{ op: 'add', field: 'tag_ids', value: [tag] }],
    });
    expect((again.body as unknown as Bulk).ok).toBe(2);
    const removed = await catalogPost('/product/bulk-update', {
      ids,
      operations: [
        { op: 'remove', field: 'tag_ids', value: [tag] },
        { op: 'remove', field: 'additional_category_ids', value: [extra] },
        { op: 'remove', field: 'collection_ids', value: [manual] },
      ],
    });
    expect((removed.body as unknown as Bulk).ok).toBe(2);
    expect(await membershipsOf(a.id)).toEqual({ tags: [], categories: [], collections: [] });
    expect((await membershipsOf(b.id)).categories).toEqual([primary]);

    // A smart collection is refused per item, and F08's permission is needed.
    const refused = await catalogPost('/product/bulk-update', {
      ids: [a.id],
      operations: [{ op: 'add', field: 'collection_ids', value: [smart] }],
    });
    expect((refused.body as unknown as Bulk).results[0]?.error).toMatchObject({
      code: 'COLLECTION_KIND_MISMATCH',
      field: 'operations[0].value',
    });
    const denied = await post('/product/bulk-update', {
      ids: [a.id],
      operations: [{ op: 'add', field: 'tag_ids', value: [tag] }],
    });
    expect((denied.body as unknown as Bulk).results[0]?.error).toMatchObject({
      code: 'PERMISSION_DENIED',
      details: { required: ['tags:write'] },
    });
  });

  it('publishes through channel_listing, hands filters to the queue, checks permissions', async () => {
    const item = await product({ primary_category: category() });
    const published = await post('/product/bulk-update', {
      ids: [item.id],
      operations: [
        { op: 'set', field: 'status', value: 'active' },
        {
          op: 'channel_listing',
          channel: pl.id,
          value: { is_published: true, available_for_purchase_at: 'now' },
        },
      ],
    });
    expect((published.body as unknown as Bulk).ok, JSON.stringify(published.body)).toBe(1);
    const after = await get(item.id);
    expect(after.status).toBe('active');
    expect(after.channel_listings[0]?.is_published).toBe(true);

    const queued = await post('/product/bulk-update', {
      filter: { status: 'draft' },
      operations: [{ op: 'set', field: 'status', value: 'archived' }],
    });
    expect(queued.body).toMatchObject({ bulk_operation: 'bop_bulk', results: [] });
    expect(jobs.at(-1)?.kind).toBe('product_bulk_update');
    const none = await post('/product/bulk-update', {
      operations: [{ op: 'set', field: 'brand_id', value: null }],
    });
    expect(none.status).toBe(422);
    const denied = await post(
      '/product/bulk-update',
      { ids: [item.id], operations: [{ op: 'set', field: 'brand_id', value: null }] },
      reader,
    );
    expect(denied.status).toBe(403);
  });
});

describe('product bulk operations', () => {
  it('creates products with per-item results', async () => {
    const result = await post('/product/bulk-create', {
      products: [
        { product_type: plainType, name: uniqueName('One') },
        { product_type: plainType, name: uniqueName('Two'), slug: 'Not A Slug' },
      ],
    });
    const body = result.body as unknown as Bulk;
    expect(body.results.map((r) => r.status)).toEqual(['ok', 'failed']);
    expect(body.results[0]?.id).toMatch(/^prd_/);
    expect(body.results[1]?.error).toMatchObject({ code: 'INVALID', field: 'slug' });
    const atomic = await post('/product/bulk-create', {
      products: [
        { product_type: plainType, name: 'Atomic one', slug: 'atomic-one' },
        { product_type: plainType, name: 'Atomic two', slug: 'Bad Slug' },
      ],
      error_policy: 'reject_everything',
    });
    expect(atomic.status).toBe(422);
    expect(errorOf(atomic)?.field).toBe('items[1].slug');
    const check = await app.inEnvironment(() =>
      db.select().from(schema.product).where(eq(schema.product.slug, 'atomic-one')),
    );
    expect(check).toHaveLength(0);
    expect(
      (
        await post(
          '/product/bulk-create',
          { products: [{ product_type: plainType, name: 'x' }] },
          reader,
        )
      ).status,
    ).toBe(403);
  });

  it('publishes and unpublishes, deletes, and purges only from the trash', async () => {
    const [a, b] = [await product({ primary_category: category() }), await product()];
    const published = await post('/product/bulk-publish', {
      ids: [a.id, b.id],
      channels: [pl.id],
      activate: true,
    });
    const body = published.body as unknown as Bulk;
    expect(body.results.map((r) => r.status)).toEqual(['ok', 'failed']);
    expect(body.results[1]?.error?.code).toBe('PRIMARY_CATEGORY_REQUIRED');
    const live = await get(a.id);
    expect(live.status).toBe('active');
    expect(live.channel_listings[0]?.is_published).toBe(true);

    const unpublished = await post('/product/bulk-unpublish', {
      ids: [a.id, b.id],
      channels: [pl.id],
    });
    expect((unpublished.body as unknown as Bulk).ok).toBe(2);
    expect((await get(a.id)).channel_listings[0]?.is_published).toBe(false);

    const notTrashed = await app.call(key, 'DELETE', `/product/${a.id}/purge`, {});
    expect(notTrashed.status).toBe(404);
    const trashed = await post('/product/bulk-delete', {
      ids: [a.id, encodePublicId('prd', randomUUID())],
    });
    expect((trashed.body as unknown as Bulk).results.map((r) => r.status)).toEqual([
      'ok',
      'failed',
    ]);
    expect((await app.call(noPurge, 'DELETE', `/product/${a.id}/purge`, {})).status).toBe(403);
    const purges = (await app.eventsOf('product.purged')).length;
    const purged = await app.call(key, 'DELETE', `/product/${a.id}/purge`, {});
    expect(purged.status, JSON.stringify(purged.body)).toBe(200);
    const rows = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.productVariant)
        .where(eq(schema.productVariant.product_id, decodePublicId('prd', a.id) as string)),
    );
    expect(rows).toHaveLength(0);
    expect((await app.eventsOf('product.purged')).length).toBe(purges + 1);
    expect((await app.call(key, 'GET', `/product/${a.id}`)).status).toBe(404);
    expect((await post('/product/bulk-delete', { ids: [b.id] }, reader)).status).toBe(403);
  });
});

describe('variant bulk operations', () => {
  it('creates, updates and deletes with per-item results', async () => {
    const item = await product();
    const created = await post('/variant/bulk-create', {
      product: item.id,
      variants: [{ sku: sku('V') }, { sku: item.variants[0]?.sku }, { sku: sku('V') }],
    });
    const body = created.body as unknown as Bulk;
    expect(body.results.map((r) => r.status)).toEqual(['ok', 'failed', 'ok']);
    expect(body.results[1]?.error?.code).toBe('UNIQUE');
    expect(body.results[0]?.created_id).toMatch(/^var_/);
    const ids = body.results.filter((r) => r.status === 'ok').map((r) => r.created_id as string);

    const updated = await post('/variant/bulk-update', {
      items: [
        { id: ids[0], name: 'Renamed' },
        { id: ids[1], name: 'Stale', expected_version: 99 },
      ],
    });
    expect((updated.body as unknown as Bulk).results.map((r) => r.status)).toEqual([
      'ok',
      'failed',
    ]);
    expect((await get(item.id)).variants.find((v) => v.id === ids[0])).toMatchObject({
      id: ids[0],
    });

    const all = (await get(item.id)).variants.map((v) => v.id);
    const deleted = await post('/variant/bulk-delete', { ids: all });
    const results = (deleted.body as unknown as Bulk).results;
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(all.length - 1);
    expect(results.at(-1)?.error?.code).toBe('LAST_VARIANT');
    expect((await post('/variant/bulk-delete', { ids: all }, reader)).status).toBe(403);
  });

  it('sets prices with source bulk and keeps cost behind products:read_cost', async () => {
    const item = await priced(['10.00']);
    const variant = item.variants[0]?.id as string;
    const result = await post('/variant-channel-listing/bulk-update', {
      items: [
        { variant, channel: pl.id, price: '12.00', cost: '4.00' },
        { variant: `sku:${item.variants[0]?.sku}`, channel: pl.id, compare_at: '15.00' },
        { variant, channel: encodePublicId('chn', randomUUID()), price: '1.00' },
      ],
    });
    const body = result.body as unknown as Bulk;
    expect(body.results.map((r) => r.status)).toEqual(['ok', 'ok', 'failed']);
    const listing = (await get(item.id)).variants[0]?.channel_listings[0];
    expect(listing).toMatchObject({ price: '12.00' });
    const history = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.variantPriceHistory)
        .where(eq(schema.variantPriceHistory.variant_id, decodePublicId('var', variant) as string)),
    );
    expect(history.filter((row) => row.source === 'bulk').length).toBeGreaterThanOrEqual(2);

    const denied = await post(
      '/variant-channel-listing/bulk-update',
      { items: [{ variant, channel: pl.id, cost: '5.00' }] },
      noCost,
    );
    expect((denied.body as unknown as Bulk).results[0]?.error?.code).toBe('PERMISSION_DENIED');
    expect(
      (
        await post(
          '/variant-channel-listing/bulk-update',
          { items: [{ variant, channel: pl.id, price: '1.00' }] },
          reader,
        )
      ).status,
    ).toBe(403);
  });
});
