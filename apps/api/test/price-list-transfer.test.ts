import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F12.8: duplicate, CSV import (upsert, replace, dry run, row errors) and export, bulk adjust,
 * and the 20 000-row import within two minutes.
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'product_types:read',
  'product_types:write',
  'customers:read',
  'customers:write',
  'price_lists:read',
  'price_lists:write',
  'price_lists:delete',
  'imports:run',
  'exports:run',
];

type ListBody = { id: string; code: string; status: string; entry_count: number };
type Entry = { sku: string | null; min_quantity: number; price_amount: string | null };
type ImportReport = {
  rows: number;
  created: number;
  updated: number;
  unchanged: number;
  deleted: number;
  failed: number;
  dry_run: boolean;
  errors: { row: number; code: string; field?: string }[];
};

let app: CatalogApp;
let admin: string;
let bam: { uuid: string; id: string };
let typeId: string;
let sequence = 0;
const sku = (base: string) => `${base}-${String((sequence += 1))}`;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'price-transfer' });
  bam = await app.seedChannel('BA', 'BAM');
  admin = await app.seedKey(PERMISSIONS);
  const made = await app.call(admin, 'POST', '/product-type', {
    name: uniqueName('Type'),
    has_variants: true,
  });
  typeId = made.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

const post = (url: string, body: Json, key = admin) => app.call(key, 'POST', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

/** A product with variants of the given SKUs, listed in BAM at 10.00. */
async function product(skus: string[]): Promise<{ id: string; variants: string[] }> {
  const made = ok<{ id: string; variants: { id: string }[] }>(
    await post('/product', {
      product_type: typeId,
      name: uniqueName('Item'),
      primary_category: encodePublicId('cat', randomUUID()),
      variants: skus.map((value) => ({ sku: value })),
    }),
    201,
  );
  ok(
    await post(`/product/${made.id}/update-channel-listings`, {
      add_or_update: [{ channel: bam.id }],
    }),
  );
  return { id: made.id, variants: made.variants.map((variant) => variant.id) };
}

const newList = async (extra: Json = {}) =>
  ok<ListBody>(
    await post('/price-list', { name: uniqueName('List'), channel_id: bam.id, ...extra }),
    201,
  );

const entriesOf = async (list: string) =>
  ok<{ items: Entry[] }>(
    await app.call(
      admin,
      'GET',
      `/price-list/${list}/entries?limit=100&sort=${encodeURIComponent(JSON.stringify([{ field: 'min_quantity' }]))}`,
    ),
  ).items;

const importCsv = (list: string, content: string, extra: Json = {}) =>
  post(`/price-list/${list}/import-entries`, { content, ...extra });

const HEADER =
  'price_list_code,sku,product_external_reference,min_quantity,price,adjust_percent,compare_at\n';

describe('CSV import and export', () => {
  it('imports rows, reports bad rows by line and saves the rest', async () => {
    const [a, b] = [sku('IMP'), sku('IMP')];
    await product([a, b]);
    const list = await newList();
    const report = ok<ImportReport>(
      await importCsv(
        list.id,
        HEADER +
          `${list.code},${a},,1,10.00,,\n` +
          `${list.code},${a},,10,9.00,,12.00\n` +
          `,${b},,1,,-10,\n` +
          `${list.code},NOPE-1,,1,5.00,,\n` +
          `${list.code},${b},,2,abc,,\n` +
          `${list.code},${a},,10,8.00,,\n` +
          `other,${b},,3,4.00,,\n`,
      ),
    );
    expect(report).toMatchObject({ rows: 7, created: 3, failed: 4, dry_run: false });
    expect(report.errors.map((error) => [error.row, error.code])).toEqual(
      expect.arrayContaining([
        [5, 'NOT_FOUND'],
        [6, 'INVALID'],
        [7, 'UNIQUE'],
        [8, 'INVALID'],
      ]),
    );
    const entries = await entriesOf(list.id);
    expect(entries).toHaveLength(3);
    const events = await app.eventsOf('price_list.entries_changed');
    expect(
      events.some((event) => (event.data as { price_list_id: string }).price_list_id === list.id),
    ).toBe(true);
  });

  it('writes nothing on a dry run', async () => {
    const value = sku('DRY');
    await product([value]);
    const list = await newList();
    const report = ok<ImportReport>(
      await importCsv(list.id, HEADER + `,${value},,1,10.00,,\n`, { dry_run: true }),
    );
    expect(report).toMatchObject({ created: 1, dry_run: true });
    expect(await entriesOf(list.id)).toHaveLength(0);
  });

  it('round-trips through export, and replace deletes what the file does not name', async () => {
    const [a, b] = [sku('RT'), sku('RT')];
    await product([a, b]);
    const list = await newList();
    ok(
      await post(`/price-list/${list.id}/entries`, {
        items: [
          { sku: a, price_amount: '10.00' },
          { sku: a, min_quantity: 5, price_amount: '9.50', compare_at_amount: '11.00' },
          { sku: b, adjust_percent: '-15' },
        ],
      }),
    );
    const exported = ok<{ rows: number; content: string; filename: string }>(
      await app.call(admin, 'GET', `/price-list/${list.id}/export-entries`),
    );
    expect(exported.rows).toBe(3);
    expect(exported.filename).toBe(`${list.code}-entries.csv`);
    const lines = exported.content.trim().split('\n');
    expect(lines[0]).toBe(HEADER.trim());
    expect(lines).toContain(`${list.code},${a},,5,9.50,,11.00`);

    // Importing the export unchanged changes nothing.
    const same = ok<ImportReport>(await importCsv(list.id, exported.content));
    expect(same).toMatchObject({ created: 0, updated: 0, unchanged: 3, failed: 0 });

    // Replace with only the first tier of `a`: the other two entries go.
    const replaced = ok<ImportReport>(
      await importCsv(list.id, HEADER + `,${a},,1,10.00,,\n`, { mode: 'replace' }),
    );
    expect(replaced).toMatchObject({ unchanged: 1, deleted: 2 });
    expect(await entriesOf(list.id)).toHaveLength(1);
  });

  it('replace is all or nothing', async () => {
    const value = sku('ALL');
    await product([value]);
    const list = await newList();
    ok(
      await post(`/price-list/${list.id}/entries`, {
        items: [{ sku: value, price_amount: '7.00' }],
      }),
    );
    const failed = await importCsv(
      list.id,
      HEADER + `,${value},,1,6.00,,\n,MISSING-9,,1,1.00,,\n`,
      {
        mode: 'replace',
      },
    );
    expect(failed.status).toBe(422);
    expect(errorOf(failed)?.code).toBe('IMPORT_FAILED');
    const entries = await entriesOf(list.id);
    expect(entries.map((entry) => entry.price_amount)).toEqual(['7.00']);
  });

  it('rejects a file with an unknown column', async () => {
    const list = await newList();
    const result = await importCsv(list.id, 'sku,price,colour\nA,1,red\n');
    expect(result.status).toBe(422);
    expect(errorOf(result)).toMatchObject({ code: 'INVALID', field: 'content' });
  });

  it('imports 20 000 rows in under two minutes', async () => {
    const made = await product([sku('BULK')]);
    // Test data only: 20 000 extra variants of one product, seeded straight into the catalogue.
    const prefix = `BK${String(Date.now())}`;
    const productId = decodePublicId('prd', made.id) as string;
    await app.inEnvironment(() =>
      db.execute(sql`
        insert into product_variant (id, product_id, sku, sort_order)
        select gen_random_uuid(), ${productId}::uuid, ${prefix} || '-' || g, g
        from generate_series(1, 20000) g`),
    );
    const list = await newList();
    let content = HEADER;
    for (let index = 1; index <= 20_000; index += 1)
      content += `,${prefix}-${String(index)},,1,${String(10 + (index % 90))}.00,,\n`;
    const started = Date.now();
    const report = ok<ImportReport>(await importCsv(list.id, content));
    const elapsed = Date.now() - started;
    expect(report).toMatchObject({ rows: 20_000, created: 20_000, failed: 0 });
    expect(elapsed).toBeLessThan(120_000);
    const got = ok<ListBody>(await app.call(admin, 'GET', `/price-list/${list.id}`));
    expect(got.entry_count).toBe(20_000);
  }, 300_000);
});

describe('duplicate and bulk adjust', () => {
  it('duplicates a list with entries moved by a percent and its assignments', async () => {
    const value = sku('DUP');
    await product([value]);
    const shopper = ok<{ id: string }>(
      await post('/customer', { email: `${randomUUID()}@example.com` }),
      201,
    );
    const source = await newList({ assignments: [{ type: 'customer', id: shopper.id }] });
    ok(
      await post(`/price-list/${source.id}/entries`, {
        items: [
          { sku: value, price_amount: '10.00' },
          { sku: value, min_quantity: 10, adjust_percent: '-20' },
        ],
      }),
    );
    const copy = ok<{
      id: string;
      status: string;
      entry_count: number;
      assignments: { assignee_type: string }[];
    }>(
      await post(`/price-list/${source.id}/duplicate`, {
        name: uniqueName('Copy'),
        copy_assignments: true,
        adjust_entries_percent: '10',
      }),
    );
    expect(copy).toMatchObject({ status: 'draft', entry_count: 2 });
    expect(copy.assignments.map((row) => row.assignee_type)).toEqual(['customer']);
    const entries = await entriesOf(copy.id);
    expect(entries.map((entry) => entry.price_amount)).toEqual(['11.00', null]);
  });

  it('previews and applies a bulk adjustment with rounding', async () => {
    const [a, b] = [sku('ADJ'), sku('ADJ')];
    await product([a, b]);
    const list = await newList();
    ok(
      await post(`/price-list/${list.id}/entries`, {
        items: [
          { sku: a, price_amount: '49.00' },
          { sku: b, price_amount: '20.00' },
          { sku: b, min_quantity: 5, adjust_percent: '-5' },
        ],
      }),
    );
    const preview = ok<{
      affected: number;
      skipped: number;
      applied: boolean;
      items: { new_price_amount: string }[];
    }>(await post(`/price-list/${list.id}/bulk-adjust`, { percent: '-30', rounding: 'up_to_99' }));
    expect(preview).toMatchObject({ affected: 2, skipped: 1, applied: false });
    expect(preview.items.map((item) => item.new_price_amount).sort()).toEqual(['14.99', '34.99']);
    expect((await entriesOf(list.id)).map((entry) => entry.price_amount)).toContain('49.00');

    ok(
      await post(`/price-list/${list.id}/bulk-adjust`, {
        percent: '-30',
        rounding: 'up_to_99',
        dry_run: false,
      }),
    );
    const prices = (await entriesOf(list.id)).map((entry) => entry.price_amount);
    expect(prices).toEqual(expect.arrayContaining(['34.99', '14.99']));
  });
});
