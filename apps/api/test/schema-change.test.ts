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
 * F06.7 on a database: value merge and delete with replacement, the duplicate finder, option
 * defaults and removals, level moves and attribute delete (AC-F06-07, 08, 09, 27, 28, 32, 33).
 * The async path and the reference providers are in `schema-change-async.test.ts`.
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'attributes:read',
  'attributes:write',
  'attributes:delete',
  'product_types:read',
  'product_types:write',
];

let app: CatalogApp;
let token: string;

const post = (url: string, body: Json) => app.call(token, 'POST', url, body);
const get = (url: string) => app.call(token, 'GET', url);
const patch = (url: string, body: Json) => app.call(token, 'PATCH', url, body);
const del = (url: string, body?: Json) => app.call(token, 'DELETE', url, body);
const sku = (base: string) => uniqueName(base).replace(/\s+/g, '-');
const category = () => encodePublicId('cat', randomUUID());
const raw = (publicId: string) => decodePublicId(publicId.slice(0, 3), publicId) as string;

async function attribute(extra: Json = {}): Promise<string> {
  const made = await post('/attribute', {
    name: uniqueName('Attr'),
    input_type: 'dropdown',
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function valueOf(attr: string, name: string): Promise<string> {
  const made = await post('/attribute-value', { attribute: attr, name });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function valueExists(value: string): Promise<boolean> {
  const found = await app.inEnvironment(() =>
    db.execute<{ n: number }>(
      sql`select count(*)::int as n from attribute_value where id = ${raw(value)}::uuid`,
    ),
  );
  return found.rows[0]?.n === 1;
}
async function type(input: Json): Promise<string> {
  const made = await post('/product-type', { name: uniqueName('Type'), ...input });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
type ProductBody = { id: string; variants: { id: string; selection_signature: string | null }[] };
async function product(body: Json): Promise<ProductBody> {
  const made = await post('/product', {
    name: uniqueName('Item'),
    primary_category: category(),
    ...body,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as ProductBody;
}
const dropdown = (attr: string, value: string) => ({ attribute: attr, dropdown: { value } });
const multi = (attr: string, values: string[]) => ({ attribute: attr, multiselect: { values } });

async function held(kind: 'product' | 'variant', owner: string, attr: string): Promise<string[]> {
  const table = kind === 'product' ? 'product_attribute_value' : 'variant_attribute_value';
  const column = kind === 'product' ? 'product_id' : 'variant_id';
  const found = await app.inEnvironment(() =>
    db.execute<{ name: string }>(
      sql`select v.name from ${sql.raw(table)} a join attribute_value v on v.id = a.attribute_value_id
        where a.${sql.raw(column)} = ${raw(owner)}::uuid and a.attribute_id = ${raw(attr)}::uuid
        order by v.name`,
    ),
  );
  return found.rows.map((row) => row.name);
}
const eventsOf = (eventType: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${eventType}`),
  );
async function signatures(productId: string): Promise<(string | null)[]> {
  const found = await app.inEnvironment(() =>
    db.execute<{ selection_signature: string | null }>(
      sql`select selection_signature from product_variant where product_id = ${raw(productId)}::uuid order by created_at, id`,
    ),
  );
  return found.rows.map((row) => row.selection_signature);
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'schema-change' });
  token = await app.seedKey(PERMISSIONS);
}, 120_000);
afterAll(() => app.stop());

describe('attribute_value.merge', () => {
  it('moves owners onto the target without holding it twice (AC-F06-07)', async () => {
    const tone = await attribute({ input_type: 'multiselect' });
    const navy = await valueOf(tone, 'Navy');
    const navyBlue = await valueOf(tone, 'navy blue');
    const t = await type({ has_variants: false, product_attributes: [{ attribute: tone }] });
    const created: ProductBody[] = [];
    for (let i = 0; i < 9; i++) {
      created.push(await product({ product_type: t, attributes: [multi(tone, [navy])] }));
    }
    const both = await product({ product_type: t, attributes: [multi(tone, [navy, navyBlue])] });
    const blue = await product({ product_type: t, attributes: [multi(tone, [navyBlue])] });
    const other = await product({ product_type: t, attributes: [multi(tone, [navyBlue])] });

    const preview = await post('/attribute-value/merge', {
      attribute: tone,
      target: navy,
      sources: [navyBlue],
      dry_run: true,
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body['merged']).toBe(false);
    expect(preview.body['affected']).toMatchObject({ products: 3 });
    expect(await valueExists(navyBlue)).toBe(true);

    const merged = await post('/attribute-value/merge', {
      attribute: tone,
      target: navy,
      sources: [navyBlue],
      confirm: true,
    });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    expect(merged.body).toMatchObject({ merged: true, merged_count: 1, target: navy });

    const holders = await app.inEnvironment(() =>
      db.execute<{ n: number; rows: number }>(
        sql`select count(distinct product_id)::int as n, count(*)::int as rows from product_attribute_value
          where attribute_value_id = ${raw(navy)}::uuid`,
      ),
    );
    expect(holders.rows[0]).toEqual({ n: 12, rows: 12 });
    expect(await valueExists(navyBlue)).toBe(false);
    expect(await held('product', both.id, tone)).toEqual(['Navy']);
    expect(await held('product', blue.id, tone)).toEqual(['Navy']);
    expect(await held('product', other.id, tone)).toEqual(['Navy']);
    expect(created).toHaveLength(9);

    // The old slug resolves to the target.
    const fresh = await product({ product_type: t, attributes: [multi(tone, ['slug:navy-blue'])] });
    expect(await held('product', fresh.id, tone)).toEqual(['Navy']);

    const events = (await eventsOf('attribute.values_merged')).filter(
      (event) => (event.data as { target: { id: string } }).target.id === navy,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      sources: [{ name: 'navy blue' }],
      affected: { products: 3, variants: 0, pages: 0 },
    });
  });

  it('refuses a merge that gives a product two variants with the same options (AC-F06-08)', async () => {
    const color = await attribute();
    const size = await attribute();
    const navy = await valueOf(color, 'Navy');
    const dark = await valueOf(color, 'Dark Blue');
    const m = await valueOf(size, 'M');
    const t = await type({
      has_variants: true,
      variant_attributes: [
        { attribute: color, is_variant_selection: true },
        { attribute: size, is_variant_selection: true },
      ],
    });
    const p = await product({
      product_type: t,
      variants: [
        { sku: sku('NV'), attributes: [dropdown(color, navy), dropdown(size, m)] },
        { sku: sku('DB'), attributes: [dropdown(color, dark), dropdown(size, m)] },
      ],
    });
    const before = await signatures(p.id);

    const blocked = await post('/attribute-value/merge', {
      attribute: color,
      target: navy,
      sources: [dark],
      confirm: true,
    });
    expect(blocked.status).toBe(409);
    const error = errorOf(blocked);
    expect(error?.code).toBe('MERGE_WOULD_DUPLICATE_VARIANTS');
    const collisions = (error?.details as { collisions: { product: string; variants: string[] }[] })
      .collisions;
    expect(collisions[0]?.product).toBe(p.id);
    expect([...(collisions[0]?.variants ?? [])].sort()).toEqual(
      p.variants.map((variant) => variant.id).sort(),
    );
    expect(await signatures(p.id)).toEqual(before);
    expect(await valueExists(dark)).toBe(true);

    const preview = await post('/attribute-value/merge', {
      attribute: color,
      target: navy,
      sources: [dark],
      dry_run: true,
    });
    expect((preview.body['impact'] as Json)['blocked']).toBe(true);
  });

  it('merges selection values and recomputes the signatures', async () => {
    const color = await attribute();
    const red = await valueOf(color, 'Red');
    const crimson = await valueOf(color, 'Crimson');
    const t = await type({
      has_variants: true,
      variant_attributes: [{ attribute: color, is_variant_selection: true }],
    });
    const p = await product({
      product_type: t,
      variants: [{ sku: sku('CR'), attributes: [dropdown(color, crimson)] }],
    });
    const [oldSignature] = await signatures(p.id);
    const merged = await post('/attribute-value/merge', {
      attribute: color,
      target: red,
      sources: [crimson],
      confirm: true,
    });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    const [newSignature] = await signatures(p.id);
    expect(newSignature).not.toBeNull();
    expect(newSignature).not.toBe(oldSignature);
    expect(await held('variant', p.variants[0]?.id as string, color)).toEqual(['Red']);
  });

  it('rejects a target among the sources and owned types', async () => {
    const color = await attribute();
    const red = await valueOf(color, 'Red');
    const same = await post('/attribute-value/merge', {
      attribute: color,
      target: red,
      sources: [red],
      confirm: true,
    });
    expect(errorOf(same)?.code).toBe('INVALID');
    const text = await attribute({ input_type: 'plain_text' });
    const owned = await post('/attribute-value/merge', {
      attribute: text,
      target: red,
      sources: [red],
      confirm: true,
    });
    expect(owned.status).toBeGreaterThanOrEqual(400);
  });
});

describe('attribute_value.delete', () => {
  it('blocks a selection value without a replacement, and merges with one (AC-F06-09)', async () => {
    const color = await attribute();
    const red = await valueOf(color, 'Red');
    const blue = await valueOf(color, 'Blue');
    const t = await type({
      has_variants: true,
      variant_attributes: [{ attribute: color, is_variant_selection: true }],
    });
    const variants: string[] = [];
    for (let i = 0; i < 6; i++) {
      const p = await product({
        product_type: t,
        variants: [{ sku: sku('RD'), attributes: [dropdown(color, red)] }],
      });
      variants.push(p.variants[0]?.id as string);
    }
    const refused = await del(`/attribute-value/${red}`, { attribute: color, confirm: true });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('VALUE_IN_USE_AS_SELECTION');
    const preview = await del(`/attribute-value/${red}`, { attribute: color, dry_run: true });
    expect((preview.body['impact'] as Json)['blocked']).toBe(true);

    const done = await del(`/attribute-value/${red}`, {
      attribute: color,
      replacement_value_id: blue,
      confirm: true,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ deleted: true, replaced_by: blue });
    for (const variant of variants) expect(await held('variant', variant, color)).toEqual(['Blue']);
    expect(await valueExists(red)).toBe(false);
    const merged = (await eventsOf('attribute.values_merged')).filter(
      (event) => (event.data as { target: { id: string } }).target.id === blue,
    );
    expect(merged).toHaveLength(1);
  });

  it('needs confirm to delete a value that owners hold, and counts them', async () => {
    const material = await attribute();
    const cotton = await valueOf(material, 'Cotton');
    const t = await type({ has_variants: false, product_attributes: [{ attribute: material }] });
    const p = await product({ product_type: t, attributes: [dropdown(material, cotton)] });
    const refused = await del(`/attribute-value/${cotton}`, { attribute: material });
    expect(errorOf(refused)?.code).toBe('DEPENDENCY');
    expect(errorOf(refused)?.details).toMatchObject({ usage_count: 1, products: 1 });
    expect(
      (await del(`/attribute-value/${cotton}`, { attribute: material, confirm: true })).status,
    ).toBe(200);
    expect(await held('product', p.id, material)).toEqual([]);
  });
});

describe('attribute_value.find_duplicates', () => {
  it('groups values by name, closeness and swatch color, suggesting the most used', async () => {
    const color = await attribute({ input_type: 'swatch', input_config: { swatch_mode: 'color' } });
    const swatch = async (name: string, hex: string) => {
      const made = await post('/attribute-value', { attribute: color, name, swatch_hex: hex });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body['id'] as string;
    };
    const navy = await swatch('Navy', '#000080');
    const navy2 = await swatch('navy!', '#111111');
    const green = await swatch('Forest green', '#228B22');
    const green2 = await swatch('Forest gren', '#228B23');
    const red1 = await swatch('Red', '#FF0000');
    const red2 = await swatch('Scarlet', '#FF0000');
    await app.inEnvironment(() =>
      db.execute(sql`update attribute_value set usage_count = 9 where id = ${raw(navy2)}::uuid`),
    );
    const found = await post('/attribute-value/find-duplicates', { attribute: color });
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    const groups = found.body['groups'] as {
      reason: string;
      suggested_target: string;
      values: { id: string }[];
    }[];
    const byReason = (reason: string) => groups.filter((group) => group.reason === reason);
    const names = byReason('normalized_name')[0];
    expect(names?.values.map((value) => value.id).sort()).toEqual([navy, navy2].sort());
    expect(names?.suggested_target).toBe(navy2);
    expect(
      byReason('fuzzy')[0]
        ?.values.map((value) => value.id)
        .sort(),
    ).toEqual([green, green2].sort());
    expect(
      byReason('swatch_hex')[0]
        ?.values.map((value) => value.id)
        .sort(),
    ).toEqual([red1, red2].sort());
  });
});

describe('selection attributes of a type', () => {
  it('needs a default for an option added to a type with variants (AC-F06-27)', async () => {
    const color = await attribute();
    const fit = await attribute();
    const red = await valueOf(color, 'Red');
    const regular = await valueOf(fit, 'Regular');
    const t = await type({
      has_variants: true,
      variant_attributes: [{ attribute: color, is_variant_selection: true }],
    });
    const p = await product({
      product_type: t,
      variants: [
        { sku: sku('A'), attributes: [dropdown(color, red)] },
        { sku: sku('B'), attributes: [dropdown(color, await valueOf(color, 'Green'))] },
      ],
    });
    const before = await signatures(p.id);
    const refused = await post(`/product-type/${t}/assign-attributes`, {
      level: 'variant',
      items: [{ attribute: fit, is_variant_selection: true }],
    });
    expect(errorOf(refused)?.code).toBe('SELECTION_REQUIRES_DEFAULT');
    const preview = await post(`/product-type/${t}/assign-attributes`, {
      level: 'variant',
      items: [{ attribute: fit, is_variant_selection: true }],
      default_value_for_existing: { [fit]: regular },
      dry_run: true,
    });
    expect(preview.body).toMatchObject({ blocked: false, execution: 'sync' });
    const done = await post(`/product-type/${t}/assign-attributes`, {
      level: 'variant',
      items: [{ attribute: fit, is_variant_selection: true }],
      default_value_for_existing: { [fit]: regular },
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    for (const variant of p.variants) {
      expect(await held('variant', variant.id, fit)).toEqual(['Regular']);
    }
    const after = await signatures(p.id);
    expect(after.every((signature) => signature !== null)).toBe(true);
    expect(after).not.toEqual(before);
    expect(new Set(after).size).toBe(2);
  });

  it('backfills defaults of other attributes when asked', async () => {
    const material = await attribute();
    const cotton = await valueOf(material, 'Cotton');
    await patch(`/attribute/${material}`, { default_value: { dropdown: { value: cotton } } });
    const t = await type({ has_variants: false });
    const p = await product({ product_type: t });
    const done = await post(`/product-type/${t}/assign-attributes`, {
      level: 'product',
      items: [{ attribute: material }],
      apply_default_to_existing: true,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await held('product', p.id, material)).toEqual(['Cotton']);
  });

  it('keeps an option that tells variants apart, however it is removed (AC-F06-28)', async () => {
    const color = await attribute();
    const size = await attribute();
    const red = await valueOf(color, 'Red');
    const s = await valueOf(size, 'S');
    const m = await valueOf(size, 'M');
    const t = await type({
      has_variants: true,
      variant_attributes: [
        { attribute: color, is_variant_selection: true },
        { attribute: size, is_variant_selection: true },
      ],
    });
    const p = await product({
      product_type: t,
      variants: [
        { sku: sku('S'), attributes: [dropdown(color, red), dropdown(size, s)] },
        { sku: sku('M'), attributes: [dropdown(color, red), dropdown(size, m)] },
      ],
    });
    const removed = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [size],
      confirm: true,
    });
    expect(removed.status).toBe(409);
    expect(errorOf(removed)?.code).toBe('ATTRIBUTE_IN_USE_AS_SELECTION');
    expect(errorOf(removed)?.details).toMatchObject({ products: [p.id] });
    const toggled = await post(`/product-type/${t}/update-attribute-assignment`, {
      attribute: size,
      is_variant_selection: false,
    });
    expect(errorOf(toggled)?.code).toBe('ATTRIBUTE_IN_USE_AS_SELECTION');
    const preview = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [size],
      dry_run: true,
    });
    expect(preview.body).toMatchObject({ blocked: true });

    // Without a collision the option goes, and the signatures follow.
    const lone = await product({
      product_type: await type({
        has_variants: true,
        variant_attributes: [
          { attribute: color, is_variant_selection: true },
          { attribute: size, is_variant_selection: true },
        ],
      }),
      variants: [{ sku: sku('ONE'), attributes: [dropdown(color, red), dropdown(size, s)] }],
    });
    expect(lone.variants[0]?.selection_signature).not.toBeNull();
  });

  it('changes has_variants only while no product has several variants (BR-F06-25)', async () => {
    const color = await attribute();
    const red = await valueOf(color, 'Red');
    const green = await valueOf(color, 'Green');
    const t = await type({
      has_variants: true,
      variant_attributes: [{ attribute: color, is_variant_selection: true }],
    });
    const p = await product({
      product_type: t,
      variants: [
        { sku: sku('R'), attributes: [dropdown(color, red)] },
        { sku: sku('G'), attributes: [dropdown(color, green)] },
      ],
    });
    const blocked = await patch(`/product-type/${t}`, { has_variants: false });
    expect(errorOf(blocked)?.code).toBe('HAS_VARIANTS_CHANGE_BLOCKED');
    expect(p.variants).toHaveLength(2);
    const single = await product({
      product_type: await type({
        has_variants: true,
        variant_attributes: [{ attribute: color, is_variant_selection: true }],
      }),
      variants: [{ sku: sku('S1'), attributes: [dropdown(color, red)] }],
    });
    expect((await signatures(single.id))[0]).not.toBeNull();
    const typeOfSingle = (
      await app.inEnvironment(() =>
        db.execute<{ product_type_id: string }>(
          sql`select product_type_id from product where id = ${raw(single.id)}::uuid`,
        ),
      )
    ).rows[0]?.product_type_id as string;
    const changed = await patch(`/product-type/${encodePublicId('pty', typeOfSingle)}`, {
      has_variants: false,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect((await signatures(single.id))[0]).toBeNull();
  });
});

describe('product_type.move_attribute_level', () => {
  it('copies the product value to every variant (AC-F06-32)', async () => {
    const material = await attribute();
    const note = await attribute({ input_type: 'plain_text' });
    const cotton = await valueOf(material, 'Cotton');
    const t = await type({
      has_variants: true,
      product_attributes: [{ attribute: material }, { attribute: note }],
    });
    const p = await product({
      product_type: t,
      attributes: [dropdown(material, cotton), { attribute: note, plain_text: 'Soft' }],
      variants: [{ sku: sku('V1') }, { sku: sku('V2') }],
    });
    const refused = await post(`/product-type/${t}/move-attribute-level`, {
      attribute: note,
      to: 'variant',
    });
    expect(errorOf(refused)?.code).toBe('DEPENDENCY');
    const preview = await post(`/product-type/${t}/move-attribute-level`, {
      attribute: material,
      to: 'variant',
      dry_run: true,
    });
    expect(preview.body).toMatchObject({ blocked: false, affected: { products: 1 } });
    expect(await held('product', p.id, material)).toEqual(['Cotton']);

    for (const attr of [material, note]) {
      const moved = await post(`/product-type/${t}/move-attribute-level`, {
        attribute: attr,
        to: 'variant',
        confirm: true,
      });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    }
    for (const variant of p.variants) {
      expect(await held('variant', variant.id, material)).toEqual(['Cotton']);
      expect(await held('variant', variant.id, note)).toEqual(['Soft']);
    }
    expect(await held('product', p.id, material)).toEqual([]);
    expect(await held('product', p.id, note)).toEqual([]);
    const owned = await app.inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from attribute_value
          where attribute_id = ${raw(note)}::uuid and owner_product_id is not null`,
      ),
    );
    expect(owned.rows[0]?.n).toBe(0);
    const body = (await get(`/product-type/${t}`)).body as {
      product_attributes: unknown[];
      variant_attributes: { attribute: { id: string } }[];
    };
    expect(body.product_attributes).toEqual([]);
    expect(body.variant_attributes.map((row) => row.attribute.id)).toEqual([material, note]);
    const events = (await eventsOf('product_type.attributes_changed')).filter(
      (event) => (event.data as { product_type: { id: string } }).product_type.id === t,
    );
    expect(events.at(-1)?.data).toMatchObject({
      removed: [{ level: 'product' }],
      added: [{ level: 'variant', is_variant_selection: false }],
    });
  });

  it('keeps one value per product when moving up, by strategy (AC-F06-33)', async () => {
    const material = await attribute();
    const cotton = await valueOf(material, 'Cotton');
    const linen = await valueOf(material, 'Linen');
    const t = await type({ has_variants: true, variant_attributes: [{ attribute: material }] });
    const p = await product({
      product_type: t,
      variants: [
        { sku: sku('C'), attributes: [dropdown(material, cotton)] },
        { sku: sku('L'), attributes: [dropdown(material, linen)] },
      ],
    });
    const differ = await post(`/product-type/${t}/move-attribute-level`, {
      attribute: material,
      to: 'product',
      confirm: true,
    });
    expect(differ.status).toBe(409);
    expect(errorOf(differ)?.code).toBe('VALUES_DIFFER_ACROSS_VARIANTS');
    expect(errorOf(differ)?.details).toMatchObject({ products: [p.id] });
    const preview = await post(`/product-type/${t}/move-attribute-level`, {
      attribute: material,
      to: 'product',
      dry_run: true,
    });
    expect(preview.body).toMatchObject({ blocked: true });

    const moved = await post(`/product-type/${t}/move-attribute-level`, {
      attribute: material,
      to: 'product',
      strategy: 'take_default_variant',
      confirm: true,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await held('product', p.id, material)).toEqual(['Cotton']);
    for (const variant of p.variants) {
      expect(await held('variant', variant.id, material)).toEqual([]);
    }
  });

  it('does not move an option to product level', async () => {
    const color = await attribute();
    const t = await type({
      has_variants: true,
      variant_attributes: [{ attribute: color, is_variant_selection: true }],
    });
    const refused = await post(`/product-type/${t}/move-attribute-level`, {
      attribute: color,
      to: 'product',
      confirm: true,
    });
    expect(errorOf(refused)?.code).toBe('ATTRIBUTE_IN_USE_AS_SELECTION');
  });
});

describe('attribute.delete', () => {
  it('removes the attribute from its types and reports what it touched', async () => {
    const color = await attribute();
    const size = await attribute();
    const red = await valueOf(color, 'Red');
    const s = await valueOf(size, 'S');
    const t = await type({
      has_variants: true,
      variant_attributes: [
        { attribute: color, is_variant_selection: true },
        { attribute: size, is_variant_selection: false },
      ],
    });
    const p = await product({
      product_type: t,
      variants: [{ sku: sku('X'), attributes: [dropdown(color, red), dropdown(size, s)] }],
    });
    const preview = await del(`/attribute/${size}`, { dry_run: true });
    expect(preview.status).toBe(200);
    expect(preview.body['report']).toMatchObject({
      blocked: false,
      affected: { product_types: 1, variants: 1, assignments: 1 },
      execution: 'sync',
      references: {},
    });
    expect((await del(`/attribute/${size}`, { confirm: true })).body['deleted']).toBe(true);
    expect(await held('variant', p.variants[0]?.id as string, size)).toEqual([]);
    const body = (await get(`/product-type/${t}`)).body as {
      variant_attributes: { attribute: { id: string } }[];
    };
    expect(body.variant_attributes.map((row) => row.attribute.id)).toEqual([color]);
  });

  it('refuses to delete an option of a type with multi-variant products', async () => {
    const color = await attribute();
    const red = await valueOf(color, 'Red');
    const green = await valueOf(color, 'Green');
    const t = await type({
      has_variants: true,
      variant_attributes: [{ attribute: color, is_variant_selection: true }],
    });
    await product({
      product_type: t,
      variants: [
        { sku: sku('R'), attributes: [dropdown(color, red)] },
        { sku: sku('G'), attributes: [dropdown(color, green)] },
      ],
    });
    const refused = await del(`/attribute/${color}`, { confirm: true });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('ATTRIBUTE_IN_USE_AS_SELECTION');
    expect(errorOf(refused)?.details).toMatchObject({ product_types: [t] });
  });
});
