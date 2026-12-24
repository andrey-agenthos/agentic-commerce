import type { AssignedAttribute } from '@commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/** F06.15: `attributes[]` on the admin product and variant outputs, and `attribute.usage`. */

let app: CatalogApp;
let writer: string;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'attribute-outputs' });
  writer = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'products:delete',
    'attributes:read',
    'attributes:write',
    'product_types:read',
    'product_types:write',
  ]);
}, 120_000);
afterAll(() => app.stop());

async function send(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: Json,
): Promise<Json> {
  const result = await app.call(writer, method, url, body);
  expect(result.status, JSON.stringify(result.body)).toBeLessThan(300);
  return result.body;
}

type Values = { values: { id: string; name: string }[] };
const attribute = async (body: Json) =>
  (await send('POST', '/attribute', { attribute_type: 'product_type', ...body })) as Json & {
    id: string;
  } & Values;
const held = (body: Json) => body['attributes'] as AssignedAttribute[];
const slugs = (body: Json) => held(body).map((entry) => entry.attribute.slug);

async function catalog() {
  const material = await attribute({
    name: uniqueName('Material'),
    input_type: 'multiselect',
    values: [{ name: 'Cotton' }, { name: 'Linen' }],
  });
  const weight = await attribute({
    name: uniqueName('Fabric weight'),
    input_type: 'numeric',
    unit_system: 'weight',
    unit: 'g',
    value_required: true,
  });
  const note = await attribute({
    name: uniqueName('Buyer note'),
    input_type: 'plain_text',
    visible_in_storefront: false,
  });
  const empty = await attribute({ name: uniqueName('Origin'), input_type: 'plain_text' });
  const color = await attribute({
    name: uniqueName('Color'),
    input_type: 'swatch',
    values: [
      { name: 'Navy', swatch_hex: '#1F2A44' },
      { name: 'Red', swatch_hex: '#C0202A' },
    ],
  });
  const type = await send('POST', '/product-type', {
    name: uniqueName('Hoodie'),
    kind: 'standard',
    has_variants: true,
    product_attributes: [note, weight, empty, material].map((entry) => ({ attribute: entry.id })),
    variant_attributes: [
      { attribute: color.id, is_variant_selection: true, selection_display: 'swatch' },
    ],
  });
  const product = await send('POST', '/product', {
    name: uniqueName('Hoodie'),
    product_type: type['id'],
    attributes: [
      { attribute: material.id, multiselect: { values: material.values.map((v) => v.id) } },
      { attribute: weight.id, numeric: '320' },
      { attribute: note.id, plain_text: 'Reorder in May' },
    ],
    variants: color.values.map((value) => ({
      attributes: [{ attribute: color.id, swatch: { value: value.id } }],
    })),
  });
  return { material, weight, note, empty, color, type, product };
}

describe('attributes on product and variant outputs', () => {
  it('lists what the product holds in type order, hidden attributes included (AC-F06-58)', async () => {
    const { product, note, weight, material } = await catalog();
    const read = await send('GET', `/product/${product['id'] as string}`);
    expect(slugs(read)).toEqual([note['slug'], weight['slug'], material['slug']]);
    const [first, second, third] = held(read);
    expect(first?.values[0]).toMatchObject({ plain_text: 'Reorder in May' });
    expect(second).toMatchObject({
      attribute: { input_type: 'numeric', unit: 'g', required: true, is_variant_selection: false },
      values: [{ numeric: { value: '320', unit: 'g' } }],
    });
    expect(third?.display_value).toBe('Cotton, Linen');
    expect(third?.values.map((value) => value.id)).toEqual(material.values.map((v) => v.id));
    // The write answers the same shape as the read.
    expect(held(product)).toEqual(held(read));
  });

  it('gives each variant its own options (AC-F06-59)', async () => {
    const { product, color } = await catalog();
    const read = await send('GET', `/product/${product['id'] as string}`);
    const variants = read['variants'] as Json[];
    expect(variants.map((variant) => held(variant)[0]?.display_value)).toEqual(['Navy', 'Red']);
    const one = await send('GET', `/variant/${variants[1]?.['id'] as string}`);
    expect(held(one)).toMatchObject([
      {
        attribute: { id: color.id, is_variant_selection: true, selection_display: 'swatch' },
        values: [{ name: 'Red', is_archived: false, swatch: { hex: '#C0202A' } }],
      },
    ]);
    const list = await send('GET', `/variant?product=${product['id'] as string}`);
    const items = list['items'] as Json[];
    const listed = items.filter((item) => variants.some((variant) => variant['id'] === item['id']));
    expect(listed.map((item) => held(item)[0]?.display_value).sort()).toEqual(['Navy', 'Red']);
  });

  it('drops a cleared attribute and leaves the others alone (AC-F06-64)', async () => {
    const { product, note, weight, material } = await catalog();
    const updated = await send('PATCH', `/product/${product['id'] as string}`, {
      attributes: [
        { attribute: note.id, plain_text: null },
        { attribute: weight.id, numeric: '280' },
      ],
    });
    expect(slugs(updated)).toEqual([weight['slug'], material['slug']]);
    expect(held(updated)[0]?.values[0]?.numeric?.value).toBe('280');
  });
});

describe('attribute.usage (AC-F06-60)', () => {
  const usage = (id: string) => send('GET', `/attribute/${id}/usage`);

  it('lists the types with their level and counts distinct owners', async () => {
    const { material, color, type, product } = await catalog();
    const other = await send('POST', '/product-type', {
      name: uniqueName('Poster'),
      kind: 'standard',
      has_variants: false,
      product_attributes: [{ attribute: color.id }],
    });
    const found = await usage(color.id);
    expect(found).toMatchObject({ products: 0, variants: 2, published_products: 0 });
    expect(found['product_types']).toEqual([
      {
        id: type['id'],
        name: type['name'],
        level: 'variant',
        is_variant_selection: true,
        required: true,
        product_count: 1,
      },
      expect.objectContaining({
        id: other['id'],
        level: 'product',
        is_variant_selection: false,
        product_count: 0,
      }),
    ]);
    // Two values on one product are one product; the trash does not count.
    expect(await usage(material.id)).toMatchObject({ products: 1, variants: 0 });
    await send('DELETE', `/product/${product['id'] as string}`, {});
    expect(await usage(material.id)).toMatchObject({ products: 0 });
  });
});
