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
