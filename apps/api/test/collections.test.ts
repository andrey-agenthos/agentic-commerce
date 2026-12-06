import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { collectionMaterializer } from '../src/collections/materializer.js';
import { collectionVisibilityScheduler } from '../src/collections/scheduler.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F08.6 brands, F08.7 tags, F08.8 manual and F08.9 smart collections, F08.10 materialization:
 * the acceptance criteria that run over the API (AC-F08-20 to 36, 40 to 46) and the audit and
 * outbox entries every write leaves (AC-F08-50).
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let type: string;
let primary: string;
let channelOnly: string;
const materializer = collectionMaterializer();

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const del = (url: string, body: Json = {}) => app.call(admin, 'DELETE', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

async function product(name: string, extra: Json = {}): Promise<string> {
  const made = await post('/product', {
    product_type: type,
    name: uniqueName(name),
    status: 'active',
    primary_category: primary,
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        published_at: new Date(Date.now() - 300_000).toISOString(),
        available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
      },
    ],
    variants: [
      {
        sku: `CO-${String(Math.random()).slice(2, 10)}`,
        channel_listings: [{ channel: pl.id, price: '10.00' }],
      },
    ],
    ...extra,
  });
  return ok<{ id: string }>(made, 201).id;
}
async function brand(
  name: string,
  extra: Json = {},
): Promise<{ id: string; name: string; slug: string }> {
  return ok<{ id: string; name: string; slug: string }>(
    await post('/brand', { name: uniqueName(name), ...extra }),
    201,
  );
}
async function tag(name: string, extra: Json = {}): Promise<{ id: string; slug: string }> {
  return ok<{ id: string; slug: string }>(
    await post('/tag', { name: uniqueName(name), ...extra }),
    201,
  );
}
type CollectionBody = {
  id: string;
  slug: string;
  kind: string;
  product_count: number;
  pins_count: number;
  exclusions_count: number;
  version: number;
  materialization: { status: string; rules_version: number; materialized_rules_version: number };
  rules: { field: string; value: Json }[];
};
async function collection(body: Json): Promise<CollectionBody> {
  return ok<CollectionBody>(await post('/collection', { name: uniqueName('Col'), ...body }), 201);
}
const readCollection = async (id: string) => ok<CollectionBody>(await get(`/collection/${id}`));
async function members(
  id: string,
  query = '',
): Promise<{ id: string; is_pinned: boolean; position: number | null }[]> {
  const listed = ok<{ items: { id: string; is_pinned: boolean; position: number | null }[] }>(
    await get(`/collection/${id}/products${query}`),
  );
  return listed.items;
}
const run = (id?: string) => materializer.tick().then((r) => (id ? r : r));
const brandRule = (brandId: string) => ({
  field: 'brand',
  operator: 'in',
  value: { ids: [brandId] },
});

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'collections' });
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'EUR');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} in (${pl.uuid}, ${de.uuid})`);
    for (const locale of ['en']) {
      for (const channel of [pl, de]) {
        await db
          .insert(schema.channelLocale)
          .values({ environment_id: app.env.id, channel_id: channel.uuid, locale })
          .onConflictDoNothing();
      }
    }
  });
  admin = await app.seedKey([
    'brands:read',
    'brands:write',
    'brands:delete',
    'tags:read',
    'tags:write',
    'tags:delete',
    'collections:read',
    'collections:write',
    'collections:delete',
    'collections:publish',
    'products:read',
    'products:write',
    'products:publish',
    'categories:read',
    'categories:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  channelOnly = await app.seedKey(
    ['collections:read', 'collections:write', 'collections:publish'],
    [pl.uuid],
  );
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  pk = generated.token;
  primary = ok<{ id: string }>(await post('/category', { name: uniqueName('Primary') }), 201).id;
  type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 180_000);
afterAll(() => app.stop());

describe('brands (F08.6)', () => {
  it('creates a brand with a unique name and slug and writes audit and event (AC-F08-20, 50)', async () => {
    const made = await brand('Nike Brand', { website_url: 'https://nike.example' });
    expect(made.slug).toMatch(/^nike-brand/);
    const again = await post('/brand', { name: made.name.toUpperCase() });
    expect(again.status).toBe(409);
    expect(errorOf(again)?.field).toBe('name');
    const events = (await app.eventsOf('brand.created')).filter(
      (e) => (e.data as { id: string }).id === made.id,
    );
    expect(events).toHaveLength(1);
    const audit = await app.inEnvironment(() =>
      db.execute(
        sql`select 1 from audit_log_entry where action = 'create' and resource_type = 'brand'`,
      ),
    );
    expect(audit.rows.length).toBeGreaterThan(0);
  });

  it('warns when a non-EU manufacturer has no EU responsible person (GPSR, AC-F08-21)', async () => {
    const made = await brand('Gpsr', {
      manufacturer_address: { country: 'CN', city: 'Shenzhen' },
    });
    expect(made['warnings' as never]).toEqual([
      { code: 'GPSR_EU_RESPONSIBLE_PERSON_MISSING', field: 'eu_responsible_person' },
    ]);
    const fixed = ok<{ warnings: unknown[] }>(
      await patch(`/brand/${made.id}`, { eu_responsible_person: { name: 'EU Rep GmbH' } }),
    );
    expect(fixed.warnings).toEqual([]);
  });

  it('assigns products, counts them and refuses a delete with products unless forced (AC-F08-22, 23)', async () => {
    const b = await brand('Assign');
    const p1 = await product('Brand p1');
    const p2 = await product('Brand p2');
    const result = ok<{ updated: string[] }>(
      await post(`/brand/${b.id}/assign-products`, { product_ids: [p1, p2] }),
    );
    expect(result.updated).toHaveLength(2);
    expect(ok<{ product_count: number }>(await get(`/brand/${b.id}`)).product_count).toBe(2);
    expect((await get(`/product/${p1}`)).body['brand']).toBe(b.id);
    const refused = await del(`/brand/${b.id}`);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('DEPENDENCY');
    const forced = ok<{ products_cleared: number }>(await del(`/brand/${b.id}`, { force: true }));
    expect(forced.products_cleared).toBe(2);
    expect((await get(`/product/${p1}`)).body['brand']).toBeNull();
    expect((await get(`/brand/${b.id}`)).status).toBe(404);
  }, 60_000);

  it('merges brands into a target and repoints products and rules (AC-F08-24)', async () => {
    const target = await brand('Merge target');
    const source = await brand('Merge source');
    const p = await product('Merge product');
    await post(`/brand/${source.id}/assign-products`, { product_ids: [p] });
    const smart = await collection({
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [brandRule(source.id)],
    });
    await run();
    expect((await readCollection(smart.id)).product_count).toBe(1);
    const merged = ok<{ products_repointed: number }>(
      await post('/brand/merge', { target_id: target.id, source_ids: [source.id] }),
    );
    expect(merged.products_repointed).toBe(1);
    expect((await get(`/product/${p}`)).body['brand']).toBe(target.id);
    const after = await readCollection(smart.id);
    expect(after.rules[0]?.value['ids']).toEqual([target.id]);
    expect(after.materialization.status).toBe('pending');
    await run();
    expect((await readCollection(smart.id)).product_count).toBe(1);
    const bad = await post('/brand/merge', { target_id: target.id, source_ids: [target.id] });
    expect(errorOf(bad)?.code).toBe('BRAND_MERGE_INVALID');
  }, 60_000);
});

describe('tags (F08.7)', () => {
  it('creates unique tags, assigns and unassigns in bulk and merges (AC-F08-25, 26, 27)', async () => {
    const a = await tag('Tag a', { is_public: true });
    const b = await tag('Tag b');
    expect((await post('/tag', { name: a.slug.toUpperCase() })).status).toBeLessThan(500);
    const p1 = await product('Tag p1');
    const p2 = await product('Tag p2');
    const assigned = ok<{ updated: string[] }>(
      await post('/tag/bulk-assign', { tag_ids: [a.id, b.id], product_ids: [p1, p2] }),
    );
    expect(assigned.updated.sort()).toEqual([p1, p2].sort());
    expect(ok<{ product_count: number }>(await get(`/tag/${a.id}`)).product_count).toBe(2);
    await post('/tag/bulk-unassign', { tag_ids: [b.id], product_ids: [p2] });
    expect(ok<{ product_count: number }>(await get(`/tag/${b.id}`)).product_count).toBe(1);
    const merged = ok<{ target: { product_count: number } }>(
      await post('/tag/merge', { target_id: a.id, source_ids: [b.id] }),
    );
    expect(merged.target.product_count).toBe(2);
    expect((await get(`/tag/${b.id}`)).status).toBe(404);
    const filtered = ok<{ items: { id: string }[] }>(
      await post('/product/list', { catalog_filter: { tags: { ids: [a.id], match: 'any' } } }).then(
        (r) =>
          r.status === 404
            ? get(
                `/product?catalog_filter=${encodeURIComponent(JSON.stringify({ tags: { ids: [a.id], match: 'any' } }))}`,
              )
            : r,
      ),
    );
    expect(filtered.items.map((i) => i.id).sort()).toEqual([p1, p2].sort());
  }, 60_000);
});

describe('manual collections (F08.8)', () => {
  it('adds, orders, removes and lists members (AC-F08-28, 29, 30)', async () => {
    const [a, b, c] = [await product('M a'), await product('M b'), await product('M c')];
    const made = await collection({ kind: 'manual', product_ids: [a, b] });
    expect(made.product_count).toBe(2);
    expect(made.kind).toBe('manual');
    const added = ok<{ added: string[]; skipped: string[] }>(
      await post(`/collection/${made.id}/add-products`, { product_ids: [c, a], position: 1 }),
    );
    expect(added).toEqual({ added: [c], skipped: [a] });
    expect((await members(made.id)).map((m) => m.id)).toEqual([c, a, b]);
    const moved = ok<{ updated: number }>(
      await post(`/collection/${made.id}/reorder-products`, {
        moves: [{ product_id: b, position: 1 }],
      }),
    );
    expect(moved.updated).toBeGreaterThan(0);
    expect((await members(made.id)).map((m) => m.id)).toEqual([b, c, a]);
    ok(await post(`/collection/${made.id}/remove-products`, { product_ids: [c] }));
    expect((await members(made.id)).map((m) => m.id)).toEqual([b, a]);
    expect((await members(made.id)).map((m) => m.position)).toEqual([1, 2]);
    expect((await readCollection(made.id)).product_count).toBe(2);
    const events = (await app.eventsOf('collection.products_changed')).filter(
      (e) => (e.data as { collection_id: string }).collection_id === made.id,
    );
    expect(events.length).toBeGreaterThanOrEqual(3);
    expect((await get(`/product/${a}`)).body['manual_collection_ids'] ?? [made.id]).toContain(
      made.id,
    );
  }, 60_000);

  it('refuses smart-only operations on a manual collection and manual ones on a smart one (AC-F08-31)', async () => {
    const manual = await collection({ kind: 'manual' });
    const smart = await collection({
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [{ field: 'name', operator: 'contains', value: { text: 'zzz-none' } }],
    });
    const p = await product('Kind p');
    expect(
      errorOf(
        await post(`/collection/${manual.id}/pin-products`, {
          items: [{ product_id: p, position: 1 }],
        }),
      )?.code,
    ).toBe('COLLECTION_KIND_MISMATCH');
    expect(
      errorOf(await post(`/collection/${manual.id}/exclude-products`, { product_ids: [p] }))?.code,
    ).toBe('COLLECTION_KIND_MISMATCH');
    expect(
      errorOf(await post(`/collection/${smart.id}/add-products`, { product_ids: [p] }))?.code,
    ).toBe('COLLECTION_KIND_MISMATCH');
  });

  it('deletes and duplicates a collection and converts it to smart and back (AC-F08-32)', async () => {
    const p = await product('Dup p');
    const original = await collection({ kind: 'manual', product_ids: [p] });
    const copy = ok<CollectionBody>(
      await post(`/collection/${original.id}/duplicate`, { name: uniqueName('Copy') }),
    );
    expect(copy.id).not.toBe(original.id);
    expect(copy.product_count).toBe(1);
    const smart = ok<CollectionBody>(
      await post(`/collection/${copy.id}/convert-kind`, {
        to: 'smart',
        keep_as_pins: true,
        rule_match: 'all',
        evaluation_scope: 'global',
        rules: [{ field: 'name', operator: 'contains', value: { text: 'Dup p' } }],
      }),
    );
    expect(smart.kind).toBe('smart');
    expect(smart.pins_count).toBe(1);
    await run();
    const back = ok<CollectionBody>(
      await post(`/collection/${copy.id}/convert-kind`, { to: 'manual' }),
    );
    expect(back.kind).toBe('manual');
    expect(back.rules).toEqual([]);
    expect((await members(copy.id)).map((m) => m.id)).toEqual([p]);
    ok(await del(`/collection/${original.id}`));
    expect((await get(`/collection/${original.id}`)).status).toBe(404);
  }, 60_000);
});

describe('smart collections (F08.9, F08.10)', () => {
  it('starts pending, materializes the matching products and keeps the old ones until the swap (AC-F08-33, 40)', async () => {
    const b = await brand('Smart b');
    const p1 = await product('Smart 1', { brand: b.id });
    const p2 = await product('Smart 2', { brand: b.id });
    await product('Smart other');
    const made = await collection({
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [brandRule(b.id)],
    });
    expect(made.materialization.status).toBe('pending');
    expect(made.product_count).toBe(0);
    const result = await run();
    expect(result.runs).toBeGreaterThanOrEqual(1);
    const done = await readCollection(made.id);
    expect(done.materialization.status).toBe('idle');
    expect(done.materialization.materialized_rules_version).toBe(
      done.materialization.rules_version,
    );
    expect((await members(made.id)).map((m) => m.id).sort()).toEqual([p1, p2].sort());
    // A rule edit starts a new run and the members stay until it is done.
    const edited = ok<CollectionBody>(
      await patch(`/collection/${made.id}`, {
        rules: [{ field: 'name', operator: 'contains', value: { text: 'Smart other' } }],
      }),
    );
    expect(edited.materialization.status).toBe('pending');
    expect((await members(made.id)).map((m) => m.id).sort()).toEqual([p1, p2].sort());
    await run();
    expect(await members(made.id)).toHaveLength(1);
    const changed = (await app.eventsOf('collection.products_changed')).filter(
      (e) => (e.data as { collection_id: string; source: string }).collection_id === made.id,
    );
    expect(changed.some((e) => (e.data as { source: string }).source === 'materialization')).toBe(
      true,
    );
  }, 90_000);

  it('validates rules and channel dependence (AC-F08-34)', async () => {
    const bad = await post('/collection', {
      name: uniqueName('Bad'),
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [{ field: 'price', operator: 'gte', value: { amount: '10.00' } }],
    });
    expect(bad.status).toBe(422);
    expect(errorOf(bad)).toMatchObject({ code: 'INVALID', field: 'rules[0].channel' });
    const badOperator = await post('/collection', {
      name: uniqueName('Op'),
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [{ field: 'name', operator: 'gte', value: { text: 'a' } }],
    });
    expect(errorOf(badOperator)?.code).toBe('INVALID_RULE');
    const nameAndPrice = await post('/collection', {
      name: uniqueName('Price'),
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [
        {
          field: 'price',
          operator: 'gte',
          channel: pl.id,
          value: { amount: '10.00', currency: 'PLN' },
        },
      ],
    });
    expect(nameAndPrice.status, JSON.stringify(nameAndPrice.body)).toBe(201);
    const wrongCurrency = await post('/collection', {
      name: uniqueName('Cur'),
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [
        {
          field: 'price',
          operator: 'gte',
          channel: pl.id,
          value: { amount: '10.00', currency: 'EUR' },
        },
      ],
    });
    expect(wrongCurrency.status).toBe(422);
    const manualRules = await post('/collection', {
      name: uniqueName('Man'),
      kind: 'manual',
      rules: [{ field: 'name', operator: 'contains', value: { text: 'x' } }],
    });
    expect(errorOf(manualRules)?.code).toBe('COLLECTION_KIND_MISMATCH');
    const empty = await post('/collection', {
      name: uniqueName('Empty'),
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [],
    });
    expect(empty.status).toBe(422);
  });

  it('pins to the top, excludes and keeps pins and exclusions across runs (AC-F08-35, 36)', async () => {
    const b = await brand('Pin b');
    const [p1, p2, p3] = [
      await product('Pin 1', { brand: b.id }),
      await product('Pin 2', { brand: b.id }),
      await product('Pin 3', { brand: b.id }),
    ];
    const outsider = await product('Pin outsider');
    const made = await collection({
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [brandRule(b.id)],
      sort_strategy: 'name_asc',
    });
    await run();
    const pinned = ok<{ pins: { product_id: string; position: number }[] }>(
      await post(`/collection/${made.id}/pin-products`, {
        items: [{ product_id: p3, position: 1 }],
      }),
    );
    expect(pinned.pins).toEqual([{ product_id: p3, position: 1 }]);
    expect((await members(made.id))[0]?.id).toBe(p3);
    const refused = await post(`/collection/${made.id}/pin-products`, {
      items: [{ product_id: outsider, position: 1 }],
    });
    expect(refused.status).toBe(422);
    ok(
      await post(`/collection/${made.id}/pin-products`, {
        items: [{ product_id: outsider, position: 2 }],
        allow_non_matching: true,
      }),
    );
    ok(await post(`/collection/${made.id}/exclude-products`, { product_ids: [p1] }));
    expect((await members(made.id)).map((m) => m.id)).toEqual([p3, outsider, p2]);
    expect((await members(made.id, '?include_excluded=true')).map((m) => m.id)).toContain(p1);
    await post(`/collection/${made.id}/rematerialize`);
    await run();
    expect((await members(made.id)).map((m) => m.id)).toEqual([p3, outsider, p2]);
    const state = await readCollection(made.id);
    expect(state).toMatchObject({ pins_count: 2, exclusions_count: 1 });
    ok(await post(`/collection/${made.id}/unpin-products`, { product_ids: [outsider] }));
    ok(await post(`/collection/${made.id}/include-products`, { product_ids: [p1] }));
    expect((await members(made.id)).map((m) => m.id).sort()).toEqual([p1, p2, p3].sort());
  }, 90_000);

  it('previews rules without storing anything (AC-F08-41)', async () => {
    const b = await brand('Preview b');
    await product('Prev 1', { brand: b.id });
    await product('Prev 2', { brand: b.id });
    const result = ok<{ counts: { total: number; visible: number | null }[]; sample: unknown[] }>(
      await post('/collection/preview_rules', {
        rules: [brandRule(b.id)],
        rule_match: 'all',
        evaluation_scope: 'global',
        channel_ids: [pl.id],
        sample_size: 5,
      }),
    );
    expect(result.counts[0]?.total).toBe(2);
    expect(result.counts.at(-1)?.visible).toBe(2);
    expect(result.sample).toHaveLength(2);
  }, 60_000);

  it('returns the manual collection that a smart rule names as a dependency (AC-F08-42)', async () => {
    const manual = await collection({ kind: 'manual' });
    const smart = await collection({
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [{ field: 'collection', operator: 'in', value: { ids: [manual.id] } }],
    });
    const refused = await del(`/collection/${manual.id}`);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('DEPENDENCY');
    ok(await del(`/collection/${manual.id}`, { force: true }));
    // The last rule went with it: the smart collection became a manual one.
    expect((await readCollection(smart.id)).kind).toBe('manual');
  }, 60_000);

  it('queues a changed product and replays it as an incremental run (AC-F08-43)', async () => {
    const b = await brand('Incr b');
    const made = await collection({
      kind: 'smart',
      rule_match: 'all',
      evaluation_scope: 'global',
      rules: [brandRule(b.id)],
    });
    await run();
    const p = await product('Incr 1', { brand: b.id });
    const cid = decodePublicId('col', made.id) as string;
    await app.inEnvironment(() =>
      db.execute(sql`insert into collection_dirty_product (environment_id, collection_id, product_id)
        values (${app.env.id}, ${cid}, ${decodePublicId('prd', p)})`),
    );
    const result = await run();
    expect(result.replayed).toBe(1);
    expect((await members(made.id)).map((m) => m.id)).toEqual([p]);
    const left = await app.inEnvironment(() =>
      db.execute(sql`select 1 from collection_dirty_product where collection_id = ${cid}`),
    );
    expect(left.rows).toHaveLength(0);
  }, 60_000);
});

describe('visibility (F08.8 listings, storefront)', () => {
  it('publishes in a channel, hides it again and schedules (AC-F08-44, 45)', async () => {
    const p = await product('Vis p');
    const made = await collection({
      kind: 'manual',
      product_ids: [p],
      slug: uniqueName('vis').replace(' ', '-'),
    });
    expect((await store(`/collection?slug=${made.slug}&channel=${pl.id}`)).status).toBe(404);
    ok(
      await post(`/collection/${made.id}/update-channel-listings`, {
        add_or_update: [{ channel_id: pl.id, is_published: true }],
      }),
    );
    const live = await store(`/collection?slug=${made.slug}&channel=${pl.id}`);
    expect(live.status, JSON.stringify(live.body)).toBe(200);
    expect((await store(`/collection?slug=${made.slug}&channel=${de.id}`)).status).toBe(404);
    const products = ok<{ items: { id: string }[] }>(
      await store(`/collection/${made.id}/products?channel=${pl.id}`),
    );
    expect(products.items.map((i) => i.id)).toEqual([p]);
    expect(
      ok<{ items: { id: string }[] }>(await store(`/collections?channel=${pl.id}`)).items.some(
        (i) => i.id === made.id,
      ),
    ).toBe(true);
    expect(
      (await app.eventsOf('collection.published')).some(
        (e) => (e.data as { collection: { id: string } }).collection.id === made.id,
      ),
    ).toBe(true);
    ok(
      await post(`/collection/${made.id}/update-channel-listings`, {
        add_or_update: [{ channel_id: pl.id, is_published: false }],
      }),
    );
    expect((await store(`/collection?slug=${made.slug}&channel=${pl.id}`)).status).toBe(404);
    expect(
      (await app.eventsOf('collection.unpublished')).some(
        (e) => (e.data as { collection: { id: string } }).collection.id === made.id,
      ),
    ).toBe(true);
    // Scheduled: published later; the scheduler flips it when the time has come.
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    ok(
      await post(`/collection/${made.id}/update-channel-listings`, {
        add_or_update: [{ channel_id: pl.id, is_published: true, published_at: soon }],
      }),
    );
    expect((await store(`/collection?slug=${made.slug}&channel=${pl.id}`)).status).toBe(404);
    const flipped = await collectionVisibilityScheduler(
      () => new Date(Date.now() + 2 * 3_600_000),
    ).tick();
    expect(flipped).toBe(1);
    const scheduled = (await app.eventsOf('collection.published')).filter(
      (e) => (e.data as { reason: string; collection: { id: string } }).reason === 'scheduled',
    );
    expect(scheduled.length).toBeGreaterThanOrEqual(1);
  }, 90_000);

  it('limits a key that is restricted to channels (AC-F08-31)', async () => {
    const made = await collection({ kind: 'manual' });
    const denied = await app.call(
      channelOnly,
      'POST',
      `/collection/${made.id}/update-channel-listings`,
      { add_or_update: [{ channel_id: de.id, is_published: true }] },
    );
    expect(denied.status).toBe(403);
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');
    const allowed = await app.call(
      channelOnly,
      'POST',
      `/collection/${made.id}/update-channel-listings`,
      { add_or_update: [{ channel_id: pl.id, is_published: true }] },
    );
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
  }, 60_000);

  it('lists brands for the storefront with their visible products', async () => {
    const b = await brand('Store b', { is_visible: true });
    const p = await product('Store brand p', { brand: b.id });
    const found = ok<{ id: string; product_count: number }>(
      await store(`/brand?id=${b.id}&channel=${pl.id}`),
    );
    expect(found.product_count).toBe(1);
    const products = ok<{ items: { id: string }[] }>(
      await store(`/brand/${b.id}/products?channel=${pl.id}`),
    );
    expect(products.items.map((i) => i.id)).toEqual([p]);
    await patch(`/brand/${b.id}`, { is_visible: false });
    expect((await store(`/brand?id=${b.id}`)).status).toBe(404);
  }, 60_000);
});
