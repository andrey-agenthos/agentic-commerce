import 'reflect-metadata';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { NoCdn } from '../src/media/ports.js';
import {
  clearUsageHandlers,
  reconcileEnvironmentUsages,
  registerUsageDetacher,
  registerUsageSource,
  removeEntityUsages,
  syncAssetUsages,
} from '../src/media/usages.js';
import { purgeDueAssets, reconcileAllUsages } from '../src/media/trash.js';
import { NoopAuditWriter } from '../src/audit/ports.js';

const orgId = newId();
const storeId = newId();
const env: ResolvedEnvironment = {
  id: newId(),
  organizationId: orgId,
  storeId,
  kind: 'production',
  status: 'active',
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(host === '127.0.0.1' ? env : null),
  byId: (id) => Promise.resolve(id === env.id ? env : null),
};

let database: TestDatabase;
let app: NestFastifyApplication;
let writer: string;
let deleter: string;
const storage = new InMemoryMediaStorage();
const cdn = new NoCdn();

async function seedKey(permissions: string[]): Promise<string> {
  const kind: EnvironmentKeyKind = 'restricted';
  const generated = generateToken(kind, 'live');
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: storeId,
      environment_id: env.id,
      kind,
      mode: 'live',
      name: `seed ${permissions.join(',')}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: 'v1',
      permissions,
    }),
  );
  return generated.token;
}

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
type Json = Record<string, any>;
async function call(
  token: string | undefined,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await app.inject({
    method,
    url: `/admin/api${url}`,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const get = (url: string) => call(writer, 'GET', url);
const post = (url: string, body: Json = {}) => call(writer, 'POST', url, body);
const patch = (url: string, body: Json) => call(writer, 'PATCH', url, body);
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0];

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

async function insertAsset(values: Partial<typeof schema.asset.$inferInsert> = {}) {
  const [row] = await inEnvironment(() =>
    db
      .insert(schema.asset)
      .values({
        kind: 'image',
        status: 'ready',
        source: 'upload',
        name: 'Photo',
        seo_filename: 'photo',
        ...values,
      })
      .returning(),
  );
  if (!row) throw new Error('insert failed');
  return row;
}
const aid = (id: string) => encodePublicId('ast', id);

async function makeFolder(name: string, parent?: string) {
  const response = await post('/asset-folder', { name, ...(parent ? { parent_id: parent } : {}) });
  expect(response.status).toBe(201);
  return response.body;
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'media-org',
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
      id: env.id,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
  await inEnvironment(() => provisionMedia());
  // The gateway's request buckets (F04.7) are not under test here; they would answer first.
  const unlimited = {
    take: () =>
      Promise.resolve({ allowed: true, remaining: 1000, resetSeconds: 0, retryAfterSeconds: 0 }),
  };
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    { environments, rateLimitStore: unlimited, media: { storage, cdn } },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey(['assets:read', 'assets:write']);
  deleter = await seedKey(['assets:read', 'assets:write', 'assets:delete']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const product1 = newId();
const product2 = newId();
const inScope = <T>(fn: () => Promise<T>) => inEnvironment(() => db.transaction(fn));

async function addVersion(assetUuid: string, key: string, bytes = 1000) {
  await storage.put(key, new Uint8Array(bytes), 'image/png');
  await inEnvironment(() =>
    db.insert(schema.assetVersion).values({
      asset_id: assetUuid,
      version_number: 1,
      storage_key: key,
      original_filename: 'a.png',
      mime_type: 'image/png',
      bytes,
      uploaded_bytes: bytes,
      checksum_sha256: 'a'.repeat(64),
      uploaded_checksum_sha256: 'a'.repeat(64),
      is_current: true,
    }),
  );
}

const useProduct = (productId: string, assets: string[], field = 'media') =>
  inScope(() =>
    syncAssetUsages({
      entityType: 'product',
      entityId: productId,
      field,
      refs: assets.map((assetId) => ({ assetId })),
    }),
  );

describe('asset_usage.sync (§8.9.2)', () => {
  it('adds and removes references and keeps usage_count in step', async () => {
    const a = await insertAsset();
    const b = await insertAsset();
    await useProduct(product1, [aid(a.id), aid(b.id)]);
    await useProduct(product2, [aid(a.id)]);
    const counts = async () =>
      (await inEnvironment(() => db.select().from(schema.asset)))
        .filter((r) => [a.id, b.id].includes(r.id))
        .map((r) => [r.id === a.id ? 'a' : 'b', r.usage_count, r.last_used_at !== null]);
    expect((await counts()).sort()).toEqual([
      ['a', 2, true],
      ['b', 1, true],
    ]);
    const removed = await useProduct(product1, [aid(a.id)]);
    expect(removed).toEqual({ added: 0, removed: 1 });
    expect((await counts()).sort()).toEqual([
      ['a', 2, true],
      ['b', 0, true],
    ]);
    // Idempotent: the same set again changes nothing.
    expect(await useProduct(product1, [aid(a.id)])).toEqual({ added: 0, removed: 0 });
    await inScope(() => removeEntityUsages('product', product1));
    await inScope(() => removeEntityUsages('product', product2));
    expect((await counts()).sort()).toEqual([
      ['a', 0, true],
      ['b', 0, true],
    ]);
  });

  it('refuses trashed, failed and unknown assets and unknown entity types', async () => {
    const trashed = await insertAsset({ deleted_at: new Date() });
    const failed = await insertAsset({ status: 'failed' });
    await expect(useProduct(newId(), [aid(trashed.id)])).rejects.toMatchObject({
      items: [{ code: 'ASSET_DELETED' }],
    });
    await expect(useProduct(newId(), [aid(failed.id)])).rejects.toMatchObject({
      items: [{ code: 'ASSET_NOT_READY' }],
    });
    await expect(useProduct(newId(), [aid(newId())])).rejects.toMatchObject({
      items: [{ code: 'ASSET_NOT_FOUND' }],
    });
    await expect(
      inScope(() =>
        syncAssetUsages({ entityType: 'nope', entityId: newId(), field: 'x', refs: [] }),
      ),
    ).rejects.toMatchObject({ items: [{ code: 'UNKNOWN_USAGE_ENTITY' }] });
  });

  it('AC-F09-17: a private asset cannot be a storefront-visible reference', async () => {
    const priv = await insertAsset({ visibility: 'private' });
    await expect(useProduct(newId(), [aid(priv.id)])).rejects.toMatchObject({
      items: [{ code: 'ASSET_PRIVATE' }],
    });
    // Admin-only contexts and entity types that issue signed links are allowed (BR-F09-12).
    await inScope(() =>
      syncAssetUsages({
        entityType: 'product',
        entityId: newId(),
        field: 'internal',
        refs: [{ assetId: aid(priv.id) }],
        isStorefrontVisible: false,
      }),
    );
    await inScope(() =>
      syncAssetUsages({
        entityType: 'digital_content',
        entityId: newId(),
        field: 'file',
        refs: [{ assetId: aid(priv.id) }],
      }),
    );
  });

  it('blocks making an asset public while a private-only usage exists (BR-F09-11)', async () => {
    const priv = await insertAsset({ visibility: 'private' });
    await inScope(() =>
      syncAssetUsages({
        entityType: 'digital_content',
        entityId: newId(),
        field: 'file',
        refs: [{ assetId: aid(priv.id) }],
      }),
    );
    const result = await patch(`/asset/${aid(priv.id)}`, { visibility: 'public' });
    expect(result.status).toBe(409);
    expect(errorOf(result.body)?.code).toBe('ASSET_IN_PRIVATE_CONTEXT');
  });
});

describe('asset.usages', () => {
  it('lists the references with a total and pages', async () => {
    const a = await insertAsset();
    const owner = newId();
    await useProduct(owner, [aid(a.id)], 'media');
    await useProduct(owner, [aid(a.id)], 'seo.og_image');
    const page = await post(`/asset/${aid(a.id)}/usages`, { first: 1 });
    expect(page.status).toBe(200);
    expect(page.body['total']).toBe(2);
    expect(page.body['items']).toHaveLength(1);
    expect(page.body['items'][0]).toMatchObject({
      entity_type: 'product',
      entity_id: encodePublicId('prd', owner),
      detachable: true,
    });
    const next = await post(`/asset/${aid(a.id)}/usages`, {
      first: 1,
      after: page.body['next_after'],
    });
    expect(next.body['items']).toHaveLength(1);
    expect(next.body['next_after']).toBeNull();
    await inScope(() => removeEntityUsages('product', owner));
  });
});

describe('asset.delete, restore and purge (BR-F09-61, 62)', () => {
  it('trashes an unused asset and restores it', async () => {
    const a = await insertAsset();
    const del = await call(deleter, 'DELETE', `/asset/${aid(a.id)}`, {});
    expect(del.status).toBe(200);
    expect(del.body).toMatchObject({ status: 'trashed', detached_usages: 0 });
    const [row] = await inEnvironment(() =>
      db
        .select()
        .from(schema.asset)
        .where(sql`${schema.asset.id} = ${a.id}`),
    );
    expect(row?.deleted_at).not.toBeNull();
    expect(row?.purge_after).not.toBeNull();
    expect((await get(`/asset/${aid(a.id)}`)).status).toBe(404);
    expect(cdn.purged.flat()).toContain(aid(a.id));
    const restored = await call(deleter, 'POST', `/asset/${aid(a.id)}/restore`, {});
    expect(restored.status).toBe(200);
    expect(restored.body['deleted_at']).toBeNull();
    const again = await call(deleter, 'POST', `/asset/${aid(a.id)}/restore`, {});
    expect(again.status).toBe(409);
    expect(errorOf(again.body)?.code).toBe('STATE_TRANSITION');
  });

  it('needs assets:delete', async () => {
    const a = await insertAsset();
    const denied = await call(writer, 'DELETE', `/asset/${aid(a.id)}`, {});
    expect(denied.status).toBe(403);
  });

  it('AC-F09-12: block refuses with both usages; detach removes them through the owner', async () => {
    const a = await insertAsset();
    const removedByOwner: string[] = [];
    registerUsageDetacher('product', async (request) => {
      removedByOwner.push(request.entityId);
      await syncAssetUsages({
        entityType: 'product',
        entityId: request.entityId,
        field: request.field,
        refs: [],
      });
    });
    await useProduct(product1, [aid(a.id)]);
    await useProduct(product2, [aid(a.id)]);
    const blocked = await call(deleter, 'DELETE', `/asset/${aid(a.id)}`, { on_usage: 'block' });
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked.body)?.code).toBe('DEPENDENCY');
    expect(errorOf(blocked.body)?.details?.['usages']).toHaveLength(2);
    const detached = await call(deleter, 'DELETE', `/asset/${aid(a.id)}`, { on_usage: 'detach' });
    expect(detached.status).toBe(200);
    expect(detached.body).toMatchObject({ status: 'trashed', detached_usages: 2 });
    expect(removedByOwner.sort()).toEqual([product1, product2].sort());
    const [row] = await inEnvironment(() =>
      db
        .select()
        .from(schema.asset)
        .where(sql`${schema.asset.id} = ${a.id}`),
    );
    expect(row?.usage_count).toBe(0);
    expect(row?.deleted_at).not.toBeNull();
    clearUsageHandlers();
  });

  it('AC-F09-13: a non-detachable usage fails DETACH_INCOMPLETE and nothing changes', async () => {
    const a = await insertAsset({ visibility: 'private' });
    registerUsageDetacher('product', async (request) => {
      await syncAssetUsages({
        entityType: 'product',
        entityId: request.entityId,
        field: request.field,
        refs: [],
      });
    });
    await useProduct(product1, [aid(a.id)]).catch(() => undefined);
    const contentId = newId();
    await inScope(() =>
      syncAssetUsages({
        entityType: 'digital_content',
        entityId: contentId,
        field: 'file',
        refs: [{ assetId: aid(a.id) }],
      }),
    );
    await inScope(() =>
      syncAssetUsages({
        entityType: 'product',
        entityId: product1,
        field: 'internal',
        refs: [{ assetId: aid(a.id) }],
        isStorefrontVisible: false,
      }),
    );
    const failed = await call(deleter, 'DELETE', `/asset/${aid(a.id)}`, { on_usage: 'detach' });
    expect(failed.status).toBe(409);
    expect(errorOf(failed.body)?.code).toBe('DETACH_INCOMPLETE');
    expect(errorOf(failed.body)?.details?.['usages']).toEqual([
      expect.objectContaining({ entity_type: 'digital_content', detachable: false }),
    ]);
    const [row] = await inEnvironment(() =>
      db
        .select()
        .from(schema.asset)
        .where(sql`${schema.asset.id} = ${a.id}`),
    );
    expect(row?.deleted_at).toBeNull();
    expect(row?.usage_count).toBe(2);
    clearUsageHandlers();
    await inScope(() => removeEntityUsages('digital_content', contentId));
    await inScope(() => removeEntityUsages('product', product1));
  });

  it('bulk delete reports each asset on its own', async () => {
    const free = await insertAsset();
    const used = await insertAsset();
    await useProduct(product1, [aid(used.id)]);
    const result = await call(deleter, 'POST', '/asset/bulk-delete', {
      ids: [aid(free.id), aid(used.id)],
      on_usage: 'block',
    });
    expect(result.status).toBe(200);
    expect((result.body['items'] as Json[]).map((i) => [i.ok, i.error?.code ?? null])).toEqual([
      [true, null],
      [false, 'DEPENDENCY'],
    ]);
    await inScope(() => removeEntityUsages('product', product1));
  });

  it('purge needs a trashed asset without usages', async () => {
    const a = await insertAsset();
    const live = await call(deleter, 'POST', `/asset/${aid(a.id)}/purge`, {});
    expect(live.status).toBe(409);
    expect(errorOf(live.body)?.code).toBe('STATE_TRANSITION');
    await call(deleter, 'DELETE', `/asset/${aid(a.id)}`, {});
    const purged = await call(deleter, 'POST', `/asset/${aid(a.id)}/purge`, {});
    expect(purged.status).toBe(200);
    expect(purged.body).toMatchObject({ purged: true });
    const gone = await inEnvironment(() =>
      db
        .select()
        .from(schema.asset)
        .where(sql`${schema.asset.id} = ${a.id}`),
    );
    expect(gone).toHaveLength(0);
  });

  it('the database refuses to hard-delete an asset that has usages', async () => {
    const a = await insertAsset({ deleted_at: new Date() });
    await inEnvironment(() =>
      db.insert(schema.assetUsage).values({
        asset_id: a.id,
        entity_type: 'product',
        entity_id: newId(),
        field: 'media',
      }),
    );
    await expect(
      inEnvironment(() => db.delete(schema.asset).where(sql`${schema.asset.id} = ${a.id}`)),
    ).rejects.toThrow();
    const purge = await call(deleter, 'POST', `/asset/${aid(a.id)}/purge`, {});
    expect(purge.status).toBe(409);
    expect(errorOf(purge.body)?.code).toBe('DEPENDENCY');
  });

  it('empties the trash of assets without usages', async () => {
    const a = await insertAsset({ deleted_at: new Date() });
    const result = await call(deleter, 'POST', '/asset/empty-trash', {});
    expect(result.status).toBe(200);
    expect(result.body['purged']).toBeGreaterThanOrEqual(1);
    const gone = await inEnvironment(() =>
      db
        .select()
        .from(schema.asset)
        .where(sql`${schema.asset.id} = ${a.id}`),
    );
    expect(gone).toHaveLength(0);
  });

  it('trashing a folder follows the delete policy', async () => {
    const folder = await makeFolder('Campaign');
    const a = await insertAsset({ folder_id: decodePublicId('fld', String(folder['id'])) ?? '' });
    registerUsageDetacher('product', async (request) => {
      await syncAssetUsages({
        entityType: 'product',
        entityId: request.entityId,
        field: request.field,
        refs: [],
      });
    });
    await useProduct(product1, [aid(a.id)]);
    const blocked = await call(deleter, 'DELETE', `/asset-folder/${String(folder['id'])}`, {
      mode: 'trash_contents',
    });
    expect(blocked.status).toBe(409);
    await inEnvironment(() => db.update(schema.mediaSettings).set({ delete_policy: 'detach' }));
    const done = await call(deleter, 'DELETE', `/asset-folder/${String(folder['id'])}`, {
      mode: 'trash_contents',
    });
    expect(done.status).toBe(200);
    expect(done.body['trashed_assets']).toBe(1);
    await inEnvironment(() => db.update(schema.mediaSettings).set({ delete_policy: 'block' }));
    clearUsageHandlers();
  });
});

describe('purge job (AC-F09-30)', () => {
  it('removes storage objects and rows of assets past retention, and skips used ones', async () => {
    const old = await insertAsset({
      deleted_at: new Date(Date.now() - 40 * 86_400_000),
      purge_after: new Date(Date.now() - 10 * 86_400_000),
    });
    await addVersion(old.id, `test/${old.id}/original`);
    const recent = await insertAsset({
      deleted_at: new Date(),
      purge_after: new Date(Date.now() + 20 * 86_400_000),
    });
    const outcome = await purgeDueAssets(
      { storage, cdn, now: () => new Date() },
      new NoopAuditWriter(),
    );
    expect(outcome.purged).toBeGreaterThanOrEqual(1);
    expect(await storage.stat(`test/${old.id}/original`)).toBeNull();
    const rows = await inEnvironment(() =>
      db
        .select({ id: schema.asset.id })
        .from(schema.asset)
        .where(sql`${schema.asset.id} in (${old.id}, ${recent.id})`),
    );
    expect(rows.map((r) => r.id)).toEqual([recent.id]);
    expect(cdn.purged.flat()).toContain(aid(old.id));
  });
});

describe('reconciliation (§8.9.2)', () => {
  it('rebuilds the rows of a registered entity type and fixes counts', async () => {
    const a = await insertAsset();
    const b = await insertAsset();
    const owner = newId();
    // Drift: a stale row, a missing row and a wrong count.
    await inEnvironment(async () => {
      await db.insert(schema.assetUsage).values({
        asset_id: a.id,
        entity_type: 'category',
        entity_id: owner,
        field: 'stale',
      });
      await db
        .update(schema.asset)
        .set({ usage_count: 7 })
        .where(sql`${schema.asset.id} = ${b.id}`);
    });
    registerUsageSource('category', () =>
      Promise.resolve([{ entityId: owner, field: 'background', assetId: aid(b.id) }]),
    );
    const outcome = await reconcileAllUsages();
    expect(outcome.drift).toBeGreaterThanOrEqual(2);
    const rows = await inEnvironment(() =>
      db
        .select()
        .from(schema.assetUsage)
        .where(sql`${schema.assetUsage.entity_id} = ${owner}`),
    );
    expect(rows.map((r) => [r.asset_id, r.field])).toEqual([[b.id, 'background']]);
    const [fixedA] = await inEnvironment(() =>
      db
        .select()
        .from(schema.asset)
        .where(sql`${schema.asset.id} = ${a.id}`),
    );
    const [fixedB] = await inEnvironment(() =>
      db
        .select()
        .from(schema.asset)
        .where(sql`${schema.asset.id} = ${b.id}`),
    );
    expect([fixedA?.usage_count, fixedB?.usage_count]).toEqual([0, 1]);
    // A second run finds nothing to fix.
    expect((await inScope(() => reconcileEnvironmentUsages())).drift).toBe(0);
    clearUsageHandlers();
    await inScope(() => removeEntityUsages('category', owner));
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- end of untyped JSON helpers */
