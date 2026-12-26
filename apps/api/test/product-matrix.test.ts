import { decodePublicId } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  UnavailableBulkOperations,
  type BulkOperationJob,
  type BulkOperationQueue,
} from '../src/products/ports.js';
import { renderName, renderSku, validateSkuTemplate } from '../src/products/templates.js';
import { FakeAssignments } from './support/fake-assignments.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F07.8: the variant matrix generator (§8.3, §8.4) with the F06 assignment service replaced by an
 * in-memory double, a recording bulk operation queue and a recording stock port.
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'products:publish',
  'products:read_cost',
  'inventory:adjust',
  'attributes:read',
  'attributes:write',
  'product_types:read',
  'product_types:write',
];

type Plan = { action: string; sku: string | null; name: string | null; error: Json | null };
type Generated = {
  dry_run: boolean;
  plan: Plan[];
  summary: { create: number; skip_existing: number; error: number };
  new_values: { attribute: string; name: string }[];
  created: string[];
  skipped: string[];
  bulk_operation: string | null;
};

let app: CatalogApp;
let key: string;
let noValues: string;
let noCost: string;
let noStock: string;
let reader: string;
const jobs: BulkOperationJob[] = [];
const stock: { variant: string; warehouse: string; quantity: number }[] = [];

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'matrix',
    products: {
      assignments: new FakeAssignments(),
      bulk: {
        enqueue: (job) => {
          jobs.push(job);
          return Promise.resolve('bop_test');
        },
      },
      stock: {
        set: (variant, warehouse, quantity) => {
          stock.push({ variant, warehouse, quantity });
          return Promise.resolve();
        },
        copyRows: () => Promise.resolve(),
        purge: () => Promise.resolve(),
      },
    },
  });
  key = await app.seedKey(PERMISSIONS);
  noValues = await app.seedKey(PERMISSIONS.filter((code) => code !== 'attributes:write'));
  noCost = await app.seedKey(PERMISSIONS.filter((code) => code !== 'products:read_cost'));
  noStock = await app.seedKey(PERMISSIONS.filter((code) => code !== 'inventory:adjust'));
  reader = await app.seedKey(['products:read']);
}, 120_000);
afterAll(() => app.stop());

const post = (url: string, body: Json, token = key) => app.call(token, 'POST', url, body);

type Setup = {
  color: string;
  size: string;
  type: string;
  value: Record<string, string>;
};

async function setup(prefix: string, colors: string[], sizes: string[]): Promise<Setup> {
  const attribute = async (name: string, values: string[]) => {
    const made = await post('/attribute', {
      name,
      slug: name.toLowerCase(),
      input_type: 'dropdown',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body['id'] as string;
    const ids: Record<string, string> = {};
    for (const value of values) {
      const row = await post('/attribute-value', { attribute: id, name: value });
      expect(row.status, JSON.stringify(row.body)).toBe(201);
      ids[value] = row.body['id'] as string;
    }
    return { id, ids };
  };
  const color = await attribute(`${prefix}color`, colors);
  const size = await attribute(`${prefix}size`, sizes);
  const type = await post('/product-type', {
    name: uniqueName('Apparel'),
    has_variants: true,
    variant_attributes: [
      { attribute: color.id, is_variant_selection: true },
      { attribute: size.id, is_variant_selection: true },
    ],
  });
  expect(type.status, JSON.stringify(type.body)).toBe(201);
  return {
    color: color.id,
    size: size.id,
    type: type.body['id'] as string,
    value: { ...color.ids, ...size.ids },
  };
}

async function tee(s: Setup, sku: string, color: string, size: string, name = 'Classic Tee') {
  const made = await post('/product', {
    product_type: s.type,
    name,
    variants: [
      {
        sku,
        attributes: [
          { attribute: s.color, value: s.value[color] },
          { attribute: s.size, value: s.value[size] },
        ],
      },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as { id: string; slug: string; variants: { id: string }[] };
}

const axes = (s: Setup, colors: string[], sizes: string[]) => [
  { attribute: s.color, values: colors.map((name) => `slug:${name.toLowerCase()}`) },
  { attribute: s.size, values: sizes.map((name) => `slug:${name.toLowerCase()}`) },
];

const variantCount = (productId: string) =>
  app.inEnvironment(async () => {
    const rows = await db
      .select()
      .from(schema.productVariant)
      .where(eq(schema.productVariant.product_id, decodePublicId('prd', productId) as string));
    return rows.filter((row) => row.deleted_at === null).length;
  });

describe('templates', () => {
  const context = {
    product: { slug: 'classic-tee', name: 'Classic Tee', externalReference: null },
    typeSlug: 'apparel',
    brandSlug: null,
    values: new Map([
      ['color', { slug: 'navy', code: 'NVY', name: 'Navy' }],
      ['size', { slug: 'l', code: 'L', name: 'L' }],
    ]),
    seq: 7,
  };
  it('renders tokens, sequences and modifiers (AC-F07-22)', () => {
    expect(renderSku('{product_slug}-{color}-{size}', context, 'upper')).toBe('CLASSIC-TEE-NAVY-L');
    expect(renderSku('{product_slug}-{seq:3}', context, 'keep')).toBe('classic-tee-007');
    expect(renderSku('{color|upper|trunc:2}/{attr_code:color}', context, 'keep')).toBe('NA/NVY');
    expect(
      renderName('{color} / {size}', {
        productName: 'x',
        sku: null,
        values: context.values,
        order: [],
      }),
    ).toBe('Navy / L');
  });
  it('refuses unknown tokens and empty results', () => {
    expect(() => {
      validateSkuTemplate('{nope}', new Set(['color']));
    }).toThrow();
    expect(() => {
      validateSkuTemplate('{seq:9}', new Set());
    }).toThrow();
    expect(() => renderSku('{brand}', context, 'upper')).toThrow();
  });
});

describe('product.variants_generate', () => {
  it('plans without writing: 5 create, 1 skip_existing (AC-F07-21, 22)', async () => {
    const s = await setup('a', ['Red', 'Navy'], ['S', 'M', 'L']);
    const product = await tee(s, 'CLASSIC-TEE-RED-S', 'Red', 'S');
    const result = await post('/product/variants-generate', {
      product: product.id,
      axes: axes(s, ['Red', 'Navy'], ['S', 'M', 'L']),
      sku_template: '{product_slug}-{acolor}-{asize}',
      dry_run: true,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const body = result.body as unknown as Generated;
    expect(body.summary).toEqual({ create: 5, skip_existing: 1, error: 0 });
    expect(body.plan.map((row) => row.sku)).toEqual([
      null,
      'CLASSIC-TEE-RED-M',
      'CLASSIC-TEE-RED-L',
      'CLASSIC-TEE-NAVY-S',
      'CLASSIC-TEE-NAVY-M',
      'CLASSIC-TEE-NAVY-L',
    ]);
    expect(await variantCount(product.id)).toBe(1);
  });

  it('creates the variants in axis order with events (AC-F07-21)', async () => {
    const s = await setup('b', ['Red', 'Navy'], ['S', 'M', 'L']);
    const product = await tee(s, 'B-RED-S', 'Red', 'S');
    const result = await post('/product/variants-generate', {
      product: product.id,
      axes: axes(s, ['Red', 'Navy'], ['S', 'M', 'L']),
      sku_template: 'B-{bcolor}-{bsize}',
      name_template: '{bcolor} / {bsize}',
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const body = result.body as unknown as Generated;
    expect(body.created).toHaveLength(5);
    const fetched = await app.call(key, 'GET', `/product/${product.id}`);
    const variants = fetched.body['variants'] as {
      sku: string;
      name: string | null;
      sort_order: number;
      selection_signature: string;
    }[];
    expect(variants.map((v) => v.sku)).toEqual([
      'B-RED-S',
      'B-RED-M',
      'B-RED-L',
      'B-NAVY-S',
      'B-NAVY-M',
      'B-NAVY-L',
    ]);
    expect(variants.map((v) => v.sort_order)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(new Set(variants.map((v) => v.selection_signature)).size).toBe(6);
    expect(variants[4]?.name).toBe('Navy / M');
    expect(fetched.body['variants_count']).toBe(6);

    const created = (await app.eventsOf('variant.created')).filter((event) =>
      body.created.includes((event.data as { id: string }).id),
    );
    expect(created).toHaveLength(5);
    const updated = (await app.eventsOf('product.updated')).filter(
      (event) =>
        (event.data as { id: string }).id === product.id &&
        event.changes?.['variants_count'] !== undefined,
    );
    expect(updated).toHaveLength(1);
    expect(updated[0]?.changes).toMatchObject({ variants_count: [1, 6] });

    // A second run finds everything there.
    const again = await post('/product/variants-generate', {
      product: product.id,
      axes: axes(s, ['Red', 'Navy'], ['S', 'M', 'L']),
      dry_run: true,
    });
    expect((again.body as unknown as Generated).summary).toEqual({
      create: 0,
      skip_existing: 6,
      error: 0,
    });
    const strict = await post('/product/variants-generate', {
      product: product.id,
      axes: axes(s, ['Red'], ['S']),
      skip_existing: false,
    });
    expect(strict.status).toBe(409);
    expect(errorOf(strict)?.code).toBe('DUPLICATE_VARIANT_COMBINATION');
  });

  it('flags a SKU that exists and fails unless the row is excluded (AC-F07-24)', async () => {
    const s = await setup('c', ['Red', 'Navy'], ['S', 'L']);
    const product = await tee(s, 'C-RED-S', 'Red', 'S');
    await tee(s, 'C-NAVY-L', 'Navy', 'L', 'Other tee');
    const input = {
      product: product.id,
      axes: axes(s, ['Red', 'Navy'], ['S', 'L']),
      sku_template: 'C-{ccolor}-{csize}',
    };
    const dry = await post('/product/variants-generate', { ...input, dry_run: true });
    const conflict = (dry.body as unknown as Generated).plan.find((row) => row.error);
    expect(conflict).toMatchObject({
      action: 'error',
      sku: 'C-NAVY-L',
      error: { code: 'SKU_CONFLICT' },
    });
    const refused = await post('/product/variants-generate', input);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('SKU_CONFLICT');
    expect(await variantCount(product.id)).toBe(1);

    const excluded = await post('/product/variants-generate', { ...input, exclude: ['C-NAVY-L'] });
    expect(excluded.status, JSON.stringify(excluded.body)).toBe(200);
    expect((excluded.body as unknown as Generated).created).toHaveLength(2);
    const skipped = await post('/product/variants-generate', {
      ...input,
      axes: axes(s, ['Navy'], ['S', 'L']),
      skip_errors: true,
    });
    expect(skipped.status, JSON.stringify(skipped.body)).toBe(200);
  });

  it('requires the axes to be the selection attributes', async () => {
    const s = await setup('d', ['Red'], ['S']);
    const product = await tee(s, 'D-RED-S', 'Red', 'S');
    const result = await post('/product/variants-generate', {
      product: product.id,
      axes: [axes(s, ['Red'], ['S'])[0]],
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)).toMatchObject({
      code: 'AXES_MUST_COVER_SELECTION_ATTRIBUTES',
      details: { missing: ['dsize'], extra: [] },
    });
    const bad = await post('/product/variants-generate', {
      product: product.id,
      axes: axes(s, ['Red'], ['S']),
      sku_template: '{nope}',
    });
    expect(errorOf(bad)?.code).toBe('INVALID_TEMPLATE');
  });

  it('plans and creates new values; needs attributes:write', async () => {
    const s = await setup('e', ['Red'], ['S']);
    const product = await tee(s, 'E-RED-S', 'Red', 'S');
    const input = {
      product: product.id,
      axes: [
        {
          attribute: s.color,
          values: ['slug:red', { new: 'Forest green', swatch_hex: '#228B22' }],
        },
        { attribute: s.size, values: ['slug:s'] },
      ],
      sku_template: 'E-{ecolor}-{esize}',
    };
    const denied = await post('/product/variants-generate', input, noValues);
    expect(denied.status).toBe(403);
    const values = () => app.inEnvironment(() => db.select().from(schema.attributeValue));
    const before = (await values()).length;
    const dry = await post('/product/variants-generate', { ...input, dry_run: true });
    expect((dry.body as unknown as Generated).new_values).toEqual([
      { attribute: 'ecolor', name: 'Forest green' },
    ]);
    expect((await values()).length).toBe(before);
    const done = await post('/product/variants-generate', input);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await values()).length).toBe(before + 1);
    const fetched = await app.call(key, 'GET', `/product/${product.id}`);
    expect((fetched.body['variants'] as { sku: string }[]).map((v) => v.sku)).toContain(
      'E-FOREST-GREEN-S',
    );
  });

  it('applies defaults: unpublished listings, bulk price history, cost and stock rules', async () => {
    const s = await setup('f', ['Red', 'Navy'], ['S']);
    const channel = await app.seedChannel('GEN', 'PLN');
    const product = await tee(s, 'F-RED-S', 'Red', 'S');
    const input = {
      product: product.id,
      axes: axes(s, ['Navy'], ['S']),
      sku_template: 'F-{fcolor}-{fsize}',
      defaults: {
        track_inventory: false,
        weight: { value: '0.2', unit: 'kg' },
        channel_listings: [{ channel: channel.id, price: '79.00', cost: '21.50' }],
        stock: [{ warehouse: 'wh_main', quantity: 4 }],
      },
    };
    expect((await post('/product/variants-generate', input, noCost)).status).toBe(403);
    expect((await post('/product/variants-generate', input, noStock)).status).toBe(403);
    const done = await post('/product/variants-generate', input);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const created = (done.body as unknown as Generated).created[0] as string;
    const variant = await app.call(key, 'GET', `/variant/${created}`);
    expect(variant.body).toMatchObject({ track_inventory: false, weight_grams: '200' });
    const history = await app.inEnvironment(() => db.select().from(schema.variantPriceHistory));
    expect(
      history.filter((row) => row.source === 'bulk' && row.price_kind === 'price'),
    ).toHaveLength(1);
    const listing = await app.inEnvironment(() => db.select().from(schema.productChannelListing));
    expect(listing.find((row) => row.channel_id === channel.uuid)?.is_published).toBe(false);
    expect(stock).toEqual([
      { variant: decodePublicId('var', created), warehouse: 'wh_main', quantity: 4 },
    ]);
    expect((await app.eventsOf('variant.price_changed')).length).toBeGreaterThan(0);
  });

  it('hands more than 100 variants to the bulk operation queue (AC-F07-23)', async () => {
    const s = await setup('g', ['Red'], ['S']);
    const product = await tee(s, 'G-RED-S', 'Red', 'S');
    const news = (prefix: string, count: number) =>
      Array.from({ length: count }, (_x, i) => ({ new: `${prefix}${String(i)}` }));
    const input = {
      product: product.id,
      axes: [
        { attribute: s.color, values: news('C', 15) },
        { attribute: s.size, values: news('Z', 10) },
      ],
    };
    const before = jobs.length;
    const result = await post('/product/variants-generate', input);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const body = result.body as unknown as Generated;
    expect(body.bulk_operation).toBe('bop_test');
    expect(body.summary.create).toBe(150);
    expect(jobs).toHaveLength(before + 1);
    expect(jobs.at(-1)?.kind).toBe('variant_generate');
    expect(await variantCount(product.id)).toBe(1);
    expect((await post('/product/variants-generate', input, reader)).status).toBe(403);
  });

  it('is refused while F23 is missing', async () => {
    const queue: BulkOperationQueue = new UnavailableBulkOperations();
    await expect(
      queue.enqueue({
        kind: 'variant_generate',
        payload: {},
        environmentId: 'env',
        actor: { type: 'user', id: null },
        requestId: 'req',
      }),
    ).rejects.toMatchObject({
      items: [{ code: 'INVALID', details: { reason: 'bulk_operation_unavailable' } }],
    });
  });
});
