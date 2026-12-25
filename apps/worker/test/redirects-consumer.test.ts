import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions } from '@commerce/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { redirectSlugChangeConsumer } from '../src/consumers/redirects.js';

/** F21.6: a slug change of a public product, collection or brand gets a 301 (§8.4.5, BR-F21-44). */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
let database: TestDatabase;

function envelope(
  type: string,
  subject: { type: string; id: string },
  data: unknown,
  changes: Record<string, unknown> | null,
) {
  return {
    id: newId(),
    type,
    schema_version: 1,
    occurred_at: new Date().toISOString(),
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject,
    sequence: 1,
    subject_sequence: 1,
    channel_id: null,
    data,
    changes,
    correlation_id: null,
    causation_id: null,
    is_test: false,
  } satisfies EventEnvelope;
}

const handle = (event: EventEnvelope) =>
  redirectSlugChangeConsumer.handle(event, { attempt: 1, scope });

const inEnv = <T>(fn: () => Promise<T>) => runInScope(scope, fn);

type Row = typeof schema.urlRedirect.$inferSelect;
const redirects = () =>
  inEnv(async () => {
    const found = await db.execute<Row>(sql`select * from url_redirect order by created_at, id`);
    return found.rows;
  });

const productChange = (id: string, from: string, to: string, data: Record<string, unknown>) =>
  envelope('product.updated', { type: 'product', id: encodePublicId('prd', id) }, data, {
    slug: [from, to],
  });

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'redirects-worker-org',
      primary_email: 'o@example.com',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.store).values({
      id: storeId,
      organization_id: orgId,
      name: 'Shop',
      slug: 'shop',
      default_region_code: 'eu-central',
    });
    await db.insert(schema.environment).values({
      id: envId,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
});

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

describe('auto redirects on slug change (F21.6)', () => {
  it('redirects the old path of a published product to the product, once', async () => {
    const id = newId();
    const event = productChange(id, 'whey-1kg', 'whey-protein-1kg', {
      status: 'active',
      first_published_at: new Date().toISOString(),
    });
    await handle(event);
    await handle(event);
    const rows = (await redirects()).filter((row) => row.origin_entity_id === id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      match_type: 'exact',
      source_path_normalized: '/products/whey-1kg',
      target_type: 'entity',
      target_entity_type: 'product',
      target_entity_id: id,
      status_code: 301,
      origin: 'auto_slug_change',
      is_enabled: true,
    });
    const events = await inEnv(() =>
      db.execute(sql`select 1 from domain_event where type = 'url_redirect.created'`),
    );
    expect(events.rows.length).toBeGreaterThanOrEqual(1);
  });

  it('leaves drafts, unrelated changes and disabled settings alone', async () => {
    const before = (await redirects()).length;
    await handle(
      productChange(newId(), 'draft-a', 'draft-b', { status: 'draft', first_published_at: null }),
    );
    await handle(
      envelope(
        'product.updated',
        { type: 'product', id: encodePublicId('prd', newId()) },
        { status: 'active', first_published_at: new Date().toISOString() },
        { name: ['A', 'B'] },
      ),
    );
    await inEnv(() =>
      db
        .insert(schema.seoSettings)
        .values({ environment_id: envId, auto_redirect_on_slug_change: false }),
    );
    await handle(
      productChange(newId(), 'off-a', 'off-b', { first_published_at: new Date().toISOString() }),
    );
    await inEnv(() => db.update(schema.seoSettings).set({ auto_redirect_on_slug_change: true }));
    expect(await redirects()).toHaveLength(before);
  });

  it('reclaims the new path, collapses chains and keeps manual rules', async () => {
    const brand = newId();
    const chained = newId();
    const reclaimed = newId();
    await inEnv(() =>
      db.insert(schema.urlRedirect).values([
        {
          id: chained,
          environment_id: envId,
          source_path: '/old-brand-page',
          source_path_normalized: '/old-brand-page',
          target_type: 'path',
          target_path: '/brands/acme',
        },
        {
          id: reclaimed,
          environment_id: envId,
          source_path: '/brands/acme-nutrition',
          source_path_normalized: '/brands/acme-nutrition',
          target_type: 'path',
          target_path: '/',
        },
      ]),
    );
    await handle(
      envelope(
        'brand.updated',
        { type: 'brand', id: encodePublicId('brd', brand) },
        { is_visible: true },
        { slug: ['acme', 'acme-nutrition'] },
      ),
    );
    const rows = await redirects();
    const byId = (id: string) => rows.find((row) => row.id === id);
    expect(byId(chained)).toMatchObject({
      target_type: 'entity',
      target_entity_type: 'brand',
      target_entity_id: brand,
      target_path: null,
    });
    expect(byId(reclaimed)).toMatchObject({ is_enabled: false, disabled_reason: 'reclaimed' });
    expect(rows.find((row) => row.source_path_normalized === '/brands/acme')).toMatchObject({
      target_entity_id: brand,
      origin: 'auto_slug_change',
    });

    // A collection with a manual rule on its old path keeps that rule.
    const collection = newId();
    await inEnv(() =>
      db.insert(schema.urlRedirect).values({
        environment_id: envId,
        source_path: '/collections/summer',
        source_path_normalized: '/collections/summer',
        target_type: 'path',
        target_path: '/sale',
      }),
    );
    await handle(
      envelope(
        'collection.updated',
        { type: 'collection', id: encodePublicId('col', collection) },
        { channel_listings: [{ is_published: true, published_at: null }] },
        { slug: ['summer', 'summer-2027'] },
      ),
    );
    const summer = (await redirects()).filter(
      (row) => row.source_path_normalized === '/collections/summer',
    );
    expect(summer).toHaveLength(1);
    expect(summer[0]).toMatchObject({ origin: 'manual', target_path: '/sale' });
  });
});

describe('redirects of a deleted product (AC-F21-17, BR-F21-45)', () => {
  const deleted = (id: string, slug: string, data: Record<string, unknown>) =>
    envelope(
      'product.deleted',
      { type: 'product', id: encodePublicId('prd', id) },
      {
        slug,
        status: 'active',
        first_published_at: new Date().toISOString(),
        ...data,
      },
      null,
    );
  const setBehavior = (product: string) =>
    inEnv(() =>
      db.execute(
        sql`update seo_settings set deleted_entity_behavior = deleted_entity_behavior || ${JSON.stringify({ product })}::jsonb`,
      ),
    );

  it('301s the old URL to the primary category and re-targets redirects to the product', async () => {
    const id = newId();
    const category = newId();
    // An earlier slug change pointed at the product.
    await handle(
      productChange(id, 'creatine-old', 'creatine-300g', {
        status: 'active',
        first_published_at: new Date().toISOString(),
      }),
    );
    await handle(
      deleted(id, 'creatine-300g', { primary_category: encodePublicId('cat', category) }),
    );
    const rows = await redirects();
    expect(
      rows.find((row) => row.source_path_normalized === '/products/creatine-300g'),
    ).toMatchObject({
      target_type: 'entity',
      target_entity_type: 'category',
      target_entity_id: category,
      status_code: 301,
      origin: 'auto_delete',
      origin_entity_id: id,
      is_enabled: true,
    });
    expect(
      rows.find((row) => row.source_path_normalized === '/products/creatine-old'),
    ).toMatchObject({
      target_entity_type: 'category',
      target_entity_id: category,
      origin: 'auto_slug_change',
    });

    // Restored: the product answers its URL again.
    await handle(
      envelope('product.restored', { type: 'product', id: encodePublicId('prd', id) }, {}, null),
    );
    const after = await redirects();
    expect(
      after.find((row) => row.source_path_normalized === '/products/creatine-300g'),
    ).toMatchObject({
      is_enabled: false,
      disabled_reason: 'reclaimed',
    });
  });

  it('follows deleted_entity_behavior: home without a category, gone, none', async () => {
    const home = newId();
    await handle(deleted(home, 'no-category', { primary_category: null }));
    const gone = newId();
    await setBehavior('gone');
    await handle(deleted(gone, 'gone-product', {}));
    const none = newId();
    await setBehavior('none');
    await handle(deleted(none, 'quiet-product', {}));
    await setBehavior('redirect_parent');
    const draft = newId();
    await handle(deleted(draft, 'never-public', { status: 'draft', first_published_at: null }));

    const rows = await redirects();
    const of = (path: string) => rows.find((row) => row.source_path_normalized === path);
    expect(of('/products/no-category')).toMatchObject({
      target_type: 'entity',
      target_entity_type: 'home',
      target_entity_id: null,
      status_code: 301,
    });
    expect(of('/products/gone-product')).toMatchObject({ target_type: 'none', status_code: 410 });
    expect(of('/products/quiet-product')).toBeUndefined();
    expect(of('/products/never-public')).toBeUndefined();
  });
});

describe('redirects of deleted categories, collections and brands (BR-F21-45)', () => {
  const pointingAt = (type: 'category' | 'collection' | 'brand', id: string, path: string) =>
    inEnv(() =>
      db.insert(schema.urlRedirect).values({
        environment_id: envId,
        source_path: path,
        source_path_normalized: path,
        target_type: 'entity',
        target_entity_type: type,
        target_entity_id: id,
      }),
    );
  const of = async (path: string) =>
    (await redirects()).find((row) => row.source_path_normalized === path);

  it('re-targets rules at a deleted category to its living parent or the chosen one', async () => {
    const parent = newId();
    await inEnv(() =>
      db.insert(schema.category).values({
        id: parent,
        environment_id: envId,
        name: 'Oprema',
        slug: 'oprema',
        slug_path: 'oprema',
        path: `/${parent}/`,
        depth: 0,
      }),
    );
    const deletedCategory = (id: string, data: Record<string, unknown>) =>
      envelope(
        'category.deleted',
        { type: 'category', id: encodePublicId('cat', id) },
        { slug: 'bucice', slug_path: 'oprema/tegovi/bucice', is_visible: true, ...data },
        null,
      );
    const first = newId();
    await pointingAt('category', first, '/old-dumbbells');
    await handle(deletedCategory(first, { products_strategy: 'clear', target_category_id: null }));
    expect(await of('/old-dumbbells')).toMatchObject({
      target_entity_type: 'category',
      target_entity_id: parent,
    });
    // The path itself is F08's (BR-F08-12).
    expect(await of('/c/oprema/tegovi/bucice')).toBeUndefined();

    const second = newId();
    const chosen = newId();
    await pointingAt('category', second, '/older-dumbbells');
    await handle(
      deletedCategory(second, {
        products_strategy: 'reassign_to',
        target_category_id: encodePublicId('cat', chosen),
      }),
    );
    expect(await of('/older-dumbbells')).toMatchObject({ target_entity_id: chosen });
  });

  it('answers 410 for a deleted public collection, nothing for one never published', async () => {
    const deletedCollection = (slug: string, published: boolean) =>
      envelope(
        'collection.deleted',
        { type: 'collection', id: encodePublicId('col', newId()) },
        { slug, channel_listings: [{ is_published: published, published_at: null }] },
        null,
      );
    await handle(deletedCollection('black-friday', true));
    await handle(deletedCollection('internal', false));
    expect(await of('/collections/black-friday')).toMatchObject({
      target_type: 'none',
      status_code: 410,
      origin: 'auto_delete',
    });
    expect(await of('/collections/internal')).toBeUndefined();
  });

  it('sends a merged brand to the brand it was merged into', async () => {
    const source = newId();
    const target = newId();
    await pointingAt('brand', source, '/old-olimp');
    await handle(
      envelope(
        'brand.deleted',
        { type: 'brand', id: encodePublicId('brd', source) },
        { slug: 'olimp-labs', is_visible: true, merged_into_id: encodePublicId('brd', target) },
        null,
      ),
    );
    for (const path of ['/brands/olimp-labs', '/old-olimp']) {
      expect(await of(path)).toMatchObject({
        target_entity_type: 'brand',
        target_entity_id: target,
        status_code: 301,
      });
    }
  });
});

describe('redirects of a changed URL pattern (BR-F21-53)', () => {
  const change = (before: Record<string, string>, after: Record<string, string>) =>
    handle(
      envelope(
        'seo_settings.updated',
        { type: 'seo_settings', id: encodePublicId('env', envId) },
        {},
        { url_patterns: [before, after] },
      ),
    );
  const rules = async () => (await redirects()).filter((row) => row.match_type === 'pattern');

  it('writes one rule, points earlier rules at the newest URL and clears the way back', async () => {
    await change({ product: '/products/{slug}' }, { product: '/p/{slug}' });
    await change({ product: '/products/{slug}' }, { product: '/p/{slug}' });
    expect(await rules()).toHaveLength(1);
    await change({ product: '/p/{slug}' }, { product: '/artikal/{slug}' });
    expect(
      (await rules()).map((row) => [row.source_path, row.target_path, row.is_enabled]),
    ).toEqual([
      ['/products/:slug', '/artikal/:slug', true],
      ['/p/:slug', '/artikal/:slug', true],
    ]);
    await change({ product: '/artikal/{slug}' }, { product: '/products/{slug}' });
    expect(
      (await rules()).map((row) => [row.source_path, row.target_path, row.is_enabled]),
    ).toEqual([
      ['/products/:slug', '/artikal/:slug', false],
      ['/p/:slug', '/products/:slug', true],
      ['/artikal/:slug', '/products/:slug', true],
    ]);
  });

  it('redirects each public entity when a rule cannot express the change', async () => {
    const visible = newId();
    const hidden = newId();
    await inEnv(() =>
      db.insert(schema.brand).values([
        { id: visible, environment_id: envId, name: 'Scitec', slug: 'scitec' },
        { id: hidden, environment_id: envId, name: 'Hidden', slug: 'hidden', is_visible: false },
      ]),
    );
    const before = { brand: '/brands/{slug}' };
    const after = { brand: '/brands/{slug}-{id}' };
    await change(before, after);
    await change(before, after);
    const rows = (await redirects()).filter((row) => row.origin_entity_type === 'brand');
    expect(rows.filter((row) => row.origin_entity_id === visible)).toMatchObject([
      {
        match_type: 'exact',
        source_path_normalized: '/brands/scitec',
        target_entity_id: visible,
        origin: 'auto_path_change',
      },
    ]);
    expect(rows.filter((row) => row.origin_entity_id === hidden)).toHaveLength(0);
  });

  it('writes nothing while automatic redirects are off', async () => {
    await inEnv(() => db.update(schema.seoSettings).set({ auto_redirect_on_slug_change: false }));
    const before = (await redirects()).length;
    await change({ collection: '/collections/{slug}' }, { collection: '/k/{slug}' });
    expect(await redirects()).toHaveLength(before);
  });
});
