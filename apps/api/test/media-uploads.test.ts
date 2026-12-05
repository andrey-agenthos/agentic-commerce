import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { decodePublicId } from '@commerce/contracts';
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
import { expireUploadSessions } from '../src/media/expiry.js';
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { kindOfMime, missingParts, multipartPlan, storageFilename } from '../src/media/rules.js';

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

const storage = new InMemoryMediaStorage();
const limits: { cap: number | null; headroom: number | null } = { cap: null, headroom: null };
const entitlements = {
  maxFileBytes: () => Promise.resolve(limits.cap),
  storageHeadroomBytes: () => Promise.resolve(limits.headroom),
};
const enqueued: { assetId: string; versionId: string; reason: string }[] = [];

let database: TestDatabase;
let app: NestFastifyApplication;
let writer: string;
let reader: string;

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

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-non-null-assertion -- response bodies are untyped JSON */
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
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0];

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'upload-org',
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
    {
      environments,
      rateLimitStore: unlimited,
      media: {
        storage,
        entitlements,
        pipeline: { enqueue: (job) => (enqueued.push(job), Promise.resolve()) },
      },
    },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey(['assets:read', 'assets:write']);
  reader = await seedKey(['assets:read']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const bytesOf = (size: number, fill = 7) => new Uint8Array(size).fill(fill);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const uuidOf = (prefix: 'ast' | 'upl', id: string) => decodePublicId(prefix, id) ?? '';
const events = async (subject: string) =>
  (
    await inEnvironment(() =>
      db.execute<{ type: string }>(
        sql`select type from domain_event where subject_id = ${subject} order by recorded_at`,
      ),
    )
  ).rows.map((row) => row.type);
const sessionRow = async (id: string) =>
  (
    await inEnvironment(() =>
      db
        .select()
        .from(schema.uploadSession)
        .where(sql`${schema.uploadSession.id} = ${uuidOf('upl', id)}`),
    )
  )[0];
const setDedupe = (mode: 'off' | 'warn' | 'reuse') =>
  inEnvironment(() => db.update(schema.mediaSettings).set({ dedupe_mode: mode }));

async function direct(body: Json = {}) {
  const bytes = (body['_bytes'] as Uint8Array | undefined) ?? bytesOf(1024);
  const payload: Json = {
    flow: 'direct',
    filename: 'Red dress.jpg',
    declared_bytes: bytes.byteLength,
    declared_mime_type: 'image/jpeg',
    ...body,
  };
  delete payload['_bytes'];
  const created = await post('/upload-session', payload);
  return { created, bytes };
}

describe('rules', () => {
  it('plans multipart uploads like §8.1.5', () => {
    expect(multipartPlan(4.5 * 1024 ** 3, 100 * 1024 ** 2)).toEqual({
      partSize: 104_857_600,
      partCount: 47,
    });
    expect(multipartPlan(200 * 1024 ** 2)).toEqual({ partSize: 8 * 1024 ** 2, partCount: 25 });
    expect(multipartPlan(5 * 1024 ** 3)?.partCount).toBeLessThanOrEqual(10_000);
    expect(multipartPlan(10 * 1024 ** 2, 1024)).toBeNull();
    expect(multipartPlan(5 * 1024 ** 4, 5 * 1024 ** 2)).toBeNull();
    expect(missingParts(4, [{ n: 1 }, { n: 3 }])).toEqual([2, 4]);
  });
  it('keeps object keys safe and resolves kinds from the allow-list', () => {
    expect(storageFilename('../../etc/Pass wd.JPG')).toBe('Pass_wd.jpg');
    expect(storageFilename('...')).toBe('file');
    expect(kindOfMime(schema.DEFAULT_ALLOWED_MIME_TYPES, 'image/jpeg')).toBe('image');
    expect(kindOfMime(schema.DEFAULT_ALLOWED_MIME_TYPES, 'video/mp4; codecs=avc1')).toBe('video');
    expect(kindOfMime(schema.DEFAULT_ALLOWED_MIME_TYPES, 'application/x-msdownload')).toBeNull();
    expect(kindOfMime(schema.DEFAULT_ALLOWED_MIME_TYPES, 'font/woff2')).toBe('other');
  });
});

describe('direct upload (§8.1.3)', () => {
  it('creates a pending asset, accepts the PUT and completes into a version', async () => {
    const { created, bytes } = await direct({
      _bytes: bytesOf(3000, 1),
      asset_defaults: { tags: ['Summer'], alt: 'A red dress' },
    });
    expect(created.status).toBe(201);
    expect(created.body['upload']).toMatchObject({ mode: 'direct', method: 'PUT' });
    expect(String(created.body['upload'].url)).toContain('/staging/');
    const session = created.body['session'] as Json;
    expect(session).toMatchObject({ flow: 'direct', status: 'created', declared_bytes: 3000 });
    const asset = await get(`/asset/${String(created.body['asset_id'])}`);
    expect(asset.body).toMatchObject({
      status: 'pending_upload',
      kind: 'image',
      name: 'Red dress',
      alt: 'A red dress',
      tags: ['summer'],
    });

    const key = (await sessionRow(session['id']))!.staging_key!;
    storage.putObject(key, bytes, 'image/jpeg');
    enqueued.length = 0;
    const done = await post(`/upload-session/${String(session['id'])}/complete`);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      status: 'completed',
      received_bytes: 3000,
      progress_percent: 100,
    });

    const after = await get(`/asset/${String(created.body['asset_id'])}`);
    expect(after.body).toMatchObject({
      status: 'processing',
      bytes: 3000,
      mime_type: 'image/jpeg',
      extension: 'jpg',
      checksum_sha256: sha(bytes),
      version_number: 1,
    });
    const versions = await inEnvironment(() =>
      db
        .select()
        .from(schema.assetVersion)
        .where(sql`${schema.assetVersion.asset_id} = ${uuidOf('ast', created.body['asset_id'])}`),
    );
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      is_current: true,
      scan_status: 'pending',
      bytes: 3000,
      version_number: 1,
    });
    expect(versions[0]!.storage_key).toContain('/originals/');
    expect(storage.objects.has(versions[0]!.storage_key)).toBe(true);
    expect(storage.objects.has(key)).toBe(false);
    expect(enqueued).toEqual([
      {
        assetId: uuidOf('ast', created.body['asset_id']),
        versionId: versions[0]!.id,
        reason: 'upload',
      },
    ]);
    expect(await events(uuidOf('ast', created.body['asset_id']))).toEqual(['asset.created']);
    expect(await events(uuidOf('upl', session['id']))).toEqual(['upload_session.completed']);
    const again = await post(`/upload-session/${String(session['id'])}/complete`);
    expect(again.status).toBe(409);
    expect(errorOf(again.body)?.code).toBe('STATE_TRANSITION');
  });

  it('refuses a missing object, a wrong size and a wrong checksum, leaving the session open', async () => {
    const { created } = await direct({
      _bytes: bytesOf(500),
      declared_checksum_sha256: sha(bytesOf(500, 9)),
    });
    const id = String(created.body['session'].id);
    const key = (await sessionRow(id))!.staging_key!;
    const none = await post(`/upload-session/${id}/complete`);
    expect(none.status).toBe(422);
    expect(errorOf(none.body)?.code).toBe('UPLOAD_INCOMPLETE');

    storage.putObject(key, bytesOf(600));
    const size = await post(`/upload-session/${id}/complete`);
    expect(errorOf(size.body)).toMatchObject({
      code: 'UPLOAD_SIZE_MISMATCH',
      details: { declared_bytes: 500, received_bytes: 600 },
    });
    expect(storage.objects.has(key)).toBe(false);

    storage.putObject(key, bytesOf(500, 1));
    const sum = await post(`/upload-session/${id}/complete`);
    expect(errorOf(sum.body)?.code).toBe('CHECKSUM_MISMATCH');
    expect((await sessionRow(id))!.status).toBe('created');
  });

  it('rejects types, kinds and sizes before anything is stored (AC-F09-04)', async () => {
    const exe = await post('/upload-session', {
      flow: 'direct',
      filename: 'a.exe',
      declared_bytes: 10,
      declared_mime_type: 'application/x-msdownload',
    });
    expect(exe.status).toBe(415);
    expect(errorOf(exe.body)?.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    const hint = await post('/upload-session', {
      flow: 'direct',
      filename: 'a.jpg',
      declared_bytes: 10,
      declared_mime_type: 'image/jpeg',
      intended_kind: 'video',
    });
    expect(errorOf(hint.body)).toMatchObject({
      code: 'UNSUPPORTED_MEDIA_TYPE',
      field: 'intended_kind',
    });
    const asOther = await post('/upload-session', {
      flow: 'direct',
      filename: 'a.jpg',
      declared_bytes: 10,
      declared_mime_type: 'image/jpeg',
      intended_kind: 'other',
    });
    expect(asOther.status).toBe(201);

    const huge = await post('/upload-session', {
      flow: 'multipart',
      filename: 'film.mov',
      declared_bytes: 6 * 1024 ** 3,
      declared_mime_type: 'video/quicktime',
    });
    expect(huge.status).toBe(413);
    expect(errorOf(huge.body)).toMatchObject({
      code: 'FILE_TOO_LARGE',
      details: { max_bytes: 5_368_709_120 },
    });
    const bigImage = await post('/upload-session', {
      flow: 'direct',
      filename: 'a.jpg',
      declared_bytes: 60 * 1024 ** 2,
      declared_mime_type: 'image/jpeg',
    });
    expect(errorOf(bigImage.body)).toMatchObject({
      code: 'FILE_TOO_LARGE',
      details: { max_bytes: 52_428_800 },
    });
    const tooBigForDirect = await post('/upload-session', {
      flow: 'direct',
      filename: 'a.mp4',
      declared_bytes: 200 * 1024 ** 2,
      declared_mime_type: 'video/mp4',
    });
    expect(errorOf(tooBigForDirect.body)).toMatchObject({ code: 'INVALID', field: 'flow' });
  });

  it('applies the plan cap and the storage quota (F03 stub)', async () => {
    limits.cap = 1000;
    const plan = await post('/upload-session', {
      flow: 'direct',
      filename: 'a.jpg',
      declared_bytes: 2000,
      declared_mime_type: 'image/jpeg',
    });
    expect(plan.status).toBe(402);
    expect(errorOf(plan.body)).toMatchObject({
      code: 'PLAN_LIMIT_EXCEEDED',
      details: { max_bytes: 1000 },
    });
    limits.cap = null;
    limits.headroom = 100;
    const quota = await post('/upload-session', {
      flow: 'direct',
      filename: 'a.jpg',
      declared_bytes: 2000,
      declared_mime_type: 'image/jpeg',
    });
    expect(quota.status).toBe(429);
    expect(errorOf(quota.body)).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      details: { headroom_bytes: 100 },
    });
    limits.headroom = null;
  });

  it('needs assets:write to start and assets:read to look', async () => {
    const denied = await call(reader, 'POST', '/upload-session', {
      flow: 'direct',
      filename: 'a.jpg',
      declared_bytes: 10,
      declared_mime_type: 'image/jpeg',
    });
    expect(denied.status).toBe(403);
    const { created } = await direct();
    const seen = await call(reader, 'GET', `/upload-session/${String(created.body['session'].id)}`);
    expect(seen.status).toBe(200);
    const unknown = await get('/upload-session/upl_0000000000000000000000');
    expect(unknown.status).toBe(404);
  });
});

describe('multipart upload (§8.1.5, AC-F09-03)', () => {
  it('plans a 4.5 GB upload in 100 MiB parts and resumes from the reported parts', async () => {
    const created = await post('/upload-session', {
      flow: 'multipart',
      filename: 'film.mov',
      declared_bytes: 4.5 * 1024 ** 3,
      declared_mime_type: 'video/quicktime',
      part_size_bytes: 100 * 1024 ** 2,
    });
    expect(created.status).toBe(201);
    expect(created.body['upload']).toEqual({
      mode: 'multipart',
      part_size: 104_857_600,
      part_count: 47,
    });
    const id = String(created.body['session'].id);
    expect(created.body['session']).toMatchObject({ part_size_bytes: 104_857_600, part_count: 47 });
    const expiresInDays =
      (Date.parse(created.body['session'].expires_at) - Date.now()) / 86_400_000;
    expect(expiresInDays).toBeGreaterThan(6.9);

    const urls = await post(`/upload-session/${id}/get-part-urls`, { part_numbers: [1, 2, 3] });
    expect(urls.status).toBe(200);
    expect((urls.body['items'] as Json[]).map((i) => i['n'])).toEqual([1, 2, 3]);
    expect((await sessionRow(id))!.status).toBe('uploading');
    const parts = Array.from({ length: 28 }, (_, i) => ({
      n: i + 1,
      etag: `"e${String(i + 1)}"`,
      bytes: 104_857_600,
    }));
    const reported = await post(`/upload-session/${id}/report-parts`, { parts });
    expect(reported.status).toBe(200);
    expect(reported.body['progress_percent']).toBe(60);

    // The browser reloads: the session lists what the store already has.
    const resumed = await get(`/upload-session/${id}`);
    expect((resumed.body['parts'] as Json[]).length).toBe(28);
    expect((resumed.body['parts'] as Json[])[27]).toMatchObject({ n: 28 });
    const out = await post(`/upload-session/${id}/get-part-urls`, { part_numbers: [48] });
    expect(errorOf(out.body)).toMatchObject({ code: 'INVALID', field: 'part_numbers' });
    const incomplete = await post(`/upload-session/${id}/complete`);
    expect(incomplete.status).toBe(422);
    const missing = errorOf(incomplete.body)?.details?.['missing_parts'] as number[];
    expect(missing).toHaveLength(19);
    expect(missing[0]).toBe(29);
    const outOfRange = await post(`/upload-session/${id}/report-parts`, {
      parts: [{ n: 99, etag: 'x', bytes: 1 }],
    });
    expect(errorOf(outOfRange.body)?.code).toBe('INVALID');
    await post(`/upload-session/${id}/cancel`);
  });

  it('assembles the parts and completes like a direct upload', async () => {
    const five = 5 * 1024 ** 2;
    const partA = bytesOf(five, 1);
    const partB = bytesOf(five, 2);
    const partC = bytesOf(1024, 3);
    const whole = Buffer.concat([partA, partB, partC]);
    const created = await post('/upload-session', {
      flow: 'multipart',
      filename: 'clip.mp4',
      declared_bytes: whole.byteLength,
      declared_mime_type: 'video/mp4',
      part_size_bytes: five,
      declared_checksum_sha256: sha(whole),
    });
    expect(created.body['upload']).toMatchObject({ part_count: 3 });
    const id = String(created.body['session'].id);
    const uploadId = (await sessionRow(id))!.storage_upload_id!;
    const etagA = storage.putPart(uploadId, 1, partA);
    const etagB = storage.putPart(uploadId, 2, partB);
    await post(`/upload-session/${id}/report-parts`, {
      parts: [
        { n: 1, etag: etagA, bytes: five },
        { n: 2, etag: etagB, bytes: five },
      ],
    });
    const etagC = storage.putPart(uploadId, 3, partC);
    const done = await post(`/upload-session/${id}/complete`, { parts: [{ n: 3, etag: etagC }] });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'completed', received_bytes: whole.byteLength });
    const asset = await get(`/asset/${String(created.body['asset_id'])}`);
    expect(asset.body).toMatchObject({
      status: 'processing',
      kind: 'video',
      checksum_sha256: sha(whole),
    });
    expect(storage.hasMultipart(uploadId)).toBe(false);
  });

  it('refuses reported sizes that do not add up, and a part the store does not know', async () => {
    const five = 5 * 1024 ** 2;
    const created = await post('/upload-session', {
      flow: 'multipart',
      filename: 'clip.mp4',
      declared_bytes: five + 10,
      declared_mime_type: 'video/mp4',
      part_size_bytes: five,
    });
    const id = String(created.body['session'].id);
    const wrong = await post(`/upload-session/${id}/complete`, {
      parts: [
        { n: 1, etag: 'a' },
        { n: 2, etag: 'b' },
      ],
    });
    expect(errorOf(wrong.body)?.code).toBe('UPLOAD_INCOMPLETE');
    await post(`/upload-session/${id}/report-parts`, {
      parts: [
        { n: 1, etag: 'a', bytes: five },
        { n: 2, etag: 'b', bytes: 99 },
      ],
    });
    const sizes = await post(`/upload-session/${id}/complete`);
    expect(errorOf(sizes.body)?.code).toBe('UPLOAD_SIZE_MISMATCH');
    const notMultipart = await post(
      `/upload-session/${String((await direct()).created.body['session'].id)}/get-part-urls`,
      { part_numbers: [1] },
    );
    expect(errorOf(notMultipart.body)?.code).toBe('INVALID');
  });
});

describe('dedupe (§8.1.4)', () => {
  const existing = bytesOf(777, 42);
  let existingAsset = '';
  it('reuses an asset with a known checksum before any upload', async () => {
    await setDedupe('off');
    const first = await direct({ _bytes: existing, filename: 'original.jpg' });
    storage.putObject((await sessionRow(first.created.body['session'].id))!.staging_key!, existing);
    await post(`/upload-session/${String(first.created.body['session'].id)}/complete`);
    existingAsset = String(first.created.body['asset_id']);

    await setDedupe('reuse');
    const before = (await get('/asset?first=100')).body['items'].length as number;
    const second = await direct({
      _bytes: existing,
      declared_checksum_sha256: sha(existing),
      filename: 'copy.jpg',
      asset_defaults: { tags: ['Reused'] },
    });
    expect(second.created.status).toBe(201);
    expect(second.created.body['upload']).toEqual({ mode: 'none' });
    expect(second.created.body['asset_id']).toBe(existingAsset);
    expect(second.created.body['session']).toMatchObject({
      status: 'completed',
      dedupe_result: { duplicate_of: existingAsset, action: 'reused' },
    });
    expect((await get('/asset?first=100')).body['items'].length).toBe(before);
    expect((await get(`/asset/${existingAsset}`)).body['tags']).toContain('reused');
  });

  it('reuses on completion when only the upload revealed the checksum', async () => {
    const before = (await get('/asset?first=100')).body['items'].length as number;
    const third = await direct({ _bytes: existing, filename: 'again.jpg' });
    const provisional = String(third.created.body['asset_id']);
    storage.putObject((await sessionRow(third.created.body['session'].id))!.staging_key!, existing);
    const done = await post(`/upload-session/${String(third.created.body['session'].id)}/complete`);
    expect(done.body).toMatchObject({
      status: 'completed',
      asset_id: existingAsset,
      dedupe_result: { duplicate_of: existingAsset, action: 'reused' },
    });
    expect((await get(`/asset/${provisional}`)).status).toBe(404);
    expect((await get('/asset?first=100')).body['items'].length).toBe(before);
  });

  it('warns but proceeds in warn mode, and a replacement always creates a version', async () => {
    await setDedupe('warn');
    const fourth = await direct({ _bytes: existing, filename: 'warned.jpg' });
    storage.putObject(
      (await sessionRow(fourth.created.body['session'].id))!.staging_key!,
      existing,
    );
    const done = await post(
      `/upload-session/${String(fourth.created.body['session'].id)}/complete`,
    );
    expect(done.body).toMatchObject({
      status: 'completed',
      dedupe_result: { duplicate_of: existingAsset, action: 'warned' },
    });
    expect(done.body['asset_id']).toBe(fourth.created.body['asset_id']);

    await setDedupe('reuse');
    const replaced = await direct({
      _bytes: existing,
      filename: 'v2.jpg',
      replace_asset_id: String(fourth.created.body['asset_id']),
    });
    storage.putObject(
      (await sessionRow(replaced.created.body['session'].id))!.staging_key!,
      existing,
    );
    const replacedDone = await post(
      `/upload-session/${String(replaced.created.body['session'].id)}/complete`,
    );
    expect(replacedDone.body['status']).toBe('completed');
    expect(replacedDone.body['asset_id']).toBe(fourth.created.body['asset_id']);
    await setDedupe('warn');
  });
});

describe('replacing a file (§7.1)', () => {
  it('adds a non-current version and keeps the asset as it is until the pipeline swaps', async () => {
    const original = await direct({ _bytes: bytesOf(300, 5) });
    storage.putObject(
      (await sessionRow(original.created.body['session'].id))!.staging_key!,
      original.bytes,
    );
    await post(`/upload-session/${String(original.created.body['session'].id)}/complete`);
    const assetRef = String(original.created.body['asset_id']);
    await inEnvironment(() =>
      db
        .update(schema.asset)
        .set({ status: 'ready' })
        .where(sql`${schema.asset.id} = ${uuidOf('ast', assetRef)}`),
    );

    const next = bytesOf(400, 6);
    enqueued.length = 0;
    const replace = await direct({
      _bytes: next,
      replace_asset_id: assetRef,
      change_note: 'Retouched',
    });
    expect(replace.created.body['asset_id']).toBe(assetRef);
    storage.putObject((await sessionRow(replace.created.body['session'].id))!.staging_key!, next);
    const done = await post(
      `/upload-session/${String(replace.created.body['session'].id)}/complete`,
    );
    expect(done.status).toBe(200);
    const asset = await get(`/asset/${assetRef}`);
    expect(asset.body).toMatchObject({ status: 'ready', bytes: 300, version_number: 1 });
    const versions = await inEnvironment(() =>
      db
        .select()
        .from(schema.assetVersion)
        .where(sql`${schema.assetVersion.asset_id} = ${uuidOf('ast', assetRef)}`)
        .orderBy(schema.assetVersion.version_number),
    );
    expect(versions.map((v) => [v.version_number, v.is_current, v.change_note])).toEqual([
      [1, true, null],
      [2, false, 'Retouched'],
    ]);
    expect(enqueued[0]).toMatchObject({ reason: 'replace', versionId: versions[1]!.id });

    const mismatch = await post('/upload-session', {
      flow: 'direct',
      filename: 'film.mp4',
      declared_bytes: 10,
      declared_mime_type: 'video/mp4',
      replace_asset_id: assetRef,
    });
    expect(errorOf(mismatch.body)?.code).toBe('KIND_MISMATCH');
    const missing = await post('/upload-session', {
      flow: 'direct',
      filename: 'a.jpg',
      declared_bytes: 10,
      declared_mime_type: 'image/jpeg',
      replace_asset_id: 'ast_0000000000000000000000',
    });
    expect(missing.status).toBe(404);
  });
});

describe('cancel, retry, list and expiry (§7.2)', () => {
  it('cancels an open session, aborts the store and trashes the provisional asset', async () => {
    const five = 5 * 1024 ** 2;
    const created = await post('/upload-session', {
      flow: 'multipart',
      filename: 'film.mp4',
      declared_bytes: 2 * five,
      declared_mime_type: 'video/mp4',
      part_size_bytes: five,
    });
    const id = String(created.body['session'].id);
    const uploadId = (await sessionRow(id))!.storage_upload_id!;
    expect(storage.hasMultipart(uploadId)).toBe(true);
    const canceled = await post(`/upload-session/${id}/cancel`);
    expect(canceled.status).toBe(200);
    expect(canceled.body).toMatchObject({ status: 'canceled', error_code: 'CANCELED' });
    expect(storage.hasMultipart(uploadId)).toBe(false);
    expect((await get(`/asset/${String(created.body['asset_id'])}`)).status).toBe(404);
    const trashed = await inEnvironment(() =>
      db
        .select()
        .from(schema.asset)
        .where(sql`${schema.asset.id} = ${uuidOf('ast', created.body['asset_id'])}`),
    );
    expect(trashed[0]).toMatchObject({ status: 'failed', failure_code: 'upload_canceled' });
    expect(trashed[0]!.deleted_at).not.toBeNull();
    expect(await events(uuidOf('upl', id))).toEqual(['upload_session.failed']);
    const twice = await post(`/upload-session/${id}/cancel`);
    expect(errorOf(twice.body)?.code).toBe('STATE_TRANSITION');
    const late = await post(`/upload-session/${id}/get-part-urls`, { part_numbers: [1] });
    expect(errorOf(late.body)?.code).toBe('STATE_TRANSITION');
  });

  it('only retries failed imports', async () => {
    const { created } = await direct();
    const retry = await post(`/upload-session/${String(created.body['session'].id)}/retry`);
    expect(errorOf(retry.body)?.code).toBe('STATE_TRANSITION');
  });

  it('lists sessions newest first and filters by status and flow', async () => {
    const all = await get('/upload-session?first=100');
    expect(all.status).toBe(200);
    const items = all.body['items'] as Json[];
    expect(items.length).toBeGreaterThan(5);
    const times = items.map((i) => Date.parse(i['created_at']));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    const canceled = await get(
      `/upload-session?filter=${encodeURIComponent('{"and":[{"status":{"eq":"canceled"}},{"flow":{"eq":"multipart"}}]}')}`,
    );
    expect((canceled.body['items'] as Json[]).length).toBeGreaterThan(0);
    expect(
      (canceled.body['items'] as Json[]).every(
        (i) => i['status'] === 'canceled' && i['flow'] === 'multipart',
      ),
    ).toBe(true);
    const paged = await get('/upload-session?first=2');
    expect((paged.body['items'] as Json[]).length).toBe(2);
    expect(paged.body['page_info'].has_next_page).toBe(true);
  });

  it('expires sessions past their time, once', async () => {
    const { created } = await direct();
    const id = String(created.body['session'].id);
    await inEnvironment(() =>
      db
        .update(schema.uploadSession)
        .set({ expires_at: new Date(Date.now() - 1000) })
        .where(sql`${schema.uploadSession.id} = ${uuidOf('upl', id)}`),
    );
    const late = await post(`/upload-session/${id}/complete`);
    expect(errorOf(late.body)?.code).toBe('STATE_TRANSITION');
    expect(await expireUploadSessions({ storage })).toBeGreaterThanOrEqual(1);
    expect(await sessionRow(id)).toMatchObject({ status: 'expired', error_code: 'EXPIRED' });
    expect((await get(`/asset/${String(created.body['asset_id'])}`)).status).toBe(404);
    expect(await events(uuidOf('upl', id))).toEqual(['upload_session.failed']);
    expect(await expireUploadSessions({ storage })).toBe(0);
  });
});

describe('inline upload (§8.1.8)', () => {
  it('creates and completes in one call', async () => {
    const bytes = bytesOf(2048, 11);
    const response = await post('/asset/upload-inline', {
      filename: 'inline.png',
      content_base64: Buffer.from(bytes).toString('base64'),
      declared_mime_type: 'image/png',
      asset_defaults: { name: 'Inline picture', tags: ['Agent'] },
    });
    expect(response.status).toBe(200);
    expect(response.body['asset']).toMatchObject({
      name: 'Inline picture',
      status: 'processing',
      bytes: 2048,
      checksum_sha256: sha(bytes),
      tags: ['agent'],
    });
    expect(response.body['session']).toMatchObject({ flow: 'api_inline', status: 'completed' });
  });

  it('refuses bad base64 and oversized content', async () => {
    const bad = await post('/asset/upload-inline', {
      filename: 'a.png',
      content_base64: '!!!',
      declared_mime_type: 'image/png',
    });
    expect(errorOf(bad.body)).toMatchObject({ code: 'INVALID', field: 'content_base64' });
    const big = await post('/asset/upload-inline', {
      filename: 'a.png',
      content_base64: 'A'.repeat(15 * 1024 * 1024),
      declared_mime_type: 'image/png',
    });
    expect(big.status).toBe(413);
    expect(errorOf(big.body)?.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-non-null-assertion -- end of the untyped JSON helpers */
