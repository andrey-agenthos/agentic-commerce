import { db, eq, newId, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F13.2 `promotion.preview_matches`: the live counter of an unsaved catalogue predicate
 * (AC-F13-38): product and variant counts, published or not, a sample of at most `sample_size`,
 * price leaves only with a channel, and the exclude predicate.
 */

let app: CatalogApp;
let admin: string;
let pl: { uuid: string; id: string };
let productType: string;
let ties: string;
let skus = 0;

const call = (method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(admin, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Made = { id: string; variants: { id: string }[] };
type Preview = {
  product_count: number;
  variant_count: number;
  sample: {
    product_id: string;
    name: string;
    variant_count: number;
    price_range: { min: string; max: string; currency: string } | null;
  }[];
  warnings: { code: string }[];
};

async function category(name: string): Promise<string> {
  return ok<{ id: string }>(await call('POST', '/category', { name: uniqueName(name) }), 201).id;
}

async function product(
  name: string,
  categoryId: string,
  prices: string[],
  published = true,
): Promise<Made> {
  const made = await call('POST', '/product', {
    product_type: productType,
    name: uniqueName(name),
    status: published ? 'active' : 'draft',
    primary_category: categoryId,
    channel_listings: [{ channel: pl.id, is_published: published }],
    variants: prices.map((price) => ({
      sku: `PRV-${String(++skus)}-${newId().slice(0, 8)}`,
      channel_listings: [{ channel: pl.id, price }],
    })),
  });
  return ok<Made>(made, 201);
}

const preview = async (body: Json) =>
  ok<Preview>(await call('POST', '/promotion/preview-matches', body));

let silk: Made;
let wool: Made;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'discount-preview' });
  pl = await app.seedChannel('PLP', 'PLN');
  await app.inEnvironment(() =>
    db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid)),
  );
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'discounts:read',
  ]);
  productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
  ties = await category('Ties');
  silk = await product('Silk tie', ties, ['149.00', '159.00']);
  wool = await product('Wool tie', ties, ['129.00'], false);
  await product('Shirt', await category('Shirts'), ['99.00']);
}, 180_000);
afterAll(() => app.stop());

describe('promotion.preview_matches (AC-F13-38)', () => {
  const inTies = { field: 'category', op: 'in_tree', value: [] as string[] };

  it('counts matching products and variants, published or not, with a sample', async () => {
    const result = await preview({ predicate: { ...inTies, value: [ties] }, sample_size: 1 });
    expect(result).toMatchObject({ product_count: 2, variant_count: 3, warnings: [] });
    expect(result.sample).toHaveLength(1);
    const all = await preview({ predicate: { ...inTies, value: [ties] }, channel_id: pl.id });
    const silkSample = all.sample.find((item) => item.product_id === silk.id);
    expect(silkSample).toMatchObject({
      variant_count: 2,
      price_range: { min: '149.00', max: '159.00', currency: 'PLN' },
    });
    expect(silkSample?.name).toContain('Silk tie');
  });

  it('evaluates price leaves only with a channel', async () => {
    const predicate = {
      and: [
        { ...inTies, value: [ties] },
        { field: 'price', op: 'lt', value: { by_currency: { PLN: '150.00' } } },
      ],
    };
    const priced = await preview({ predicate, channel_id: pl.id });
    expect(priced).toMatchObject({ product_count: 2, variant_count: 2 });
    const blind = await preview({ predicate });
    expect(blind.product_count).toBe(0);
    expect(blind.warnings.map((warning) => warning.code)).toEqual(['CHANNEL_REQUIRED_FOR_PRICE']);
  });

  it('leaves out what the exclude predicate matches, and rejects unknown ids', async () => {
    const result = await preview({
      predicate: { ...inTies, value: [ties] },
      exclude_predicate: { field: 'product', op: 'in', value: [wool.id] },
    });
    expect(result).toMatchObject({ product_count: 1, variant_count: 2 });
    const unknown = await call('POST', '/promotion/preview-matches', {
      predicate: { field: 'category', op: 'in_tree', value: ['cat_unknown1'] },
    });
    expect(unknown.status).toBe(422);
    expect(errorOf(unknown)?.code).toBe('INVALID');
  });
});
