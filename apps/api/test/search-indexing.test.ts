import { decodePublicId, registry } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateTools } from '../src/mcp/tools.js';
import { PostgresSearchEngine } from '../src/search/engine/postgres-engine.js';
import type { SearchEngine } from '../src/search/engine/contract.js';
import { searchIndexBuilder, searchIndexPorts } from '../src/search/index-builder.js';
import {
  MAX_ATTEMPTS,
  enqueueSearchTasks,
  searchTaskService,
  stableJson,
  type TaskInput,
} from '../src/search/tasks.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F22.4 incremental indexing (§5.1.7, §8.11): the task queue with coalescing, priorities and
 * backoff, the processor that re-reads products and writes every live and building version,
 * fan-out over categories, scheduled publications (AC-F22-01), writes during a rebuild
 * (AC-F22-19), price changes (AC-F22-20), the lag of `search_index.list` and the drift check.
 */

type Result = { status: number; body: Json };
type Product = { id: string; variants: { id: string }[] };
type AliasEntry = {
  alias: string;
  locale: string;
  live: { index_version: number; physical_name?: string } | null;
  building: { index_version: number; status: string } | null;
  lag_seconds: number;
  pending_tasks: number;
};

let app: CatalogApp;
let admin: string;
let channel: { uuid: string; id: string };
let locale: string;
let environmentId: string;
let category: { id: string };
let bench: Product;
let shirt: Product;
let later: Product;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json = {}) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const uuidOf = (publicId: string) => decodePublicId('prd', publicId) ?? '';
const HOUR = 3_600_000;

const engine = new PostgresSearchEngine();
const aliases = async () => ok<{ items: AliasEntry[] }>(await get('/search-index')).items;
const entry = async () => {
  const found = (await aliases()).find((item) => item.locale === locale);
  if (!found) throw new Error(`no index for ${locale}`);
  return found;
};
const documentOf = async (alias: string, product: Product) =>
  app.inEnvironment(() => engine.getDocument(alias, product.id));
const enqueue = (tasks: TaskInput[], now?: Date) =>
  app.inEnvironment(() => enqueueSearchTasks(environmentId, tasks, now));
const taskRows = () =>
  app.inEnvironment(async () =>
    (
      await db.execute<{
        entity_type: string;
        entity_id: string;
        operation: string;
        priority: number;
        not_before: Date | string;
        attempts: number;
        locked_until: Date | string | null;
      }>(sql`select * from search_index_task order by enqueued_at`)
    ).rows.map((row) => ({ ...row, not_before: new Date(row.not_before) })),
  );
const clearTasks = () => app.inEnvironment(() => db.execute(sql`delete from search_index_task`));
const eventsOf = (type: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${type}`),
  );

/** Runs the worker's jobs until no build is in progress and no task is due. */
async function settle(options: { now?: () => Date } = {}) {
  const builder = searchIndexBuilder(options.now ? { now: options.now } : {});
  for (let round = 0; round < 30; round += 1) {
    await builder.tasks();
    await builder.tick();
    const busy = await app.inEnvironment(() =>
      db.execute(sql`
        select 1 from search_index where status in ('building', 'catching_up', 'validating')
        union all
        select 1 from search_index_task where not_before <= ${(options.now ?? (() => new Date()))()}`),
    );
    if (busy.rows.length === 0) return;
  }
  throw new Error('search indexing did not settle');
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'f22-search-indexing' });
  channel = await app.seedChannel('BA', 'BAM');
  locale = await app.inEnvironment(async () => {
    const [row] = await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`)
      .returning({
        locale: schema.channel.default_locale,
        environment: schema.channel.environment_id,
      });
    environmentId = row?.environment ?? '';
    return row?.locale ?? 'en';
  });
  admin = await app.seedKey([
    'channels:read',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'search_settings:read',
    'search_settings:write',
    'search_settings:reindex',
  ]);
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Gym'), has_variants: false }),
    201,
  );
  category = ok<{ id: string }>(await post('/category', { name: uniqueName('Utezi') }), 201);
  const make = async (name: string, publishedAt = new Date(Date.now() - 300_000)) =>
    ok<Product>(
      await post('/product', {
        product_type: type.id,
        name,
        status: 'active',
        primary_category: category.id,
        channel_listings: [
          { channel: channel.id, is_published: true, published_at: publishedAt.toISOString() },
        ],
        variants: [
          {
            sku: `SKU-${String(Math.random()).slice(2, 10)}`,
            channel_listings: [{ channel: channel.id, price: '100.00' }],
          },
        ],
      }),
      201,
    );
  bench = await make('Klupa ravna');
  shirt = await make('Majica trening');
  later = await make('Bučice nove', new Date(Date.now() + 2 * HOUR));
  await searchIndexBuilder().tick({ ensure: true });
  await settle();
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('F22.4 task queue (§5.1.7)', () => {
  it('coalesces pending tasks: the earlier time and the higher priority win', async () => {
    await clearTasks();
    const now = new Date();
    await enqueue(
      [
        {
          entity_type: 'product',
          entity_id: uuidOf(bench.id),
          operation: 'upsert',
          not_before: new Date(now.getTime() + 60_000),
          priority: 5,
        },
      ],
      now,
    );
    await enqueue(
      [
        {
          entity_type: 'product',
          entity_id: uuidOf(bench.id),
          operation: 'upsert',
          not_before: new Date(now.getTime() + 10_000),
          priority: 3,
        },
        { entity_type: 'product', entity_id: uuidOf(bench.id), operation: 'partial_price' },
      ],
      now,
    );
    const rows = await taskRows();
    expect(rows).toHaveLength(2);
    const upsert = rows.find((row) => row.operation === 'upsert');
    expect(upsert?.priority).toBe(3);
    expect(upsert?.not_before.getTime()).toBe(now.getTime() + 10_000);
    expect(rows.find((row) => row.operation === 'partial_price')?.priority).toBe(1);
    await clearTasks();
  });

  it('writes a changed product to the live index (BR-F22-005)', async () => {
    const { alias } = await entry();
    ok(await patch(`/product/${bench.id}`, { name: 'Klupa kosa' }));
    await enqueue([{ entity_type: 'product', entity_id: uuidOf(bench.id), operation: 'upsert' }]);
    expect((await entry()).pending_tasks).toBe(1);
    expect(await searchIndexBuilder().tasks()).toBe(1);
    expect(await documentOf(alias, bench)).toMatchObject({ name: 'Klupa kosa' });
    expect(await taskRows()).toHaveLength(0);
    expect((await entry()).pending_tasks).toBe(0);
  });

  it('updates prices through the variant (AC-F22-20) and deletes unlisted products', async () => {
    const { alias } = await entry();
    const variant = shirt.variants[0]?.id ?? '';
    ok(
      await post(`/variant/${variant}/update-channel-listings`, {
        add_or_update: [{ channel: channel.id, price: '79.90' }],
      }),
    );
    await enqueue([
      {
        entity_type: 'variant',
        entity_id: decodePublicId('var', variant) ?? '',
        channel_id: channel.uuid,
        operation: 'partial_price',
      },
    ]);
    await searchIndexBuilder().tasks();
    expect(await documentOf(alias, shirt)).toMatchObject({ price_min: 7990, price_max: 7990 });

    ok(
      await post(`/product/${shirt.id}/update-channel-listings`, {
        add_or_update: [{ channel: channel.id, is_published: false }],
      }),
    );
    await enqueue([
      { entity_type: 'product', entity_id: uuidOf(shirt.id), operation: 'upsert', priority: 1 },
    ]);
    await searchIndexBuilder().tasks();
    expect(await documentOf(alias, shirt)).toBeNull();
  });

  it('indexes a scheduled product at its publication time (AC-F22-01)', async () => {
    const { alias } = await entry();
    expect(await documentOf(alias, later)).toBeNull();
    await enqueue([{ entity_type: 'product', entity_id: uuidOf(later.id), operation: 'upsert' }]);
    await searchIndexBuilder().tasks();
    expect(await documentOf(alias, later)).toBeNull();
    const [scheduled] = await taskRows();
    expect(scheduled).toMatchObject({
      entity_id: uuidOf(later.id),
      operation: 'upsert',
      priority: 1,
    });
    const publishAt = scheduled?.not_before.getTime() ?? 0;
    expect(publishAt).toBeGreaterThan(Date.now() + HOUR);
    // Not before its time; then within one run of the per-second job.
    expect(await searchIndexBuilder({ now: () => new Date(publishAt - 1000) }).tasks()).toBe(0);
    expect(await searchIndexBuilder({ now: () => new Date(publishAt + 1000) }).tasks()).toBe(1);
    expect(await documentOf(alias, later)).toMatchObject({ name: 'Bučice nove' });
    await clearTasks();
  });

  it('fans a category rename out to its products', async () => {
    const { alias } = await entry();
    ok(await patch(`/category/${category.id}`, { name: 'Utezi i klupe' }));
    await enqueue([
      {
        entity_type: 'category',
        entity_id: decodePublicId('cat', category.id) ?? '',
        operation: 'fan_out',
      },
    ]);
    await searchIndexBuilder().tasks();
    const queued = await taskRows();
    expect(queued.map((row) => [row.entity_type, row.priority])).toContainEqual(['product', 6]);
    await searchIndexBuilder().tasks();
    const doc = (await documentOf(alias, bench)) as { categories: { name: string }[] } | null;
    expect(doc?.categories.map((item) => item.name)).toContain('Utezi i klupe');
    await clearTasks();
  });

  it('backs off failed tasks and parks them after 10 attempts (§8.11)', async () => {
    const real = new PostgresSearchEngine();
    const broken = Object.assign(Object.create(real) as SearchEngine, {
      bulk: () => Promise.reject(new Error('engine is down')),
    });
    await enqueue([{ entity_type: 'product', entity_id: uuidOf(bench.id), operation: 'upsert' }]);
    let now = new Date();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const clock = now;
      await app.inEnvironment(() =>
        searchTaskService(
          searchIndexPorts(environmentId, { engine: () => broken, now: () => clock }),
        ).process(environmentId, Date.now() + 5000),
      );
      const [row] = await taskRows();
      expect(row?.attempts).toBe(attempt);
      if (attempt === 1) {
        expect(row?.not_before.getTime()).toBe(clock.getTime() + 2000);
      }
      if (attempt < MAX_ATTEMPTS) now = new Date(row?.not_before.getTime() ?? 0);
      else expect(Number.isFinite(row?.not_before.getTime())).toBe(false);
    }
    const degraded = await eventsOf('search.index.degraded');
    expect(degraded.at(-1)?.data).toMatchObject({
      alias: (await entry()).alias,
      engine_health: 'ok',
    });
    // A manual reindex brings the parked task back.
    expect(
      ok<{ enqueued: number }>(
        await post('/search-index/reindex-entities', { entity_type: 'product', ids: [bench.id] }),
      ).enqueued,
    ).toBe(1);
    const [revived] = await taskRows();
    expect(revived?.attempts).toBe(0);
    await searchIndexBuilder().tasks();
    expect(await taskRows()).toHaveLength(0);
  });
});

describe('F22.4 writes during a rebuild (§7.1)', () => {
  it('writes building versions too, so the new version has the change at promotion (AC-F22-19)', async () => {
    const before = await entry();
    ok(await post('/search-index/reindex', { scope: 'all' }));
    // The product changes after the watermark, before the bulk load runs.
    ok(await patch(`/product/${bench.id}`, { name: 'Klupa olimpijska' }));
    await enqueue([{ entity_type: 'product', entity_id: uuidOf(bench.id), operation: 'upsert' }]);
    // The finished bulk load waits in catching_up while the task is due.
    await searchIndexBuilder().tick();
    expect((await entry()).building?.status).toBe('catching_up');
    await searchIndexBuilder().tasks();
    expect(await documentOf(before.alias, bench)).toMatchObject({ name: 'Klupa olimpijska' });
    await settle();
    const after = await entry();
    expect(after.live?.index_version).toBe((before.live?.index_version ?? 0) + 1);
    expect(await documentOf(after.alias, bench)).toMatchObject({ name: 'Klupa olimpijska' });
    // The replay records go once no build of the channel needs them.
    const replay = await app.inEnvironment(() =>
      db.execute(sql`select 1 from search_index_task where locked_until = 'infinity'`),
    );
    expect(replay.rows).toHaveLength(0);
  });
});

describe('F22.4 drift check (§8.9)', () => {
  it('queues the products whose document differs from the data', async () => {
    const { alias } = await entry();
    expect(await searchIndexBuilder().drift(1)).toBe(0);
    await app.inEnvironment(() =>
      db.execute(sql`
        update search_engine_document set doc = jsonb_set(doc, '{name}', '"stale"')
        where doc_id = ${bench.id}`),
    );
    expect(await searchIndexBuilder().drift(1)).toBe(1);
    expect((await taskRows()).map((row) => [row.entity_id, row.priority])).toEqual([
      [uuidOf(bench.id), 7],
    ]);
    await searchIndexBuilder().tasks();
    expect(await documentOf(alias, bench)).toMatchObject({ name: 'Klupa olimpijska' });
  });

  it('compares documents independent of key order', () => {
    expect(stableJson({ b: 1, a: { d: [1, 2], c: null } })).toBe(
      stableJson({ a: { c: null, d: [1, 2] }, b: 1 }),
    );
  });

  it('lists reindex_entities as an MCP tool', () => {
    expect(generateTools(registry).map((tool) => tool.operation.name)).toContain(
      'search_index.reindex_entities',
    );
  });
});
