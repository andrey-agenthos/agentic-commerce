import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ReferenceProviders,
  SchemaChangeEngine,
  UnavailableSchemaChangeQueue,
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
 * F06.7 execution (§7.2): a change above the sync limit is queued as an F23 bulk operation under
 * a lock (AC-F06-35), and the reference providers of other modules show in the impact report.
 * F23 does not exist, so the queue is a recording stand-in and the test plays the worker.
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
    const id = `bop_test${String(this.jobs.length + 1)}`;
    this.jobs.push({ id, job });
    return Promise.resolve(id);
  }
}

const queue = new RecordingQueue();
const providers = new ReferenceProviders();
const engine = new SchemaChangeEngine({ providers, queue, syncLimit: 2 });
let app: CatalogApp;
let token: string;
let seenQuery: { attributeIds: readonly string[]; valueIds: readonly string[] } | undefined;

const post = (url: string, body: Json) => app.call(token, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(token, 'PATCH', url, body);
const get = (url: string) => app.call(token, 'GET', url);
const del = (url: string, body?: Json) => app.call(token, 'DELETE', url, body);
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
async function type(input: Json): Promise<string> {
  const made = await post('/product-type', { name: uniqueName('Type'), ...input });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function product(body: Json): Promise<string> {
  const made = await post('/product', {
    name: uniqueName('Item'),
    primary_category: category(),
    ...body,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function count(table: string, column: string, id: string): Promise<number> {
  const found = await app.inEnvironment(() =>
    db.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.raw(table)} where ${sql.raw(column)} = ${raw(id)}::uuid`,
    ),
  );
  return found.rows[0]?.n ?? 0;
}

beforeAll(async () => {
  providers.register({
    references: (query) => {
      seenQuery = { attributeIds: query.attributeIds, valueIds: query.valueIds };
      return Promise.resolve({
        collection_rules: [{ collection: 'col_demo', name: 'Organic cotton' }],
        search_settings: true,
      });
    },
  });
  app = await startCatalogApp({
    slug: 'schema-change-async',
    attributes: { schemaChange: engine },
  });
  token = await app.seedKey(PERMISSIONS);
}, 120_000);
afterAll(() => app.stop());

describe('reference providers', () => {
  it('merges what the providers report, and none by default', async () => {
    const empty = await new ReferenceProviders().gather({
      environmentId: 'env',
      attributeIds: [],
      valueIds: [],
    });
    expect(empty).toEqual({
      collection_rules: [],
      category_facet_configs: [],
      promotion_rules: [],
      voucher_applicability: [],
      relation_rules: [],
      search_settings: false,
    });
    const two = new ReferenceProviders()
      .register({
        references: () => Promise.resolve({ promotion_rules: [{ promotion: 'prm_1' }] }),
      })
      .register({
        references: () =>
          Promise.resolve({
            promotion_rules: [{ promotion: 'prm_2' }],
            relation_rules: [{ rule: 'r' }],
            search_settings: true,
          }),
      });
    const merged = await two.gather({ environmentId: 'env', attributeIds: [], valueIds: [] });
    expect(merged.promotion_rules).toEqual([{ promotion: 'prm_1' }, { promotion: 'prm_2' }]);
    expect(merged.relation_rules).toEqual([{ rule: 'r' }]);
    expect(merged.search_settings).toBe(true);
  });

  it('shows in the impact report without blocking it', async () => {
    const material = await attribute();
    const t = await type({ has_variants: false, product_attributes: [{ attribute: material }] });
    const report = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [material],
      dry_run: true,
    });
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(report.body).toMatchObject({
      blocked: false,
      references: {
        collection_rules: [{ collection: 'col_demo', name: 'Organic cotton' }],
        search_settings: true,
      },
    });
    expect(seenQuery?.attributeIds).toEqual([raw(material)]);
    const attributeDelete = await del(`/attribute/${material}`, { dry_run: true });
    expect((attributeDelete.body['report'] as Json)['references']).toMatchObject({
      search_settings: true,
    });
  });
});

describe('a change above the sync limit (AC-F06-35)', () => {
  it('queues the removal under a lock, and the job applies it and releases the lock', async () => {
    const material = await attribute({ input_type: 'plain_text' });
    const other = await attribute({ input_type: 'plain_text' });
    const t = await type({
      has_variants: false,
      product_attributes: [{ attribute: material }, { attribute: other }],
    });
    const products: string[] = [];
    for (let i = 0; i < 3; i++) {
      products.push(
        await product({
          product_type: t,
          attributes: [{ attribute: material, plain_text: `Value ${String(i)}` }],
        }),
      );
    }

    const preview = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [material],
      dry_run: true,
    });
    expect(preview.body).toMatchObject({ execution: 'async', blocked: false });
    expect(await count('product_attribute_value', 'attribute_id', material)).toBe(3);

    const unconfirmed = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [material],
    });
    expect(errorOf(unconfirmed)?.code).toBe('DEPENDENCY');

    const queued = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [material],
      confirm: true,
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(200);
    expect(queued.body).toMatchObject({ execution: 'async', bulk_operation_id: 'bop_test1' });
    const queuedJob = queue.jobs.at(-1);
    expect(queuedJob?.job).toMatchObject({
      kind: 'attribute_schema_change',
      operation: 'product_type.unassign_attributes',
      affected: 3,
    });
    // Nothing is deleted until the job runs.
    expect(await count('product_attribute_value', 'attribute_id', material)).toBe(3);

    // The attribute and the type are locked for other schema changes …
    const locked = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [other],
      confirm: true,
    });
    expect(locked.status).toBe(409);
    expect(errorOf(locked)?.code).toBe('SCHEMA_CHANGE_IN_PROGRESS');
    const lockedDelete = await del(`/attribute/${material}`, { confirm: true });
    expect(errorOf(lockedDelete)?.code).toBe('SCHEMA_CHANGE_IN_PROGRESS');
    const lockedMove = await post(`/product-type/${t}/move-attribute-level`, {
      attribute: material,
      to: 'variant',
      confirm: true,
    });
    expect(errorOf(lockedMove)?.code).toBe('SCHEMA_CHANGE_IN_PROGRESS');
    const dryLocked = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [material],
      dry_run: true,
    });
    expect(dryLocked.body).toMatchObject({
      blocked: true,
      blocking_reasons: [{ code: 'SCHEMA_CHANGE_IN_PROGRESS' }],
    });
    // … but owners keep being edited.
    const edited = await patch(`/product/${products[0] as string}`, {
      attributes: [{ attribute: material, plain_text: 'Edited meanwhile' }],
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);

    // F23's worker runs the job.
    const job = queuedJob as { id: string; job: SchemaChangeJob };
    await runJob(job);

    expect(await count('product_attribute_value', 'attribute_id', material)).toBe(0);
    const owned = await count('attribute_value', 'attribute_id', material);
    expect(owned).toBe(0);
    const typeBody = (await get(`/product-type/${t}`)).body as {
      product_attributes: { attribute: { id: string } }[];
    };
    expect(typeBody.product_attributes.map((row) => row.attribute.id)).toEqual([other]);
    const locks = await app.inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from schema_change_lock where bulk_operation_id = ${job.id}`,
      ),
    );
    expect(locks.rows[0]?.n).toBe(0);
    const events = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.domainEvent)
        .where(sql`${schema.domainEvent.type} = 'product_type.attributes_changed'`),
    );
    const removal = events.find(
      (event) =>
        (event.data as { product_type: { id: string }; removed: unknown[] }).product_type.id ===
          t && (event.data as { removed: unknown[] }).removed.length > 0,
    );
    expect(removal?.data).toMatchObject({
      removed: [{ attribute_id: material, level: 'product' }],
      affected: { products: 3 },
    });
    // Free again.
    const free = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [other],
      confirm: true,
    });
    expect(free.status, JSON.stringify(free.body)).toBe(200);
  });

  it('releases the lock when the job fails', async () => {
    const material = await attribute({ input_type: 'plain_text' });
    const t = await type({ has_variants: false, product_attributes: [{ attribute: material }] });
    for (let i = 0; i < 3; i++) {
      await product({
        product_type: t,
        attributes: [{ attribute: material, plain_text: `V${String(i)}` }],
      });
    }
    const queued = await post(`/product-type/${t}/unassign-attributes`, {
      attribute_ids: [material],
      confirm: true,
    });
    expect(queued.status).toBe(200);
    const job = queue.jobs.at(-1) as { id: string; job: SchemaChangeJob };
    // The type goes away before the worker gets to it.
    await app.inEnvironment(() =>
      db.execute(sql`delete from product_type_attribute where product_type_id = ${raw(t)}::uuid`),
    );
    await expect(runJob(job)).rejects.toBeTruthy();
    const locks = await app.inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from schema_change_lock where bulk_operation_id = ${job.id}`,
      ),
    );
    expect(locks.rows[0]?.n).toBe(0);
  });

  it('refuses a change above the limit while no bulk operation queue exists', async () => {
    await expect(new UnavailableSchemaChangeQueue().enqueue()).rejects.toMatchObject({
      items: [{ code: 'INVALID', details: { reason: 'bulk_operation_unavailable' } }],
    });
  });

  it('runs a delete of an attribute above the limit as a job too', async () => {
    const material = await attribute({ input_type: 'plain_text' });
    const t = await type({ has_variants: false, product_attributes: [{ attribute: material }] });
    for (let i = 0; i < 3; i++) {
      await product({
        product_type: t,
        attributes: [{ attribute: material, plain_text: `D${String(i)}` }],
      });
    }
    const queued = await del(`/attribute/${material}`, { confirm: true });
    expect(queued.status, JSON.stringify(queued.body)).toBe(200);
    expect(queued.body['deleted']).toBe(false);
    expect((queued.body['report'] as Json)['bulk_operation_id']).toMatch(/^bop_/);
    const job = queue.jobs.at(-1) as { id: string; job: SchemaChangeJob };
    await runJob(job);
    expect((await get(`/attribute/${material}`)).status).toBe(404);
  });
});

/** What F23's worker does with a queued job. */
async function runJob(entry: { id: string; job: SchemaChangeJob }): Promise<unknown> {
  return engine.execute(entry.job, entry.id);
}
