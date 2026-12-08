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
import {
  slugifyFilename,
  normalizeTag,
  licenseStatusOf,
  orientationOf,
} from '../src/media/rules.js';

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
let reader: string;
let deleter: string;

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

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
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
    { environments, rateLimitStore: unlimited },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey(['assets:read', 'assets:write']);
  reader = await seedKey(['assets:read']);
  deleter = await seedKey(['assets:read', 'assets:write', 'assets:delete']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('rules', () => {
  it('slugifies filenames, transliterating bs/hr/sr letters', () => {
    expect(slugifyFilename('Čokolada Šljiva 2026.jpg')).toBe('cokolada-sljiva-2026-jpg');
    expect(slugifyFilename('Ђурђевак')).toBe('djurdjevak');
    expect(slugifyFilename('***')).toBe('asset');
    expect(slugifyFilename('a'.repeat(300)).length).toBe(120);
  });
  it('normalizes tags', () => {
    expect(normalizeTag('  SS27   Suits ')).toBe('ss27 suits');
    expect(normalizeTag('bad<tag>')).toBeNull();
    expect(normalizeTag('')).toBeNull();
  });
  it('derives orientation and license status', () => {
    expect(orientationOf(1000, 990)).toBe('square');
    expect(orientationOf(2000, 1000)).toBe('landscape');
    expect(orientationOf(1000, 2000)).toBe('portrait');
    expect(licenseStatusOf(null, 30, '2026-12-05')).toBe('none');
    expect(licenseStatusOf('2026-12-15', 30, '2026-12-05')).toBe('expiring');
    expect(licenseStatusOf('2027-06-01', 30, '2026-12-05')).toBe('valid');
    expect(licenseStatusOf('2026-12-01', 30, '2026-12-05')).toBe('expired');
  });
});

describe('provisioning (§5.3, §5.10)', () => {
  it('creates the settings and the system folders once, private by default', async () => {
    const again = await inEnvironment(() => provisionMedia());
    expect(again).toEqual({ settingsCreated: false, foldersCreated: 0, presetsCreated: 0 });
    const settings = await get('/media-settings');
    expect(settings.status).toBe(200);
    expect(settings.body).toMatchObject({
      signing_mode: 'presets_unsigned',
      dedupe_mode: 'warn',
      strip_gps: true,
      default_visibility: 'public',
      trash_retention_days: 30,
    });
    expect(settings.body).not.toHaveProperty('media_path_token');
    expect(settings.body).not.toHaveProperty('signing_secret_ref');
    const folders = await get('/asset-folder?recursive=true&parent_id=root&first=100');
    const paths = (folders.body['items'] as Json[]).map((f) => f['path_names']);
    expect(paths).toEqual(
      expect.arrayContaining(['System', 'System/Imports', 'System/Exports', 'System/Reviews']),
    );
    const imports = (folders.body['items'] as Json[]).find((f) => f['system_key'] === 'imports');
    expect(imports).toMatchObject({ is_system: true, default_visibility: 'private', depth: 1 });
  });
});

describe('folders (AC-F09-31)', () => {
  it('creates a tree up to depth 7 and refuses the eighth level', async () => {
    let parent: string | undefined;
    let last: Json = {};
    for (let level = 0; level < 8; level += 1) {
      last = await makeFolder(`Level ${String(level)}`, parent);
      parent = last['id'];
    }
    expect(last['depth']).toBe(7);
    const tooDeep = await post('/asset-folder', { name: 'Level 8', parent_id: parent });
    expect(tooDeep.status).toBe(422);
    expect(errorOf(tooDeep.body)?.code).toBe('FOLDER_DEPTH_EXCEEDED');
  });

  it('keeps sibling names unique, case-insensitively', async () => {
    await makeFolder('Products');
    const duplicate = await post('/asset-folder', { name: 'products' });
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate.body)).toMatchObject({ code: 'UNIQUE', field: 'name' });
    const bad = await post('/asset-folder', { name: 'a/b' });
    expect(bad.status).toBe(422);
  });

  it('moves a subtree, rewrites paths and refuses a cycle', async () => {
    const a = await makeFolder('Move A');
    const b = await makeFolder('Move B', a['id']);
    const c = await makeFolder('Move C', b['id']);
    const target = await makeFolder('Move Target');
    const cycle = await patch(`/asset-folder/${String(a['id'])}`, { parent_id: c['id'] });
    expect(errorOf(cycle.body)?.code).toBe('FOLDER_CYCLE');

    const moved = await patch(`/asset-folder/${String(a['id'])}`, { parent_id: target['id'] });
    expect(moved.status).toBe(200);
    expect(moved.body['path_names']).toBe('Move Target/Move A');
    const deep = await get(
      `/asset-folder?recursive=true&parent_id=${String(target['id'])}&first=100`,
    );
    const byName = Object.fromEntries((deep.body['items'] as Json[]).map((f) => [f['name'], f]));
    expect(byName['Move C']).toMatchObject({
      path_names: 'Move Target/Move A/Move B/Move C',
      depth: 3,
    });
    expect(byName['Move C'].path_ids).toHaveLength(3);

    const renamed = await patch(`/asset-folder/${String(a['id'])}`, { name: 'Renamed' });
    expect(renamed.body['path_names']).toBe('Move Target/Renamed');
    const c2 = await get(
      `/asset-folder?recursive=true&parent_id=${String(target['id'])}&first=100`,
    );
    expect((c2.body['items'] as Json[]).find((f) => f['name'] === 'Move C')?.['path_names']).toBe(
      'Move Target/Renamed/Move B/Move C',
    );
  });

  it('protects system folders', async () => {
    const list = await get('/asset-folder?parent_id=root');
    const system = (list.body['items'] as Json[]).find((f) => f['system_key'] === 'system');
    const rename = await patch(`/asset-folder/${String(system?.['id'])}`, { name: 'Mine' });
    expect(errorOf(rename.body)?.code).toBe('SYSTEM_FOLDER_READONLY');
    const del = await call(deleter, 'DELETE', `/asset-folder/${String(system?.['id'])}`);
    expect(errorOf(del.body)?.code).toBe('SYSTEM_FOLDER_READONLY');
  });

  it('deletes by moving the contents up, or by trashing them', async () => {
    const outer = await makeFolder('Del Outer');
    const inner = await makeFolder('Del Inner', outer['id']);
    const leaf = await makeFolder('Del Leaf', inner['id']);
    const innerId = decodePublicId('fld', inner['id']) ?? '';
    const asset = await insertAsset({ name: 'In inner', folder_id: innerId, bytes: 1000 });

    expect((await call(writer, 'DELETE', `/asset-folder/${String(inner['id'])}`)).status).toBe(403);
    const removed = await call(deleter, 'DELETE', `/asset-folder/${String(inner['id'])}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ moved_assets: 1, trashed_assets: 0 });
    const moved = await get(`/asset/${aid(asset.id)}`);
    expect(moved.body['folder']).toMatchObject({ path: 'Del Outer' });
    const leafNow = await get(`/asset-folder?parent_id=${String(outer['id'])}`);
    expect(
      (leafNow.body['items'] as Json[]).map((f) => [f['name'], f['path_names'], f['depth']]),
    ).toEqual([['Del Leaf', 'Del Outer/Del Leaf', 1]]);
    expect(leaf['id']).toBeDefined();

    const used = await insertAsset({
      name: 'Used',
      folder_id: decodePublicId('fld', outer['id']) ?? '',
    });
    await inEnvironment(() =>
      db.insert(schema.assetUsage).values({
        asset_id: used.id,
        entity_type: 'product',
        entity_id: newId(),
        field: 'media',
      }),
    );
    const blocked = await call(deleter, 'DELETE', `/asset-folder/${String(outer['id'])}`, {
      mode: 'trash_contents',
    });
    expect(errorOf(blocked.body)?.code).toBe('DEPENDENCY');
    await inEnvironment(() =>
      db.delete(schema.assetUsage).where(sql`${schema.assetUsage.asset_id} = ${used.id}`),
    );
    const trashed = await call(deleter, 'DELETE', `/asset-folder/${String(outer['id'])}`, {
      mode: 'trash_contents',
    });
    expect(trashed.status).toBe(200);
    expect(trashed.body['trashed_assets']).toBe(2);
    expect((await get(`/asset/${aid(asset.id)}`)).status).toBe(404);
  });

  it('keeps asset counts and byte totals of folders and their ancestors', async () => {
    const parent = await makeFolder('Stats Parent');
    const child = await makeFolder('Stats Child', parent['id']);
    const a = await insertAsset({ name: 'a', bytes: 100 });
    const moveResult = await post('/asset/move', { ids: [aid(a.id)], folder_id: child['id'] });
    expect(moveResult.body['items'][0]).toMatchObject({ ok: true });
    const folders = await get(`/asset-folder?recursive=true&parent_id=${String(parent['id'])}`);
    const stats = await get(`/asset-folder?parent_id=root&search=Stats`);
    const parentRow = (stats.body['items'] as Json[]).find((f) => f['id'] === parent['id']);
    expect(parentRow).toMatchObject({ asset_count: 0, total_bytes: 100 });
    expect((folders.body['items'] as Json[])[0]).toMatchObject({
      asset_count: 1,
      total_bytes: 100,
    });
  });
});

describe('asset.get / asset.update', () => {
  it('reads by id and by external reference', async () => {
    const row = await insertAsset({
      name: 'Navy suit',
      external_reference: 'PIM-1',
      width: 4000,
      height: 3000,
      orientation: 'landscape',
    });
    const byId = await get(`/asset/${aid(row.id)}`);
    expect(byId.status).toBe(200);
    expect(byId.body).toMatchObject({
      id: aid(row.id),
      name: 'Navy suit',
      kind: 'image',
      orientation: 'landscape',
      tags: [],
      folder: null,
      license: { type: 'unknown', status: 'none' },
    });
    const byRef = await get('/asset/ext:PIM-1');
    expect(byRef.body['id']).toBe(aid(row.id));
    expect((await get('/asset/ext:missing')).status).toBe(404);
    expect((await get('/asset/ast_nope')).status).toBe(404);
  });

  it('updates fields, bumps the version, audits and emits asset.updated', async () => {
    const row = await insertAsset({ name: 'To edit' });
    const updated = await patch(`/asset/${aid(row.id)}`, {
      alt: 'A navy suit',
      title: 'Suit',
      tags: ['SS27', ' suits ', 'ss27'],
      metadata: { shoot: 'day1' },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      alt: 'A navy suit',
      alt_source: 'human',
      tags: ['ss27', 'suits'],
      version: 2,
      delivery_rev: 1,
      metadata: { shoot: 'day1' },
    });
    const events = await inEnvironment(() =>
      db.execute<{ type: string; changes: Json }>(
        sql`select type, changes from domain_event where subject_id = ${row.id} order by recorded_at`,
      ),
    );
    expect(events.rows.map((e) => e.type)).toContain('asset.updated');
    expect(events.rows.at(-1)?.changes).toMatchObject({ alt: [null, 'A navy suit'] });
    const audit = await inEnvironment(() =>
      db.execute<{ operation: string; resource_id: string }>(
        sql`select operation, resource_id from audit_log_entry where resource_id = ${row.id}`,
      ),
    );
    expect(audit.rows.map((r) => r.operation)).toEqual(['asset.update']);

    const noop = await patch(`/asset/${aid(row.id)}`, { alt: 'A navy suit' });
    expect(noop.body['version']).toBe(2);
  });

  it('refuses a stale version, a duplicate reference and bad values', async () => {
    const row = await insertAsset({ name: 'Locked', external_reference: 'REF-A' });
    const other = await insertAsset({ name: 'Other' });
    const stale = await patch(`/asset/${aid(row.id)}`, { name: 'x', expected_version: 9 });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body)).toMatchObject({
      code: 'CONFLICT',
      details: { current_version: 1 },
    });
    const taken = await patch(`/asset/${aid(other.id)}`, { external_reference: 'REF-A' });
    expect(errorOf(taken.body)).toMatchObject({ code: 'UNIQUE', field: 'external_reference' });
    expect((await patch(`/asset/${aid(row.id)}`, { seo_filename: 'Not Valid' })).status).toBe(422);
    expect((await patch(`/asset/${aid(row.id)}`, { tags: ['bad<tag>'] })).status).toBe(422);
    expect(
      (await patch(`/asset/${aid(row.id)}`, { folder_id: encodePublicId('fld', newId()) })).status,
    ).toBe(422);
    expect((await patch(`/asset/${aid(row.id)}`, { media_details: { poster: {} } })).status).toBe(
      422,
    );
  });

  it('bumps delivery_rev for focal point, rotation and visibility', async () => {
    const row = await insertAsset({ name: 'Rev' });
    const focal = await patch(`/asset/${aid(row.id)}`, { focal_point: { x: 0.25, y: 0.75 } });
    expect(focal.body).toMatchObject({ focal_point: { x: 0.25, y: 0.75 }, delivery_rev: 2 });
    const rotated = await patch(`/asset/${aid(row.id)}`, { rotation: 90 });
    expect(rotated.body['delivery_rev']).toBe(3);
    const hidden = await patch(`/asset/${aid(row.id)}`, { visibility: 'private' });
    expect(hidden.body).toMatchObject({ visibility: 'private', delivery_rev: 4 });
    const cleared = await patch(`/asset/${aid(row.id)}`, { focal_point: null });
    expect(cleared.body).toMatchObject({ focal_point: null, delivery_rev: 5 });
    const named = await patch(`/asset/${aid(row.id)}`, { name: 'Renamed' });
    expect(named.body['delivery_rev']).toBe(5);
  });

  it('computes the license status when the expiry date changes (BR-F09-72)', async () => {
    const row = await insertAsset({ name: 'Licensed' });
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const expiring = await patch(`/asset/${aid(row.id)}`, {
      license: { type: 'rights_managed', expires_on: soon, credit: 'Photo: J. Nowak' },
    });
    expect(expiring.body['license']).toMatchObject({
      status: 'expiring',
      type: 'rights_managed',
      credit: 'Photo: J. Nowak',
    });
    const past = await patch(`/asset/${aid(row.id)}`, { license: { expires_on: '2020-01-01' } });
    expect(past.body['license']['status']).toBe('expired');
    const cleared = await patch(`/asset/${aid(row.id)}`, { license: { expires_on: null } });
    expect(cleared.body['license']['status']).toBe('none');
  });

  it('keeps imports, exports, invoices and labels private (BR-F09-13)', async () => {
    const list = await get('/asset-folder?parent_id=root&recursive=true&first=100');
    const exportsFolder = (list.body['items'] as Json[]).find((f) => f['system_key'] === 'exports');
    const row = await insertAsset({ name: 'Export file', visibility: 'private' });
    const into = await patch(`/asset/${aid(row.id)}`, { folder_id: exportsFolder?.['id'] });
    expect(into.status).toBe(200);
    const publish = await patch(`/asset/${aid(row.id)}`, { visibility: 'public' });
    expect(publish.status).toBe(409);
    expect(errorOf(publish.body)?.code).toBe('ASSET_IN_PRIVATE_CONTEXT');
  });

  it('needs assets:write to change anything', async () => {
    const row = await insertAsset({ name: 'Guarded' });
    expect((await call(undefined, 'GET', `/asset/${aid(row.id)}`)).status).toBe(401);
    expect((await call(reader, 'GET', `/asset/${aid(row.id)}`)).status).toBe(200);
    expect((await call(reader, 'PATCH', `/asset/${aid(row.id)}`, { name: 'x' })).status).toBe(403);
  });
});

describe('bulk update and move', () => {
  it('applies one change set per asset and reports each result', async () => {
    const a = await insertAsset({ name: 'Bulk A', alt: null });
    const b = await insertAsset({ name: 'Bulk B', alt: 'existing' });
    const result = await post('/asset/bulk-update', {
      ids: [aid(a.id), aid(b.id), encodePublicId('ast', newId())],
      set: { add_tags: ['Bulk Tag'], alt: 'filled', title: 'T' },
    });
    expect(result.status).toBe(200);
    const [ra, rb, rc] = result.body['items'] as Json[];
    expect(ra).toMatchObject({
      ok: true,
      asset: { alt: 'filled', title: 'T', tags: ['bulk tag'] },
    });
    // BR-F09-81: alt only fills an empty alt.
    expect(rb).toMatchObject({ ok: true, asset: { alt: 'existing', tags: ['bulk tag'] } });
    expect(rc).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const removed = await post('/asset/bulk-update', {
      ids: [aid(a.id)],
      set: { remove_tags: ['bulk tag'] },
    });
    expect(removed.body['items'][0].asset.tags).toEqual([]);
  });
});

describe('asset.list / asset.facets', () => {
  it('narrows to the given ids (F09.14 picker Recent tab)', async () => {
    const one = await insertAsset({ name: 'Recent one' });
    const two = await insertAsset({ name: 'Recent two' });
    await insertAsset({ name: 'Not recent' });
    const listed = await get(`/asset?ids=${aid(one.id)},${aid(two.id)}&first=10`);
    expect(listed.status).toBe(200);
    const names = (listed.body['items'] as { name: string }[]).map((item) => item.name).sort();
    expect(names).toEqual(['Recent one', 'Recent two']);
    const empty = await get('/asset?ids=&first=10');
    expect(empty.body['items']).toEqual([]);
    const bad = await get('/asset?ids=fld_0000000000000000000000');
    expect(bad.status).toBe(422);
  });

  it('filters, searches, sorts and pages', async () => {
    const folder = await makeFolder('List Folder');
    const folderUuid = decodePublicId('fld', folder['id']) ?? '';
    const base = { folder_id: folderUuid } as const;
    const wide = await insertAsset({
      ...base,
      name: 'Red dress',
      width: 3000,
      height: 1000,
      bytes: 500,
      orientation: 'landscape',
      search_tags: 'summer',
    });
    await inEnvironment(() =>
      db.insert(schema.assetTag).values({ asset_id: wide.id, tag: 'summer' }),
    );
    const tall = await insertAsset({
      ...base,
      name: 'Blue shirt',
      width: 1000,
      height: 3000,
      bytes: 900,
      orientation: 'portrait',
    });
    const video = await insertAsset({
      ...base,
      kind: 'video',
      name: 'Runway clip',
      bytes: 5000,
      status: 'processing',
    });
    const trashed = await insertAsset({ ...base, name: 'Old photo', deleted_at: new Date() });

    const all = await get(
      `/asset?folder_id=${String(folder['id'])}&sort=${encodeURIComponent('[{"field":"bytes","direction":"asc"}]')}&include_total=true`,
    );
    expect(all.status).toBe(200);
    expect((all.body['items'] as Json[]).map((i) => i['name'])).toEqual([
      'Red dress',
      'Blue shirt',
      'Runway clip',
    ]);
    expect(all.body['total_count']).toBe(3);

    const portrait = await get(
      `/asset?folder_id=${String(folder['id'])}&filter=${encodeURIComponent('{"orientation":{"eq":"portrait"}}')}`,
    );
    expect((portrait.body['items'] as Json[]).map((i) => i['id'])).toEqual([aid(tall.id)]);
    const kinds = await get(
      `/asset?folder_id=${String(folder['id'])}&filter=${encodeURIComponent('{"and":[{"kind":{"in":["video"]}},{"bytes":{"gte":1000}}]}')}`,
    );
    expect((kinds.body['items'] as Json[]).map((i) => i['id'])).toEqual([aid(video.id)]);

    const tagged = await get(`/asset?folder_id=${String(folder['id'])}&tags_all=summer`);
    expect((tagged.body['items'] as Json[]).map((i) => i['name'])).toEqual(['Red dress']);
    const untagged = await get(`/asset?folder_id=${String(folder['id'])}&tags_none=summer`);
    expect((untagged.body['items'] as Json[]).map((i) => i['name']).sort()).toEqual([
      'Blue shirt',
      'Runway clip',
    ]);

    const search = await get(
      `/asset?folder_id=${String(folder['id'])}&search=dress&sort=${encodeURIComponent('[{"field":"relevance","direction":"desc"}]')}`,
    );
    expect((search.body['items'] as Json[]).map((i) => i['name'])).toEqual(['Red dress']);
    const byTag = await get(`/asset?folder_id=${String(folder['id'])}&search=summer`);
    expect((byTag.body['items'] as Json[]).map((i) => i['name'])).toEqual(['Red dress']);
    expect((await get(`/asset?sort=${encodeURIComponent('[{"field":"relevance"}]')}`)).status).toBe(
      422,
    );

    const missing = await get(`/asset?folder_id=${String(folder['id'])}&missing_alt=true`);
    expect((missing.body['items'] as Json[]).map((i) => i['name']).sort()).toEqual([
      'Blue shirt',
      'Red dress',
    ]);

    const withTrash = await get(
      `/asset?folder_id=${String(folder['id'])}&include_trashed=true&first=10`,
    );
    expect(withTrash.body['items']).toHaveLength(4);
    expect(trashed.id).toBeDefined();

    const page1 = await get(
      `/asset?folder_id=${String(folder['id'])}&first=2&sort=${encodeURIComponent('[{"field":"name"}]')}`,
    );
    expect((page1.body['items'] as Json[]).map((i) => i['name'])).toEqual([
      'Blue shirt',
      'Red dress',
    ]);
    expect(page1.body['page_info'].has_next_page).toBe(true);
    const page2 = await get(
      `/asset?folder_id=${String(folder['id'])}&first=2&after=${String(page1.body['page_info'].end_cursor)}&sort=${encodeURIComponent('[{"field":"name"}]')}`,
    );
    expect((page2.body['items'] as Json[]).map((i) => i['name'])).toEqual(['Runway clip']);
    expect(page2.body['page_info'].has_next_page).toBe(false);

    const bad = await get(`/asset?filter=${encodeURIComponent('{"password":"x"}')}`);
    expect(bad.status).toBe(422);
  });

  it('counts facets', async () => {
    const folder = await makeFolder('Facet Folder');
    const folderUuid = decodePublicId('fld', folder['id']) ?? '';
    await insertAsset({
      folder_id: folderUuid,
      name: 'f1',
      orientation: 'landscape',
      usage_count: 2,
    });
    await insertAsset({ folder_id: folderUuid, name: 'f2', kind: 'document', alt: '' });
    const facets = await post('/asset/facets', { folder_id: folder['id'] });
    expect(facets.status).toBe(200);
    expect(facets.body).toMatchObject({
      total: 2,
      kind: { image: 1, document: 1 },
      visibility: { public: 2 },
      missing_alt: 1,
      unused: 1,
    });
  });
});

describe('tags', () => {
  it('lists, renames (merging) and deletes tags environment-wide', async () => {
    const x = await insertAsset({ name: 'tag x' });
    const y = await insertAsset({ name: 'tag y' });
    await patch(`/asset/${aid(x.id)}`, { tags: ['alpha', 'beta'] });
    await patch(`/asset/${aid(y.id)}`, { tags: ['alpha'] });
    const list = await get('/asset-tag?search=alp');
    expect(list.body['items']).toEqual([{ id: 'alpha', tag: 'alpha', count: 2 }]);
    const renamed = await post('/asset-tag/rename', { from: 'Alpha', to: 'beta' });
    expect(renamed.body).toEqual({ affected: 2 });
    expect((await get(`/asset/${aid(x.id)}`)).body['tags']).toEqual(['beta']);
    expect((await get(`/asset/${aid(y.id)}`)).body['tags']).toEqual(['beta']);
    const found = await get('/asset?search=beta&first=10');
    expect((found.body['items'] as Json[]).map((i) => i['name']).sort()).toEqual([
      'tag x',
      'tag y',
    ]);
    const removed = await post('/asset-tag/delete', { tag: 'beta' });
    expect(removed.body).toEqual({ affected: 2 });
    expect((await get(`/asset/${aid(x.id)}`)).body['tags']).toEqual([]);
    expect((await post('/asset-tag/rename', { from: 'a', to: '<' })).status).toBe(422);
  });
});

describe('translations (AC-F09-32)', () => {
  it('marks a translation outdated when the default alt changes', async () => {
    const row = await insertAsset({ name: 'Translated', alt: 'Navy suit' });
    const saved = await post(`/asset/${aid(row.id)}/translate`, {
      locale: 'pl',
      alt: 'Granatowy garnitur',
      title: 'Garnitur',
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      locale: 'pl',
      alt: 'Granatowy garnitur',
      outdated: false,
      status: 'published',
    });
    expect(
      ((await get(`/asset/${aid(row.id)}/translations`)).body['items'] as Json[])[0]?.['outdated'],
    ).toBe(false);

    await patch(`/asset/${aid(row.id)}`, { alt: 'Navy wool suit' });
    const after = await get(`/asset/${aid(row.id)}/translations`);
    expect((after.body['items'] as Json[])[0]).toMatchObject({ locale: 'pl', outdated: true });

    // BR-F09-80: the requested locale wins field by field, the source fills the gaps.
    const localized = await get(`/asset/${aid(row.id)}?locale=pl`);
    expect(localized.body).toMatchObject({ alt: 'Granatowy garnitur', title: 'Garnitur' });
    const fallback = await get(`/asset/${aid(row.id)}?locale=de`);
    expect(fallback.body['alt']).toBe('Navy wool suit');

    const resaved = await post(`/asset/${aid(row.id)}/translate`, {
      locale: 'pl',
      alt: 'Garnitur z wełny',
    });
    expect(resaved.body).toMatchObject({ outdated: false, title: 'Garnitur' });
    const draft = await post(`/asset/${aid(row.id)}/translate`, { locale: 'pl', status: 'draft' });
    expect(draft.body['status']).toBe('draft');
    expect((await get(`/asset/${aid(row.id)}?locale=pl`)).body['alt']).toBe('Navy wool suit');

    const events = await inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from domain_event where type = 'asset.translation.updated' and subject_id = ${row.id}`,
      ),
    );
    expect(events.rows[0]?.n).toBe(3);
  });

  it('refuses the default locale and unknown locales', async () => {
    const row = await insertAsset({ name: 'Locales' });
    const base = await post(`/asset/${aid(row.id)}/translate`, { locale: 'en', alt: 'x' });
    expect(errorOf(base.body)).toMatchObject({ code: 'INVALID', field: 'locale' });
    const unknown = await post(`/asset/${aid(row.id)}/translate`, { locale: 'zz-!!', alt: 'x' });
    expect(unknown.status).toBe(422);
  });
});

describe('tenant isolation', () => {
  it('shows nothing of another environment', async () => {
    const other = newId();
    await runInScope({ kind: 'organization', organizationId: orgId }, () =>
      db.insert(schema.environment).values({
        id: other,
        organization_id: orgId,
        store_id: storeId,
        name: 'Staging',
        slug: 'staging',
        type: 'staging',
        region_code: 'eu-central',
        platform_version: '1.0.0',
      }),
    );
    await runInScope(
      { kind: 'environment', organizationId: orgId, environmentId: other },
      async () => {
        await db
          .insert(schema.asset)
          .values({ kind: 'image', source: 'upload', name: 'Foreign', seo_filename: 'foreign' });
      },
    );
    const list = await get('/asset?search=Foreign');
    expect(list.body['items']).toEqual([]);
  });
});

/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- end of the untyped JSON helpers */
