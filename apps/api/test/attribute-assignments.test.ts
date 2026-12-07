import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F06.6 with a database and the real assignment service: replace semantics, inline creation,
 * the selection checks, the publish gate, defaults on create, `attribute.bulk_assign` and
 * `catalog.completeness` (AC-F06-36 … AC-F06-43).
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'products:publish',
  'attributes:read',
  'attributes:write',
  'attributes:delete',
  'product_types:read',
  'product_types:write',
];

let app: CatalogApp;
let token: string;
let pl: { uuid: string; id: string };

const post = (url: string, body: Json, as = token) => app.call(as, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(token, 'PATCH', url, body);
const sku = (base: string) => uniqueName(base).replace(/\s+/g, '-');
const category = () => encodePublicId('cat', randomUUID());

async function attribute(extra: Json = {}): Promise<string> {
  const made = await post('/attribute', {
    name: uniqueName('Attr'),
    input_type: 'dropdown',
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function type(input: Json): Promise<string> {
  const made = await post('/product-type', { name: uniqueName('Type'), ...input });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
type ProductBody = {
  id: string;
  version: number;
  missing_required_count: number;
  variants: { id: string; selection_signature: string | null }[];
};
async function product(body: Json): Promise<ProductBody> {
  const made = await post('/product', { name: uniqueName('Item'), ...body });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as ProductBody;
}
const choice = (attr: string, value: unknown) => ({ attribute: attr, dropdown: { value } });
const raw = (publicId: string) => decodePublicId(publicId.slice(0, 3), publicId) as string;

/** The values a product or variant holds for an attribute, in stored order. */
async function held(
  kind: 'product' | 'variant',
  ownerId: string,
  attr: string,
): Promise<{ id: string; name: string; slug: string | null }[]> {
  const table = kind === 'product' ? 'product_attribute_value' : 'variant_attribute_value';
  const column = kind === 'product' ? 'product_id' : 'variant_id';
  const found = await app.inEnvironment(() =>
    db.execute<{ id: string; name: string; slug: string | null }>(
      sql`select v.id, v.name, v.slug from ${sql.raw(table)} a join attribute_value v on v.id = a.attribute_value_id
        where a.${sql.raw(column)} = ${raw(ownerId)}::uuid and a.attribute_id = ${raw(attr)}::uuid
        order by a.sort_order`,
    ),
  );
  return found.rows;
}
async function valueCount(attr: string): Promise<number> {
  const rows = await app.inEnvironment(() =>
    db.execute<{ n: number }>(
      sql`select count(*)::int as n from attribute_value where attribute_id = ${raw(attr)}::uuid`,
    ),
  );
  return rows.rows[0]?.n ?? 0;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'assignments' });
  token = await app.seedKey(PERMISSIONS);
  pl = await app.seedChannel('PL', 'PLN');
}, 120_000);
afterAll(() => app.stop());

describe('required attributes and the publish gate', () => {
  it('saves a draft without a required attribute and refuses to activate it (AC-F06-36)', async () => {
    const material = await attribute();
    const t = await type({
      has_variants: false,
      product_attributes: [{ attribute: material, value_required_override: true }],
    });
    const draft = await product({ product_type: t, primary_category: category() });
    expect(draft.missing_required_count).toBe(1);
    expect(
      (await patch(`/product/${draft.id}`, { short_description: 'Still a draft' })).status,
    ).toBe(200);

    const refused = await post(`/product/${draft.id}/activate`, {});
    expect(refused.status).toBe(422);
    const item = errorOf(refused);
    expect(item?.code).toBe('REQUIRED_ATTRIBUTES_MISSING');
    expect((item?.details as { missing: { attribute: string }[] }).missing[0]?.attribute).toBe(
      material,
    );

    const filled = await patch(`/product/${draft.id}`, {
      attributes: [choice(material, { new: 'Cotton' })],
    });
    expect(filled.status, JSON.stringify(filled.body)).toBe(200);
    expect(filled.body['missing_required_count']).toBe(0);
    expect((await post(`/product/${draft.id}/activate`, {})).status).toBe(200);
  });

  it('lists a variant that lacks a required attribute when it becomes purchasable (AC-F06-39)', async () => {
    const model = await attribute({ input_type: 'plain_text' });
    const t = await type({
      has_variants: true,
      variant_attributes: [{ attribute: model, value_required_override: true }],
    });
    const item = await product({
      product_type: t,
      primary_category: category(),
      variants: [{ sku: sku('NOMODEL') }],
    });
    const variantId = item.variants[0]?.id as string;
    const listedProduct = await post(`/product/${item.id}/update-channel-listings`, {
      add_or_update: [{ channel: pl.id }],
    });
    expect(listedProduct.status, JSON.stringify(listedProduct.body)).toBe(200);
    const refused = await post(`/variant/${variantId}/update-channel-listings`, {
      add_or_update: [{ channel: pl.id, price: '10.00' }],
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    const error = errorOf(refused);
    expect(error?.code).toBe('REQUIRED_ATTRIBUTES_MISSING');
    expect(
      (error?.details as { missing: { owner: string }[] }).missing.map((entry) => entry.owner),
    ).toContain(variantId);

    const set = await patch(`/variant/${variantId}`, {
      attributes: [{ attribute: model, plain_text: 'MX-100' }],
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const listed = await post(`/variant/${variantId}/update-channel-listings`, {
      add_or_update: [{ channel: pl.id, price: '10.00' }],
    });
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  });
});

describe('selection attributes', () => {
  async function apparel() {
    const color = await attribute();
    const size = await attribute();
    const t = await type({
      has_variants: true,
      variant_attributes: [
        { attribute: color, is_variant_selection: true },
        { attribute: size, is_variant_selection: true },
      ],
    });
    return { color, size, t };
  }

  it('refuses a variant without every option, even in a draft (AC-F06-37)', async () => {
    const { color, size, t } = await apparel();
    const half = await post('/product', {
      product_type: t,
      name: 'Half',
      variants: [{ sku: sku('HALF'), attributes: [choice(color, { new: 'Navy' })] }],
    });
    expect(half.status).toBe(422);
    expect(errorOf(half)).toMatchObject({
      code: 'VARIANT_SELECTION_INCOMPLETE',
      field: 'variants[0].attributes',
    });
    expect(size).toBeTruthy();
  });

  it('refuses a duplicate combination and names the existing variant (AC-F06-38)', async () => {
    const { color, size, t } = await apparel();
    const combo = (sku: string) => ({
      sku,
      attributes: [choice(color, { new: 'Navy' }), choice(size, { new: 'M' })],
    });
    const created = await product({ product_type: t, variants: [combo(sku('NM'))] });
    const first = created.variants[0];
    expect(first?.selection_signature).toMatch(/^[0-9a-f]{40}$/);
    // The inline values were created once and reused by the second write.
    const again = await post('/variant', { product: created.id, ...combo(sku('NM2')) });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toMatchObject({
      code: 'DUPLICATE_VARIANT_COMBINATION',
      details: { existing_variant: first?.id },
    });
    const other = await post('/variant', {
      product: created.id,
      sku: sku('NL'),
      attributes: [choice(color, 'slug:navy'), choice(size, { new: 'L' })],
    });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
  });
});

describe('writing values', () => {
  it('refuses an attribute that is not in the product type (AC-F06-40)', async () => {
    const outside = await attribute();
    const t = await type({ has_variants: false });
    const refused = await post('/product', {
      product_type: t,
      name: 'Outside',
      attributes: [choice(outside, { new: 'X' })],
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: 'ATTRIBUTE_NOT_IN_PRODUCT_TYPE',
      field: 'attributes[0].attribute',
    });
  });

  it('keeps the order of multiselect values (AC-F06-41) and replaces per attribute (BR-F06-32)', async () => {
    const fabric = await attribute({ input_type: 'multiselect' });
    const care = await attribute({ input_type: 'plain_text' });
    const t = await type({
      has_variants: false,
      product_attributes: [{ attribute: fabric }, { attribute: care }],
    });
    const item = await product({
      product_type: t,
      attributes: [
        { attribute: fabric, multiselect: { values: [{ new: 'Elastane' }, { new: 'Cotton' }] } },
        { attribute: care, plain_text: 'Wash at 30' },
      ],
    });
    expect((await held('product', item.id, fabric)).map((row) => row.name)).toEqual([
      'Elastane',
      'Cotton',
    ]);
    const reordered = await patch(`/product/${item.id}`, {
      attributes: [
        { attribute: fabric, multiselect: { values: ['slug:cotton', 'slug:elastane'] } },
      ],
    });
    expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);
    expect((await held('product', item.id, fabric)).map((row) => row.name)).toEqual([
      'Cotton',
      'Elastane',
    ]);
    // The attribute the update did not mention is untouched.
    expect((await held('product', item.id, care)).map((row) => row.name)).toEqual(['Wash at 30']);
    // null clears; an owned value row goes with it.
    const cleared = await patch(`/product/${item.id}`, {
      attributes: [{ attribute: care, plain_text: null }],
    });
    expect(cleared.status).toBe(200);
    expect(await held('product', item.id, care)).toEqual([]);
  });

  it('assigns the existing value instead of creating one for a name that exists (AC-F06-42)', async () => {
    const color = await attribute({ input_config: { allow_inline_values: true } });
    await post('/attribute-value', { attribute: color, name: 'Burgundy' }).catch(() => undefined);
    const t = await type({ has_variants: false, product_attributes: [{ attribute: color }] });
    const first = await product({
      product_type: t,
      attributes: [choice(color, { new: 'burgundy' })],
    });
    const before = await valueCount(color);
    const second = await product({
      product_type: t,
      attributes: [choice(color, { new: 'BURGUNDY' })],
    });
    expect(await valueCount(color)).toBe(before);
    expect((await held('product', second.id, color))[0]?.id).toBe(
      (await held('product', first.id, color))[0]?.id,
    );
    const created = (await app.eventsOf('attribute.value.created')).filter(
      (event) => (event.data as { source?: string }).source === 'inline',
    );
    expect(created.length).toBeGreaterThan(0);
  });

  it('checks inline creation permission and the attribute switch', async () => {
    const closed = await attribute({ input_config: { allow_inline_values: false } });
    const open = await attribute({
      input_config: {
        allow_inline_values: true,
        inline_values_require_permission: 'attributes:write',
      },
    });
    const t = await type({
      has_variants: false,
      product_attributes: [{ attribute: closed }, { attribute: open }],
    });
    const refused = await post('/product', {
      product_type: t,
      name: 'Closed',
      attributes: [choice(closed, { new: 'Nope' })],
    });
    expect(errorOf(refused)?.code).toBe('INLINE_VALUE_CREATION_DISABLED');
    const writer = await app.seedKey(['products:read', 'products:write']);
    const denied = await post(
      '/product',
      { product_type: t, name: 'Denied', attributes: [choice(open, { new: 'Nope' })] },
      writer,
    );
    expect(denied.status).toBe(403);
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');
  });

  it('rejects a value of another attribute and a wrong input key', async () => {
    const a = await attribute();
    const b = await attribute();
    const t = await type({ has_variants: false, product_attributes: [{ attribute: a }] });
    const valueOfB = await post('/attribute-value', { attribute: b, name: 'Elsewhere' });
    expect(valueOfB.status, JSON.stringify(valueOfB.body)).toBe(201);
    const wrongValue = await post('/product', {
      product_type: t,
      name: 'Wrong',
      attributes: [choice(a, valueOfB.body['id'])],
    });
    expect(errorOf(wrongValue)?.code).toBe('VALUE_NOT_IN_ATTRIBUTE');
    const wrongKey = await post('/product', {
      product_type: t,
      name: 'Key',
      attributes: [{ attribute: a, plain_text: 'x' }],
    });
    expect(errorOf(wrongKey)?.code).toBe('ATTRIBUTE_VALUE_INVALID');
  });
});

describe('defaults on create (AC-F06-43)', () => {
  it('applies the default on create only, and null clears it', async () => {
    const fit = await attribute();
    const regular = await post('/attribute-value', { attribute: fit, name: 'Regular' });
    expect(regular.status, JSON.stringify(regular.body)).toBe(201);
    const set = await patch(`/attribute/${fit}`, {
      default_value: { dropdown: { value: regular.body['id'] } },
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const t = await type({ has_variants: false, product_attributes: [{ attribute: fit }] });

    const item = await product({ product_type: t });
    expect((await held('product', item.id, fit)).map((row) => row.name)).toEqual(['Regular']);

    const cleared = await patch(`/product/${item.id}`, {
      attributes: [{ attribute: fit, dropdown: null }],
    });
    expect(cleared.status).toBe(200);
    expect(await held('product', item.id, fit)).toEqual([]);
    // An update that does not mention it never re-applies the default.
    await patch(`/product/${item.id}`, { short_description: 'Changed' });
    expect(await held('product', item.id, fit)).toEqual([]);

    // An explicit null on create is respected (BR-F06-37).
    const explicit = await product({
      product_type: t,
      attributes: [{ attribute: fit, dropdown: null }],
    });
    expect(await held('product', explicit.id, fit)).toEqual([]);
  });
});

describe('bulk assign and completeness', () => {
  it('sets, adds and removes values on many products and reports failures per owner', async () => {
    const material = await attribute({ input_type: 'multiselect' });
    const t = await type({ has_variants: false, product_attributes: [{ attribute: material }] });
    const other = await type({ has_variants: false });
    const one = await product({ product_type: t });
    const two = await product({ product_type: t });
    const outside = await product({ product_type: other });

    const replaced = await post('/attribute/bulk-assign', {
      attribute: material,
      owner_kind: 'product',
      owner_ids: [one.id, two.id, outside.id],
      value_input: { multiselect: { values: [{ new: 'Cotton' }] } },
    });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    const results = replaced.body['results'] as {
      owner: string;
      updated: boolean;
      errors: { code: string }[];
    }[];
    expect(results.map((result) => result.updated)).toEqual([true, true, false]);
    expect(results[2]?.errors[0]?.code).toBe('ATTRIBUTE_NOT_IN_PRODUCT_TYPE');
    expect(replaced.body['updated_count']).toBe(2);

    const added = await post('/attribute/bulk-assign', {
      attribute: material,
      owner_kind: 'product',
      owner_ids: [one.id],
      mode: 'add',
      value_input: { multiselect: { values: [{ new: 'Linen' }, 'slug:cotton'] } },
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect((await held('product', one.id, material)).map((row) => row.name)).toEqual([
      'Cotton',
      'Linen',
    ]);
    const removed = await post('/attribute/bulk-assign', {
      attribute: material,
      owner_kind: 'product',
      owner_ids: [one.id],
      mode: 'remove',
      value_input: { multiselect: { values: ['slug:cotton'] } },
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect((await held('product', one.id, material)).map((row) => row.name)).toEqual(['Linen']);
    expect((await held('product', two.id, material)).map((row) => row.name)).toEqual(['Cotton']);
    const audits = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'attribute.bulk_assign'`),
    );
    expect(audits.length).toBeGreaterThan(0);
  });

  it('evaluates completeness of products and variants', async () => {
    const material = await attribute();
    const model = await attribute({ input_type: 'plain_text' });
    const t = await type({
      has_variants: true,
      product_attributes: [{ attribute: material, value_required_override: true }],
      variant_attributes: [{ attribute: model, value_required_override: true }],
    });
    const item = await product({
      product_type: t,
      variants: [{ sku: sku('COMP') }],
    });
    const variantId = item.variants[0]?.id as string;
    const result = await post('/catalog/completeness', { owner_ids: [item.id, variantId] });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const items = result.body['items'] as {
      owner: string;
      incomplete: boolean;
      missing: { attribute: string; level: string }[];
    }[];
    expect(items[0]).toMatchObject({ owner: item.id, incomplete: true });
    expect(items[0]?.missing.map((entry) => entry.attribute)).toEqual([material]);
    expect(items[1]?.missing).toEqual([
      expect.objectContaining({ attribute: model, level: 'variant' }),
    ]);

    await patch(`/variant/${variantId}`, { attributes: [{ attribute: model, plain_text: 'A-1' }] });
    await patch(`/product/${item.id}`, { attributes: [choice(material, { new: 'Wool' })] });
    const done = await post('/catalog/completeness', { owner_ids: [item.id] });
    expect((done.body['items'] as { incomplete: boolean }[])[0]?.incomplete).toBe(false);
  });
});

describe('storage invariants', () => {
  it('keeps one row for a single-valued attribute and counts usage', async () => {
    const color = await attribute();
    const t = await type({ has_variants: false, product_attributes: [{ attribute: color }] });
    const item = await product({ product_type: t, attributes: [choice(color, { new: 'Teal' })] });
    const [teal] = await held('product', item.id, color);
    const usage = await app.inEnvironment(() =>
      db
        .select({ usage: schema.attributeValue.usage_count })
        .from(schema.attributeValue)
        .where(sql`${schema.attributeValue.id} = ${teal?.id as string}`),
    );
    expect(usage[0]?.usage).toBe(1);
    // A second row for the same single-valued attribute is refused at commit.
    const sibling = await post('/attribute-value', { attribute: color, name: 'Coral' });
    await expect(
      app.inEnvironment(() =>
        db.execute(
          sql`insert into product_attribute_value (environment_id, product_id, attribute_id, attribute_value_id)
            values (${app.env.id}::uuid, ${raw(item.id)}::uuid, ${raw(color)}::uuid, ${raw(sibling.body['id'] as string)}::uuid)`,
        ),
      ),
    ).rejects.toThrow();
  });
});
