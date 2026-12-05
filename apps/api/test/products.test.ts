import { encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  errorsOf,
  startCatalogApp,
  uniqueName,
  type ApiResult,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F07.1: products and variants over the API: structure rules (BR-F07-01…09), identifiers,
 * quantity limits, soft delete and restore, and the events.
 */

let app: CatalogApp;
let writer: string;
let reader: string;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'products' });
  writer = await app.seedKey([
    'products:read',
    'products:write',
    'products:delete',
    'attributes:read',
    'attributes:write',
    'product_types:read',
    'product_types:write',
  ]);
  reader = await app.seedKey(['products:read']);
}, 120_000);
afterAll(() => app.stop());

const post = (url: string, body: Json, token = writer) => app.call(token, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(writer, 'PATCH', url, body);
const get = (url: string, token = writer) => app.call(token, 'GET', url);
const del = (url: string) => app.call(writer, 'DELETE', url, {});

type VariantBody = {
  id: string;
  sku: string | null;
  name: string | null;
  display_name: string;
  sort_order: number;
  is_default: boolean;
  gtin: string | null;
  gtin_format: string | null;
  isbn: string | null;
  isbn13: string | null;
  weight_grams: string | null;
  effective_weight_grams: string;
  dimensions_mm: { length: string | null };
  quantity_limits: Json;
  version: number;
  warnings?: { code: string }[];
};
type ProductBody = {
  id: string;
  name: string;
  slug: string;
  status: string;
  default_variant_id: string | null;
  variants: VariantBody[];
  variants_count: number;
  available_variant_count: number;
  weight_grams: string | null;
  weight_display: { value: string; unit: string } | null;
  description_plaintext: string | null;
  version: number;
  deleted_at: string | null;
  purge_after: string | null;
  warnings?: { code: string; field?: string }[];
};

async function makeType(kind = 'standard', hasVariants = true, selection = false) {
  const variantAttributes: Json[] = [];
  if (selection) {
    const attribute = await post('/attribute', {
      name: uniqueName('Color'),
      input_type: 'dropdown',
      attribute_type: 'product_type',
    });
    expect(attribute.status, JSON.stringify(attribute.body)).toBe(201);
    variantAttributes.push({ attribute: attribute.body['id'], is_variant_selection: true });
  }
  const type = await post('/product-type', {
    name: uniqueName('Type'),
    kind,
    has_variants: hasVariants,
    ...(variantAttributes.length > 0 ? { variant_attributes: variantAttributes } : {}),
  });
  expect(type.status, JSON.stringify(type.body)).toBe(201);
  return type.body['id'] as string;
}
const single = () => makeType('standard', false);

async function createProduct(body: Json): Promise<ProductBody> {
  const result = await post('/product', { name: uniqueName('Tee'), ...body });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body as unknown as ProductBody;
}

describe('product.create', () => {
  it('creates the single default variant of a type without variants (AC-F07-03, BR-F07-02)', async () => {
    const product = await createProduct({ product_type: await single(), name: 'Hand Soap' });
    expect(product).toMatchObject({
      name: 'Hand Soap',
      slug: 'hand-soap',
      status: 'draft',
      variants_count: 1,
      available_variant_count: 1,
      version: 1,
    });
    const [variant] = product.variants;
    expect(variant).toMatchObject({ is_default: true, sku: null, sort_order: 0 });
    expect(product.default_variant_id).toBe(variant?.id);
    expect(variant?.id).toMatch(/^var_/);
    expect(product.id).toMatch(/^prd_/);
  });

  it('refuses a second variant for a type without variants (AC-F07-03)', async () => {
    const type = await single();
    const refused = await post('/product', {
      product_type: type,
      name: 'Two',
      variants: [{ sku: 'TWO-A' }, { sku: 'TWO-B' }],
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)?.code).toBe('PRODUCT_TYPE_HAS_NO_VARIANTS');
    const product = await createProduct({ product_type: type });
    const second = await post('/variant', { product: product.id, sku: 'SECOND' });
    expect(errorOf(second)?.code).toBe('PRODUCT_TYPE_HAS_NO_VARIANTS');
  });

  it('requires variants for a type with selection attributes and persists nothing (AC-F07-02)', async () => {
    const type = await makeType('standard', true, true);
    const before = await app.inEnvironment(() =>
      db.select({ n: sql<string>`count(*)::text` }).from(schema.product),
    );
    const refused = await post('/product', { product_type: type, name: 'No variants' });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({ code: 'VARIANTS_REQUIRED', field: 'variants' });
    const after = await app.inEnvironment(() =>
      db.select({ n: sql<string>`count(*)::text` }).from(schema.product),
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it('creates several variants in order and picks the default (BR-F07-07, 09)', async () => {
    const type = await makeType();
    const product = await createProduct({
      product_type: type,
      variants: [{ sku: 'RED-S' }, { sku: 'RED-M' }, { sku: 'RED-L' }],
      default_variant: 'sku:RED-M',
    });
    expect(product.variants.map((variant) => variant.sku)).toEqual(['RED-S', 'RED-M', 'RED-L']);
    expect(product.variants.map((variant) => variant.sort_order)).toEqual([0, 1, 2]);
    expect(product.variants.filter((variant) => variant.is_default).map((v) => v.sku)).toEqual([
      'RED-M',
    ]);
    expect(product.available_variant_count).toBe(3);
  });

  it('rejects a variant that carries variants (AC-F07-05, BR-F07-05)', async () => {
    const refused = await post('/product', {
      product_type: await makeType(),
      name: 'Nested',
      variants: [{ sku: 'NEST', variants: [{ sku: 'DEEP' }] }],
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({ code: 'INVALID', field: 'variants[0].variants' });
  });

  it('generates a unique slug and refuses a duplicate explicit one', async () => {
    const type = await single();
    const first = await createProduct({ product_type: type, name: 'Klasična majica' });
    expect(first.slug).toBe('klasicna-majica');
    const second = await createProduct({ product_type: type, name: 'Klasična majica' });
    expect(second.slug).toBe('klasicna-majica-2');
    const duplicate = await post('/product', {
      product_type: type,
      name: 'Other',
      slug: first.slug,
    });
    expect(errorOf(duplicate)).toMatchObject({ code: 'UNIQUE', field: 'slug' });
    const bad = await post('/product', { product_type: type, name: 'Bad', slug: 'Not A Slug' });
    expect(errorOf(bad)).toMatchObject({ code: 'INVALID', field: 'slug' });
  });

  it('lists every problem of the nested input at once (BR-F07-63)', async () => {
    const result = await post('/product', {
      product_type: await makeType(),
      name: 'Many problems',
      variants: [
        { sku: 'DUP' },
        { sku: 'dup' },
        { sku: 'has space' },
        { gtin: '5901234123458' },
        { quantity_limits: { min_per_order: 2, increment: 3 } },
      ],
    });
    expect(result.status).toBe(409);
    const pairs = errorsOf(result).map((item) => `${item.code}@${item.field}`);
    expect(pairs).toEqual(
      expect.arrayContaining([
        'UNIQUE@variants[1].sku',
        'INVALID@variants[2].sku',
        'INVALID_GTIN@variants[3].gtin',
        'INVALID_QUANTITY_LIMITS@variants[4].quantity_limits',
      ]),
    );
  });

  it('sanitizes the description and keeps a plain-text projection', async () => {
    const product = await createProduct({
      product_type: await single(),
      description: { blocks: [{ type: 'paragraph', data: { text: 'Soft organic cotton' } }] },
    });
    expect(product.description_plaintext).toBe('Soft organic cotton');
  });

  it('emits product.created and one variant.created per variant', async () => {
    const product = await createProduct({
      product_type: await makeType(),
      variants: [{ sku: 'EV-1' }, { sku: 'EV-2' }],
    });
    const created = (await app.eventsOf('product.created')).filter(
      (event) => event.subject_id !== undefined,
    );
    expect(created.length).toBeGreaterThan(0);
    const variantEvents = await app.eventsOf('variant.created');
    const mine = variantEvents.filter(
      (event) => (event.data as { product_id: string }).product_id === product.id,
    );
    expect(mine).toHaveLength(2);
  });
});

describe('identifiers and physical data', () => {
  it('validates GTIN check digits and reports the expected one (AC-F07-19)', async () => {
    const product = await createProduct({ product_type: await single() });
    const variant = product.variants[0] as VariantBody;
    const wrong = await patch(`/variant/${variant.id}`, { gtin: '5901234123458' });
    expect(wrong.status).toBe(422);
    expect(errorOf(wrong)).toMatchObject({
      code: 'INVALID_GTIN',
      field: 'gtin',
      details: { expected_check_digit: 7 },
    });
    const ok = await patch(`/variant/${variant.id}`, { gtin: '5901 2341-23457' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ gtin: '5901234123457', gtin_format: 'ean_13' });
  });

  it('accepts an ISBN-10 and exposes its ISBN-13 (AC-F07-20)', async () => {
    const product = await createProduct({ product_type: await single() });
    const variant = product.variants[0] as VariantBody;
    const saved = await patch(`/variant/${variant.id}`, { isbn: '0-306-40615-2' });
    expect(saved.body).toMatchObject({ isbn: '0306406152', isbn13: '9780306406157' });
    const bad = await patch(`/variant/${variant.id}`, { isbn: '0-306-40615-3' });
    expect(errorOf(bad)?.code).toBe('INVALID_ISBN');
  });

  it('warns about a duplicate GTIN without refusing it (BR-F07-24)', async () => {
    const type = await makeType();
    await createProduct({ product_type: type, variants: [{ gtin: '4006381333931' }] });
    const second = await post('/product', {
      product_type: type,
      name: 'Twin',
      variants: [{ gtin: '4006381333931' }],
    });
    expect(second.status).toBe(201);
    expect((second.body as unknown as ProductBody).warnings?.map((w) => w.code)).toContain(
      'DUPLICATE_GTIN',
    );
  });

  it('refuses inconsistent quantity limits (AC-F07-40, BR-F07-26)', async () => {
    const product = await createProduct({ product_type: await single() });
    const variant = product.variants[0] as VariantBody;
    const refused = await patch(`/variant/${variant.id}`, {
      quantity_limits: { min_per_order: 2, increment: 3 },
    });
    expect(errorOf(refused)).toMatchObject({
      code: 'INVALID_QUANTITY_LIMITS',
      field: 'quantity_limits',
    });
    const max = await patch(`/variant/${variant.id}`, {
      quantity_limits: { min_per_order: 4, max_per_order: 2 },
    });
    expect(errorOf(max)?.code).toBe('INVALID_QUANTITY_LIMITS');
    const ok = await patch(`/variant/${variant.id}`, {
      quantity_limits: { min_per_order: 2, max_per_order: 10, increment: 2 },
    });
    expect(ok.body['quantity_limits']).toMatchObject({
      min_per_order: 2,
      max_per_order: 10,
      increment: 2,
    });
  });

  it('stores weight and dimensions normalized and falls back product → type (BR-F07-25)', async () => {
    const product = await createProduct({
      product_type: await single(),
      weight: { value: '1.2', unit: 'kg' },
    });
    expect(product.weight_grams).toBe('1200');
    expect(product.weight_display).toEqual({ value: '1.2', unit: 'kg' });
    const variant = product.variants[0] as VariantBody;
    expect(variant.effective_weight_grams).toBe('1200');
    const saved = await patch(`/variant/${variant.id}`, {
      weight: { value: '2', unit: 'lb' },
      dimensions: { length: '3', width: '2', height: '1', unit: 'cm' },
    });
    expect(saved.body).toMatchObject({
      weight_grams: '907.185',
      effective_weight_grams: '907.185',
      dimensions_mm: { length: '30', width: '20', height: '10' },
    });
  });

  it('keeps SKUs unique case-insensitively among live variants (BR-F07-21)', async () => {
    const type = await single();
    const first = await createProduct({ product_type: type, variants: [{ sku: 'Soap-1' }] });
    const refused = await post('/product', {
      product_type: type,
      name: 'Dup',
      variants: [{ sku: 'SOAP-1' }],
    });
    expect(errorOf(refused)).toMatchObject({
      code: 'UNIQUE',
      field: 'variants[0].sku',
      details: { conflicting_variant: first.variants[0]?.id },
    });
  });

  it('looks products and variants up by ext:, slug: and sku: (BR-F07-28)', async () => {
    const product = await createProduct({
      product_type: await single(),
      external_reference: 'ERP-1',
      variants: [{ sku: 'LOOKUP-1', external_reference: 'ERP-1-A' }],
    });
    expect((await get('/product/ext:ERP-1')).body['id']).toBe(product.id);
    expect((await get(`/product/slug:${product.slug}`)).body['id']).toBe(product.id);
    expect((await get('/variant/sku:LOOKUP-1')).body['id']).toBe(product.variants[0]?.id);
    expect((await get('/variant/ext:ERP-1-A')).body['id']).toBe(product.variants[0]?.id);
    expect((await get('/product/ext:NOPE')).status).toBe(404);
  });
});

describe('variants', () => {
  it('adds, orders and deletes variants; the default moves and the last stays (AC-F07-25)', async () => {
    const type = await makeType();
    const product = await createProduct({ product_type: type, variants: [{ sku: 'V-A' }] });
    const added = await post('/variant', { product: product.id, sku: 'V-B' });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ sku: 'V-B', sort_order: 1, is_default: false });
    const first = product.variants[0] as VariantBody;

    const removed = await del(`/variant/${first.id}`);
    expect(removed.status).toBe(200);
    const after = (await get(`/product/${product.id}`)).body as unknown as ProductBody;
    expect(after.variants.map((variant) => variant.sku)).toEqual(['V-B']);
    expect(after.default_variant_id).toBe(added.body['id']);
    expect(after.available_variant_count).toBe(1);

    const last = await del(`/variant/${added.body['id'] as string}`);
    expect(last.status).toBe(409);
    expect(errorOf(last)?.code).toBe('LAST_VARIANT');
    // The deleted SKU is free again.
    expect((await post('/variant', { product: product.id, sku: 'V-A' })).status).toBe(201);
  });

  it('reorders variants and changes the default', async () => {
    const product = await createProduct({
      product_type: await makeType(),
      variants: [{ sku: 'R-1' }, { sku: 'R-2' }, { sku: 'R-3' }],
    });
    const [one, two, three] = product.variants as [VariantBody, VariantBody, VariantBody];
    const reordered = await post(`/product/${product.id}/reorder-variants`, {
      variant_ids: [three.id, one.id, two.id],
    });
    expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);
    expect((reordered.body as unknown as ProductBody).variants.map((v) => v.sku)).toEqual([
      'R-3',
      'R-1',
      'R-2',
    ]);
    const incomplete = await post(`/product/${product.id}/reorder-variants`, {
      variant_ids: [three.id, one.id],
    });
    expect(errorOf(incomplete)?.code).toBe('INVALID');
    const made = await post(`/product/${product.id}/set-default-variant`, { variant: two.id });
    expect(made.body['default_variant_id']).toBe(two.id);
  });

  it('checks the expected version of a variant', async () => {
    const product = await createProduct({ product_type: await single() });
    const variant = product.variants[0] as VariantBody;
    const stale = await patch(`/variant/${variant.id}`, { mpn: 'X', expected_version: 99 });
    expect(stale.status).toBe(409);
    expect(errorOf(stale)?.code).toBe('CONFLICT');
  });

  it('refuses shipping on a service and an open amount outside gift cards (AC-F07-35)', async () => {
    const service = await createProduct({ product_type: await makeType('service', false) });
    const refused = await patch(`/variant/${service.variants[0]?.id as string}`, {
      is_shipping_required: true,
    });
    expect(errorOf(refused)).toMatchObject({ code: 'INVALID', field: 'is_shipping_required' });
    const open = await patch(`/variant/${service.variants[0]?.id as string}`, {
      is_open_amount: true,
    });
    expect(errorOf(open)?.code).toBe('INVALID');
  });
});

describe('product.update', () => {
  it('patches fields, keeps the slug unless asked and emits product.updated with changes', async () => {
    const product = await createProduct({ product_type: await single(), name: 'Old Name' });
    const renamed = await patch(`/product/${product.id}`, {
      name: 'New Name',
      short_description: 'Short',
      seo: { title: 'SEO title', keywords: ['a', 'a', 'b'] },
      expected_version: product.version,
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body).toMatchObject({
      name: 'New Name',
      slug: 'old-name',
      short_description: 'Short',
    });
    expect((renamed.body['seo'] as Json)['keywords']).toEqual(['a', 'b']);
    const regenerated = await patch(`/product/${product.id}`, { regenerate_slug: true });
    expect(regenerated.body['slug']).toBe('new-name');
    const events = await app.eventsOf('product.updated');
    const mine = events.find(
      (event) => (event.data as { id: string }).id === product.id && event.changes !== null,
    );
    expect(mine).toBeDefined();
    const stale = await patch(`/product/${product.id}`, { name: 'X', expected_version: 1 });
    expect(errorOf(stale)?.code).toBe('CONFLICT');
  });

  it('refuses a duplicate external reference and an unknown reference id', async () => {
    const type = await single();
    await createProduct({ product_type: type, external_reference: 'DUP-REF' });
    const other = await createProduct({ product_type: type });
    const refused = await patch(`/product/${other.id}`, { external_reference: 'DUP-REF' });
    expect(errorOf(refused)).toMatchObject({ code: 'UNIQUE', field: 'external_reference' });
    const bad = await patch(`/product/${other.id}`, { brand: 'not-an-id' });
    expect(errorOf(bad)).toMatchObject({ code: 'INVALID', field: 'brand' });
  });
});

describe('delete and restore', () => {
  it('soft-deletes the product and its variants and frees slug and SKU (AC-F07-26)', async () => {
    const type = await single();
    const product = await createProduct({
      product_type: type,
      name: 'Doomed',
      variants: [{ sku: 'DOOMED-1' }],
    });
    const removed = await del(`/product/${product.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body['purge_after']).toEqual(expect.any(String));
    expect((await get(`/product/${product.id}`)).status).toBe(404);
    const reuse = await createProduct({
      product_type: type,
      name: 'Doomed',
      variants: [{ sku: 'DOOMED-1' }],
    });
    expect(reuse.slug).toBe('doomed');
    const deleted = await eventsOfProduct('product.deleted', product.id);
    expect(deleted).toHaveLength(1);
    expect(await eventsOfProduct('variant.deleted', product.id)).toHaveLength(1);
  });

  it('restores as a draft and suffixes a slug and SKU taken meanwhile (AC-F07-27, BR-F07-49)', async () => {
    const type = await single();
    const product = await createProduct({
      product_type: type,
      name: 'Phoenix',
      variants: [{ sku: 'PHX-1' }],
    });
    await del(`/product/${product.id}`);
    await createProduct({ product_type: type, name: 'Phoenix', variants: [{ sku: 'PHX-1' }] });
    const restored = await post(`/product/${product.id}/restore`, {});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    const body = restored.body as unknown as ProductBody;
    expect(body).toMatchObject({ status: 'draft', slug: 'phoenix-restored', deleted_at: null });
    expect(body.variants[0]?.sku).toBe('PHX-1-restored');
    expect(body.warnings?.map((w) => w.code)).toEqual(
      expect.arrayContaining(['SLUG_SUFFIXED', 'SKU_SUFFIXED']),
    );
    expect(await eventsOfProduct('product.restored', product.id)).toHaveLength(1);
  });

  it('refuses to restore after 30 days (BR-F07-49)', async () => {
    const product = await createProduct({ product_type: await single() });
    await del(`/product/${product.id}`);
    await app.inEnvironment(() =>
      db.execute(
        sql`update product set deleted_at = now() - interval '31 days' where id = ${decode(product.id)}`,
      ),
    );
    const refused = await post(`/product/${product.id}/restore`, {});
    expect(refused.status).toBe(410);
    expect(errorOf(refused)?.code).toBe('RESTORE_WINDOW_EXPIRED');
  });
});

describe('permissions', () => {
  it('lets a reader read but not write or delete', async () => {
    const product = await createProduct({ product_type: await single() });
    expect((await get(`/product/${product.id}`, reader)).status).toBe(200);
    expect((await post('/variant', { product: product.id }, reader)).status).toBe(403);
    expect((await app.call(reader, 'DELETE', `/product/${product.id}`, {})).status).toBe(403);
  });
});

import { decodePublicId } from '@commerce/contracts';
const decode = (id: string) => decodePublicId('prd', id) as string;

async function eventsOfProduct(type: string, productId: string): Promise<unknown[]> {
  const events = await app.eventsOf(type);
  return events.filter((event) => {
    const data = event.data as { id?: string; product_id?: string };
    return data.id === productId || data.product_id === productId;
  });
}

void encodePublicId;
void (null as unknown as ApiResult);
