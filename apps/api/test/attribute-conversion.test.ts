import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SchemaChangeEngine,
  type SchemaChangeJob,
  type SchemaChangeQueue,
} from '../src/attributes/schema-change.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F06.8 on a database: the §8.10 conversion matrix, unit change (§8.11) and
 * `attribute.validate_existing` (AC-F06-20, 21, 22, BR-F06-08).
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

class RecordingQueue implements SchemaChangeQueue {
  readonly jobs: { id: string; job: SchemaChangeJob }[] = [];
  enqueue(job: SchemaChangeJob): Promise<string> {
    const id = `bop_conv${String(this.jobs.length + 1)}`;
    this.jobs.push({ id, job });
    return Promise.resolve(id);
  }
}

const queue = new RecordingQueue();
const engine = new SchemaChangeEngine({ queue, syncLimit: 150 });
let app: CatalogApp;
let token: string;

const post = (url: string, body: Json) => app.call(token, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(token, 'PATCH', url, body);
const get = (url: string) => app.call(token, 'GET', url);
const category = () => encodePublicId('cat', randomUUID());
const raw = (publicId: string) => decodePublicId(publicId.slice(0, 3), publicId) as string;
const sku = (base: string) => uniqueName(base).replace(/\s+/g, '-');

async function attribute(extra: Json = {}): Promise<string> {
  const made = await post('/attribute', {
    name: uniqueName('Attr'),
    input_type: 'dropdown',
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function valueOf(attr: string, name: string, extra: Json = {}): Promise<string> {
  const made = await post('/attribute-value', { attribute: attr, name, ...extra });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function type(input: Json): Promise<string> {
  const made = await post('/product-type', { name: uniqueName('Type'), ...input });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function product(body: Json): Promise<{ id: string; variants: { id: string }[] }> {
  const made = await post('/product', {
    name: uniqueName('Item'),
    primary_category: category(),
    ...body,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as { id: string; variants: { id: string }[] };
}
const convert = (id: string, body: Json) => post(`/attribute/${id}/convert-input-type`, body);
const unit = (id: string, body: Json) => post(`/attribute/${id}/change-unit`, body);

type Held = {
  name: string;
  kind: string;
  text: string | null;
  numeric: string | null;
  base: string | null;
};
async function held(productId: string, attr: string): Promise<Held[]> {
  const found = await app.inEnvironment(() =>
    db.execute<Held>(
      sql`select v.name, v.value_kind as kind, v.plain_text as text,
          v.numeric_value::text as numeric, v.numeric_value_base::text as base
        from product_attribute_value a join attribute_value v on v.id = a.attribute_value_id
        where a.product_id = ${raw(productId)}::uuid and a.attribute_id = ${raw(attr)}::uuid
        order by v.name`,
    ),
  );
  return found.rows;
}
async function row(id: string) {
  const found = await app.inEnvironment(() =>
    db.execute<{
      input_type: string;
      unit_system: string;
      unit: string | null;
      value_count: number;
      input_config: Record<string, unknown>;
      filterable_in_storefront: boolean;
    }>(
      sql`select input_type, unit_system, unit, value_count, input_config, filterable_in_storefront
        from attribute where id = ${raw(id)}::uuid`,
    ),
  );
  return found.rows[0];
}
async function valueRows(attr: string) {
  const found = await app.inEnvironment(() =>
    db.execute<{ name: string; kind: string; slug: string | null; swatch_hex: string | null }>(
      sql`select name, value_kind as kind, slug, swatch_hex from attribute_value
        where attribute_id = ${raw(attr)}::uuid order by name`,
    ),
  );
  return found.rows;
}
const eventsOf = (eventType: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${eventType}`),
  );

/** A product of a type without variants that holds `entries` of `attr`. */
async function simple(attr: string, entry: (typeId: string) => Json) {
  const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
  return { type: t, product: await product({ product_type: t, attributes: [entry(t)] }) };
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'attribute-conversion',
    attributes: { schemaChange: engine },
  });
  token = await app.seedKey(PERMISSIONS);
}, 120_000);
afterAll(() => app.stop());

describe('dropdown and multiselect', () => {
  it('keeps the value of every product when a dropdown becomes a multiselect (AC-F06-20)', async () => {
    const attr = await attribute();
    const red = await valueOf(attr, 'Red');
    const blue = await valueOf(attr, 'Blue');
    const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
    const products: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const made = await product({
        product_type: t,
        attributes: [{ attribute: attr, dropdown: { value: i % 2 === 0 ? red : blue } }],
      });
      products.push(made.id);
    }

    const preview = await convert(attr, { to_input_type: 'multiselect', dry_run: true });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({
      applied: false,
      report: { blocked: false, execution: 'sync', affected: { assignments: 100, products: 100 } },
    });
    expect((await row(attr))?.input_type).toBe('dropdown');

    const unconfirmed = await convert(attr, { to_input_type: 'multiselect' });
    expect(unconfirmed.status).toBe(409);
    expect(errorOf(unconfirmed)?.code).toBe('DEPENDENCY');

    const done = await convert(attr, { to_input_type: 'multiselect', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({
      applied: true,
      attribute: { input_type: 'multiselect' },
    });
    expect((await row(attr))?.input_type).toBe('multiselect');
    expect((await valueRows(attr)).map((entry) => entry.kind)).toEqual([
      'multiselect',
      'multiselect',
    ]);
    for (const [i, id] of products.entries()) {
      const names = (await held(id, attr)).map((entry) => entry.name);
      expect(names, `product ${String(i)}`).toEqual([i % 2 === 0 ? 'Red' : 'Blue']);
    }

    const events = (await eventsOf('attribute.updated')).filter(
      (event) => (event.data as { id: string }).id === attr,
    );
    expect(events.at(-1)?.changes).toMatchObject({ input_type: ['dropdown', 'multiselect'] });
  }, 120_000);

  it('refuses multiselect to dropdown while owners hold several values (AC-F06-21)', async () => {
    const attr = await attribute({ input_type: 'multiselect' });
    const a = await valueOf(attr, 'A');
    const b = await valueOf(attr, 'B');
    const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
    const crowded: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      crowded.push(
        (
          await product({
            product_type: t,
            attributes: [{ attribute: attr, multiselect: { values: [a, b] } }],
          })
        ).id,
      );
    }
    const single = await product({
      product_type: t,
      attributes: [{ attribute: attr, multiselect: { values: [a] } }],
    });

    const preview = await convert(attr, { to_input_type: 'dropdown', dry_run: true });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const report = preview.body['report'] as {
      blocked: boolean;
      blocking_reasons: { code: string; details: { owners: { id: string }[]; count: number } }[];
    };
    expect(report.blocked).toBe(true);
    expect(report.blocking_reasons[0]?.code).toBe('CONVERSION_DATA_LOSS');
    expect(report.blocking_reasons[0]?.details.count).toBe(4);
    expect(report.blocking_reasons[0]?.details.owners.map((owner) => owner.id).sort()).toEqual(
      [...crowded].sort(),
    );

    const refused = await convert(attr, { to_input_type: 'dropdown', confirm: true });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('CONVERSION_DATA_LOSS');
    expect((await row(attr))?.input_type).toBe('multiselect');

    // Once nobody holds two values the conversion goes through.
    for (const id of crowded) {
      const cleared = await patch(`/product/${id}`, {
        attributes: [{ attribute: attr, multiselect: { values: [a] } }],
      });
      expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    }
    const ok = await convert(attr, { to_input_type: 'dropdown', confirm: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await held(single.id, attr)).map((entry) => entry.name)).toEqual(['A']);
  });

  it('keeps an attribute that tells variants apart a dropdown, swatch, boolean or numeric', async () => {
    const color = await attribute();
    await valueOf(color, 'Red');
    await type({
      has_variants: true,
      variant_attributes: [{ attribute: color, is_variant_selection: true }],
    });
    const blocked = await convert(color, { to_input_type: 'multiselect', confirm: true });
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked)?.code).toBe('ATTRIBUTE_IN_USE_AS_SELECTION');
    const fine = await convert(color, { to_input_type: 'swatch', confirm: true });
    expect(fine.status, JSON.stringify(fine.body)).toBe(200);
  });

  it('refuses a pair outside the matrix', async () => {
    const attr = await attribute();
    const refused = await convert(attr, { to_input_type: 'date', confirm: true });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('INPUT_TYPE_CONVERSION_NOT_ALLOWED');
    const same = await convert(attr, { to_input_type: 'dropdown', dry_run: true });
    expect((same.body['report'] as { blocked: boolean }).blocked).toBe(true);
  });

  it('turns a dropdown into a swatch with a placeholder color and back', async () => {
    const attr = await attribute({ filterable_in_storefront: true });
    await valueOf(attr, 'Plain');
    const preview = await convert(attr, { to_input_type: 'swatch', dry_run: true });
    expect(
      (preview.body['report'] as { warnings: { code: string }[] }).warnings.map((w) => w.code),
    ).toEqual(['SWATCH_PLACEHOLDER_COLOR']);
    const done = await convert(attr, { to_input_type: 'swatch', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await valueRows(attr)).toEqual([
      { name: 'Plain', kind: 'swatch', slug: 'plain', swatch_hex: '#CCCCCC' },
    ]);
    expect((await row(attr))?.input_config).toMatchObject({ swatch_mode: 'color_or_image' });

    const back = await convert(attr, { to_input_type: 'dropdown', confirm: true });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await valueRows(attr)).toEqual([
      { name: 'Plain', kind: 'dropdown', slug: 'plain', swatch_hex: null },
    ]);
  });

  it('turns a reference into a multi reference only while it holds one value', async () => {
    const single = await attribute({ input_type: 'reference', entity_type: 'category' });
    const done = await convert(single, { to_input_type: 'multi_reference', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await row(single))?.input_type).toBe('multi_reference');
    const back = await convert(single, { to_input_type: 'reference', confirm: true });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
  });
});

describe('free text', () => {
  it('wraps plain text in paragraphs, and takes formatting off again only when confirmed lossy', async () => {
    const attr = await attribute({ input_type: 'plain_text', input_config: { multiline: true } });
    const { product: p } = await simple(attr, () => ({
      attribute: attr,
      plain_text: 'First <b>line</b>\n\nSecond & last',
    }));

    const done = await convert(attr, { to_input_type: 'rich_text', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const stored = await app.inEnvironment(() =>
      db.execute<{
        rich_text: { blocks: { type: string; data: { text: string } }[] };
        plaintext: string;
        name: string;
      }>(
        sql`select rich_text, rich_text_plaintext as plaintext, name from attribute_value
          where attribute_id = ${raw(attr)}::uuid`,
      ),
    );
    expect(stored.rows[0]?.rich_text.blocks).toEqual([
      { type: 'paragraph', data: { text: 'First &lt;b&gt;line&lt;/b&gt;' } },
      { type: 'paragraph', data: { text: 'Second &amp; last' } },
    ]);
    expect(stored.rows[0]?.plaintext).toBe('First <b>line</b>\n\nSecond & last');
    expect((await held(p.id, attr))[0]?.kind).toBe('rich_text');

    const unconfirmed = await convert(attr, { to_input_type: 'plain_text', confirm: true });
    expect(unconfirmed.status).toBe(409);
    expect(errorOf(unconfirmed)?.code).toBe('CONVERSION_DATA_LOSS');
    const back = await convert(attr, {
      to_input_type: 'plain_text',
      confirm: true,
      confirm_lossy: true,
      input_config: { max_length: 255, multiline: true },
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await held(p.id, attr))[0]).toMatchObject({
      kind: 'plain_text',
      text: 'First <b>line</b>\n\nSecond & last',
    });
  });

  it('truncates rich text to the max length of plain text and reports it', async () => {
    const attr = await attribute({ input_type: 'rich_text' });
    const { product: p } = await simple(attr, () => ({
      attribute: attr,
      rich_text: { blocks: [{ type: 'paragraph', data: { text: 'abcdefghijklmnop' } }] },
    }));
    const preview = await convert(attr, {
      to_input_type: 'plain_text',
      confirm_lossy: true,
      input_config: { max_length: 8 },
      dry_run: true,
    });
    expect(
      (preview.body['report'] as { warnings: { code: string }[] }).warnings.map((w) => w.code),
    ).toEqual(['FORMATTING_LOST', 'VALUES_TRUNCATED']);
    const done = await convert(attr, {
      to_input_type: 'plain_text',
      confirm_lossy: true,
      confirm: true,
      input_config: { max_length: 8 },
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await held(p.id, attr))[0]?.text).toBe('abcdefgh');
  });

  it('turns distinct texts into predefined values and points the owners at them', async () => {
    const attr = await attribute({ input_type: 'plain_text' });
    const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
    const a = await product({
      product_type: t,
      attributes: [{ attribute: attr, plain_text: 'Organic cotton' }],
    });
    const b = await product({
      product_type: t,
      attributes: [{ attribute: attr, plain_text: 'organic  COTTON' }],
    });
    const c = await product({
      product_type: t,
      attributes: [{ attribute: attr, plain_text: 'Linen' }],
    });

    const done = await convert(attr, { to_input_type: 'dropdown', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await valueRows(attr)).toEqual([
      { name: 'Linen', kind: 'dropdown', slug: 'linen', swatch_hex: null },
      { name: 'Organic cotton', kind: 'dropdown', slug: 'organic-cotton', swatch_hex: null },
    ]);
    expect((await row(attr))?.value_count).toBe(2);
    expect((await held(a.id, attr)).map((entry) => entry.name)).toEqual(['Organic cotton']);
    expect((await held(b.id, attr)).map((entry) => entry.name)).toEqual(['Organic cotton']);
    expect((await held(c.id, attr)).map((entry) => entry.name)).toEqual(['Linen']);
    // The owned rows are gone: only the two predefined values remain.
    const rows = await app.inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from attribute_value where attribute_id = ${raw(attr)}::uuid`,
      ),
    );
    expect(rows.rows[0]?.n).toBe(2);
  });

  it('copies the value names into owned rows when a dropdown becomes plain text', async () => {
    const attr = await attribute();
    const red = await valueOf(attr, 'Red');
    await valueOf(attr, 'Unused');
    const { product: p } = await simple(attr, () => ({
      attribute: attr,
      dropdown: { value: red },
    }));
    const done = await convert(attr, { to_input_type: 'plain_text', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await held(p.id, attr)).toMatchObject([
      { kind: 'plain_text', text: 'Red', name: 'Red' },
    ]);
    expect((await row(attr))?.value_count).toBe(0);
    const left = await valueRows(attr);
    expect(left).toHaveLength(1);
    // The new owned row takes the value on the owner write path as before.
    const again = await patch(`/product/${p.id}`, {
      attributes: [{ attribute: attr, plain_text: 'Green' }],
    });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  });

  it('parses plain text into numbers, listing what is not a number', async () => {
    const attr = await attribute({ input_type: 'plain_text' });
    const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
    const ok = await product({
      product_type: t,
      attributes: [{ attribute: attr, plain_text: '12.5' }],
    });
    const bad = await product({
      product_type: t,
      attributes: [{ attribute: attr, plain_text: 'twelve' }],
    });

    const preview = await convert(attr, { to_input_type: 'numeric', dry_run: true });
    const report = preview.body['report'] as {
      blocked: boolean;
      blocking_reasons: {
        code: string;
        details: { failures: { value: string; owner: { id: string } }[] };
      }[];
    };
    expect(report.blocked).toBe(true);
    expect(report.blocking_reasons[0]?.code).toBe('CONVERSION_DATA_LOSS');
    expect(report.blocking_reasons[0]?.details.failures).toMatchObject([
      { value: 'twelve', owner: { id: bad.id } },
    ]);

    const fixed = await patch(`/product/${bad.id}`, {
      attributes: [{ attribute: attr, plain_text: '7' }],
    });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    const done = await convert(attr, { to_input_type: 'numeric', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await held(ok.id, attr)).toMatchObject([
      { kind: 'numeric', numeric: '12.500000', name: '12.50' },
    ]);
    expect((await row(attr))?.input_config).toMatchObject({ decimal_places: 2 });
    expect((await row(attr))?.unit_system).toBe('none');
  });

  it('copies the label of a number, a url and an email into plain text', async () => {
    const number = await attribute({ input_type: 'numeric', unit_system: 'length', unit: 'in' });
    const { product: np } = await simple(number, () => ({ attribute: number, numeric: '15.6' }));
    const done = await convert(number, { to_input_type: 'plain_text', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await held(np.id, number)).toMatchObject([{ kind: 'plain_text', text: '15.60 in' }]);
    expect(await row(number)).toMatchObject({ unit_system: 'none', unit: null });

    const link = await attribute({ input_type: 'url' });
    const { product: lp } = await simple(link, () => ({
      attribute: link,
      url: 'https://example.com/a',
    }));
    expect((await convert(link, { to_input_type: 'plain_text', confirm: true })).status).toBe(200);
    expect(await held(lp.id, link)).toMatchObject([
      { kind: 'plain_text', text: 'https://example.com/a' },
    ]);

    const mail = await attribute({ input_type: 'email' });
    const { product: mp } = await simple(mail, () => ({ attribute: mail, email: 'a@example.com' }));
    expect((await convert(mail, { to_input_type: 'plain_text', confirm: true })).status).toBe(200);
    expect(await held(mp.id, mail)).toMatchObject([{ kind: 'plain_text', text: 'a@example.com' }]);
  });

  it('moves a date to midnight in the store time zone, and back only when confirmed lossy', async () => {
    const attr = await attribute({ input_type: 'date' });
    const { product: p } = await simple(attr, () => ({ attribute: attr, date: '2026-03-04' }));
    const done = await convert(attr, { to_input_type: 'date_time', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await held(p.id, attr)).toMatchObject([
      { kind: 'date_time', name: '2026-03-04T00:00:00Z' },
    ]);

    const refused = await convert(attr, { to_input_type: 'date', confirm: true });
    expect(errorOf(refused)?.code).toBe('CONVERSION_DATA_LOSS');
    const back = await convert(attr, { to_input_type: 'date', confirm: true, confirm_lossy: true });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await held(p.id, attr)).toMatchObject([{ kind: 'date', name: '2026-03-04' }]);
  });
});

describe('attribute.change_unit', () => {
  it('converts or relabels the numbers of a numeric attribute (AC-F06-22)', async () => {
    const make = async () => {
      const attr = await attribute({ input_type: 'numeric', unit_system: 'length', unit: 'cm' });
      const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
      const one = await product({
        product_type: t,
        attributes: [{ attribute: attr, numeric: '10' }],
      });
      const two = await product({
        product_type: t,
        attributes: [{ attribute: attr, numeric: '20' }],
      });
      return { attr, one, two };
    };

    const converted = await make();
    const preview = await unit(converted.attr, { unit: 'mm', mode: 'convert', dry_run: true });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({
      applied: false,
      report: { affected: { assignments: 2 } },
    });
    const done = await unit(converted.attr, { unit: 'mm', mode: 'convert', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ applied: true, attribute: { unit: 'mm' } });
    expect(await held(converted.one.id, converted.attr)).toMatchObject([
      { numeric: '100.000000', base: '100.000000000', name: '100.00 mm' },
    ]);
    expect(await held(converted.two.id, converted.attr)).toMatchObject([
      { numeric: '200.000000', base: '200.000000000' },
    ]);

    const relabelled = await make();
    const done2 = await unit(relabelled.attr, { unit: 'mm', mode: 'relabel', confirm: true });
    expect(done2.status, JSON.stringify(done2.body)).toBe(200);
    expect(await held(relabelled.one.id, relabelled.attr)).toMatchObject([
      { numeric: '10.000000', base: '10.000000000', name: '10.00 mm' },
    ]);
    expect(await held(relabelled.two.id, relabelled.attr)).toMatchObject([
      { numeric: '20.000000', base: '20.000000000' },
    ]);
    const events = (await eventsOf('attribute.updated')).filter(
      (event) => (event.data as { id: string }).id === relabelled.attr,
    );
    expect(events.at(-1)?.changes).toMatchObject({ unit: ['cm', 'mm'] });
  });

  it('converts the min and max with the values, and warns about rounding', async () => {
    const attr = await attribute({
      input_type: 'numeric',
      unit_system: 'length',
      unit: 'mm',
      input_config: { min: '10', max: '5000', decimal_places: 0 },
    });
    const { product: p } = await simple(attr, () => ({ attribute: attr, numeric: '1234' }));
    const preview = await unit(attr, { unit: 'cm', mode: 'convert', dry_run: true });
    expect(
      (preview.body['report'] as { warnings: { code: string }[] }).warnings.map((w) => w.code),
    ).toEqual(['VALUES_ROUNDED']);
    const done = await unit(attr, { unit: 'm', mode: 'convert', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await held(p.id, attr)).toMatchObject([{ numeric: '1.000000', base: '1234.000000000' }]);
    expect((await row(attr))?.input_config).toMatchObject({ min: '0.01', max: '5' });
  });

  it('stays inside the unit system once values exist and moves freely before', async () => {
    const attr = await attribute({ input_type: 'numeric', unit_system: 'length', unit: 'cm' });
    await simple(attr, () => ({ attribute: attr, numeric: '3' }));
    const wrong = await unit(attr, {
      unit: 'kg',
      unit_system: 'weight',
      mode: 'relabel',
      confirm: true,
    });
    expect(wrong.status).toBe(422);
    expect(errorOf(wrong)?.code).toBe('UNIT_INCOMPATIBLE');
    const unknown = await unit(attr, { unit: 'kg', mode: 'relabel', confirm: true });
    expect(errorOf(unknown)?.code).toBe('UNIT_INCOMPATIBLE');
    const unchanged = await unit(attr, { unit: 'cm', mode: 'relabel', confirm: true });
    expect(unchanged.status).toBe(422);

    const empty = await attribute({ input_type: 'numeric', unit_system: 'length', unit: 'cm' });
    const free = await unit(empty, { unit_system: 'weight', unit: 'kg', mode: 'relabel' });
    expect(free.status, JSON.stringify(free.body)).toBe(200);
    expect(await row(empty)).toMatchObject({ unit_system: 'weight', unit: 'kg' });
    const notNumeric = await unit(await attribute(), { unit: 'kg', mode: 'relabel' });
    expect(notNumeric.status).toBe(422);
  });

  it('relabels a custom unit label without converting', async () => {
    const attr = await attribute({
      input_type: 'numeric',
      unit_system: 'custom',
      unit_label: 'months',
    });
    const { product: p } = await simple(attr, () => ({ attribute: attr, numeric: '12' }));
    const refused = await unit(attr, { unit_label: 'weeks', mode: 'convert', confirm: true });
    expect(errorOf(refused)?.code).toBe('UNIT_INCOMPATIBLE');
    const done = await unit(attr, { unit_label: 'weeks', mode: 'relabel', confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await held(p.id, attr)).toMatchObject([{ numeric: '12.000000', name: '12.00 weeks' }]);
  });

  it('gives numeric option axes new signatures when the unit is relabelled', async () => {
    const size = await attribute({ input_type: 'numeric', unit_system: 'length', unit: 'cm' });
    const t = await type({
      has_variants: true,
      variant_attributes: [{ attribute: size, is_variant_selection: true }],
    });
    const p = await product({
      product_type: t,
      variants: [
        { sku: sku('S'), attributes: [{ attribute: size, numeric: '10' }] },
        { sku: sku('L'), attributes: [{ attribute: size, numeric: '20' }] },
      ],
    });
    const signatures = async () =>
      (
        await app.inEnvironment(() =>
          db.execute<{ selection_signature: string }>(
            sql`select selection_signature from product_variant where product_id = ${raw(p.id)}::uuid order by sku`,
          ),
        )
      ).rows.map((entry) => entry.selection_signature);
    const before = await signatures();

    const converted = await unit(size, { unit: 'mm', mode: 'convert', confirm: true });
    expect(converted.status, JSON.stringify(converted.body)).toBe(200);
    expect(await signatures()).toEqual(before);

    const relabelled = await unit(size, { unit: 'cm', mode: 'relabel', confirm: true });
    expect(relabelled.status, JSON.stringify(relabelled.body)).toBe(200);
    const after = await signatures();
    expect(after).toHaveLength(2);
    expect(after[0]).not.toEqual(before[0]);
    expect(new Set(after).size).toBe(2);
  });
});

describe('attribute.validate_existing', () => {
  it('lists held values that no longer pass the configuration (BR-F06-08)', async () => {
    const attr = await attribute({
      input_type: 'plain_text',
      input_config: { max_length: 40 },
    });
    const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
    const long = await product({
      product_type: t,
      attributes: [{ attribute: attr, plain_text: 'a text that is rather long indeed' }],
    });
    await product({ product_type: t, attributes: [{ attribute: attr, plain_text: 'short' }] });

    const clean = await get(`/attribute/${attr}/validate-existing`);
    expect(clean.status, JSON.stringify(clean.body)).toBe(200);
    expect(clean.body).toEqual({ invalid_count: 0, items: [] });

    // Tightening never rewrites the values.
    const tightened = await patch(`/attribute/${attr}`, { input_config: { max_length: 10 } });
    expect(tightened.status, JSON.stringify(tightened.body)).toBe(200);
    const result = await get(`/attribute/${attr}/validate-existing`);
    expect(result.body).toMatchObject({
      invalid_count: 1,
      items: [
        {
          owner: { type: 'product', id: long.id },
          value: 'a text that is rather long indeed',
          code: 'VALUE_TOO_LONG',
        },
      ],
    });
    const limited = await get(`/attribute/${attr}/validate-existing?first=1`);
    expect((limited.body['items'] as unknown[]).length).toBe(1);
  });

  it('checks how many values a multiselect owner holds', async () => {
    const attr = await attribute({ input_type: 'multiselect' });
    const a = await valueOf(attr, 'A');
    const b = await valueOf(attr, 'B');
    const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
    const two = await product({
      product_type: t,
      attributes: [{ attribute: attr, multiselect: { values: [a, b] } }],
    });
    await patch(`/attribute/${attr}`, { input_config: { max_values: 1 } });
    const result = await get(`/attribute/${attr}/validate-existing`);
    expect(result.body).toMatchObject({
      invalid_count: 1,
      items: [{ owner: { id: two.id }, code: 'TOO_MANY_VALUES' }],
    });
  });
});

describe('execution', () => {
  it('queues a conversion above the sync limit under a lock', async () => {
    const attr = await attribute();
    const red = await valueOf(attr, 'Red');
    const t = await type({ has_variants: false, product_attributes: [{ attribute: attr }] });
    for (let i = 0; i < 151; i += 1) {
      await product({
        product_type: t,
        attributes: [{ attribute: attr, dropdown: { value: red } }],
      });
    }
    const preview = await convert(attr, { to_input_type: 'multiselect', dry_run: true });
    expect((preview.body['report'] as { execution: string }).execution).toBe('async');

    const queued = await convert(attr, { to_input_type: 'multiselect', confirm: true });
    expect(queued.status, JSON.stringify(queued.body)).toBe(200);
    expect(queued.body).toMatchObject({
      applied: false,
      report: { execution: 'async', bulk_operation_id: 'bop_conv1' },
    });
    expect((await row(attr))?.input_type).toBe('dropdown');
    const locked = await unit(attr, { unit: 'cm', mode: 'relabel' });
    expect(errorOf(locked)?.code).toBe('SCHEMA_CHANGE_IN_PROGRESS');
    const again = await convert(attr, { to_input_type: 'multiselect', confirm: true });
    expect(errorOf(again)?.code).toBe('SCHEMA_CHANGE_IN_PROGRESS');

    // F23's worker runs the job and releases the lock.
    const job = queue.jobs[0];
    expect(job?.job.operation).toBe('attribute.convert_input_type');
    await engine.execute(job?.job as SchemaChangeJob, job?.id ?? '');
    expect((await row(attr))?.input_type).toBe('multiselect');
  }, 180_000);
});
