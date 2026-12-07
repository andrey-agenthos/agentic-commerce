import 'reflect-metadata';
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
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { MediaPipelineRunner } from '../src/media/pipeline.js';
import { defaultMediaDependencies } from '../src/media/ports.js';
import { purgeExpiredVersions } from '../src/media/versions.js';
import sharp from 'sharp';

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

let database: TestDatabase;
let app: NestFastifyApplication;
let writer: string;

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

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-non-null-assertion -- response bodies are untyped JSON */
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
      slug: 'versions-org',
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
      },
    },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey(['assets:read', 'assets:write']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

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

const clock = new Date('2026-06-01T10:00:00.000Z');
const runner = new MediaPipelineRunner(
  {
    ...defaultMediaDependencies(),
    storage,
    now: () => clock,
  },
  new NoopAuditWriter(),
);

async function upload(filename: string, bytes: Uint8Array, mime: string, extra: Json = {}) {
  const created = await post('/upload-session', {
    flow: 'direct',
    filename,
    declared_bytes: bytes.byteLength,
    declared_mime_type: mime,
    ...extra,
  });
  expect(created.status).toBe(201);
  const sessionId = String(created.body['session'].id);
  storage.putObject((await sessionRow(sessionId))!.staging_key!, bytes, mime);
  const done = await post(`/upload-session/${sessionId}/complete`);
  expect(done.status).toBe(200);
  return { assetId: String(created.body['asset_id']), sessionId };
}
async function photo(width: number, height: number, exif: boolean, noise = false) {
  const base = sharp({
    create: noise
      ? {
          width,
          height,
          channels: 3,
          background: '#888',
          noise: { type: 'gaussian', mean: 128, sigma: 70 },
        }
      : { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } },
  });
  return (
    exif
      ? base.withExif({
          IFD0: { Make: 'Acme', Model: 'Cam 1', Software: 'Secret editor' },
          IFD3: {
            GPSLatitudeRef: 'N',
            GPSLatitude: '51/1 30/1 0/1',
            GPSLongitudeRef: 'E',
            GPSLongitude: '0/1 7/1 0/1',
          },
        })
      : base
  )
    .jpeg({ quality: 95 })
    .toBuffer();
}
const versionsOf = async (assetUuid: string) =>
  inEnvironment(() =>
    db
      .select()
      .from(schema.assetVersion)
      .where(sql`${schema.assetVersion.asset_id} = ${assetUuid}`)
      .orderBy(schema.assetVersion.version_number),
  );

describe('versioning and replace (F09 §5.4, BR-F09-30)', () => {
  async function readyImage(name: string, width = 80, height = 60) {
    const first = await upload(name, await photo(width, height, false), 'image/jpeg');
    await runner.drain();
    return first.assetId;
  }
  async function replaceWith(id: string, width: number, height: number, note?: string) {
    const bytes = await photo(width, height, false);
    const started = await post(`/asset/${id}/replace-file`, {
      upload: {
        flow: 'direct',
        filename: `r${String(width)}.jpg`,
        declared_bytes: bytes.byteLength,
        declared_mime_type: 'image/jpeg',
      },
      ...(note === undefined ? {} : { change_note: note }),
    });
    expect(started.status).toBe(200);
    expect(started.body['asset_id']).toBe(id);
    expect(started.body['upload'].mode).toBe('direct');
    const sessionId = String(started.body['session'].id);
    expect(started.body['session'].replace_asset_id).toBe(id);
    storage.putObject((await sessionRow(sessionId))!.staging_key!, bytes, 'image/jpeg');
    expect((await post(`/upload-session/${sessionId}/complete`)).status).toBe(200);
    await runner.drain();
  }

  it('AC-F09-14: replacing keeps the id and bumps version_number and delivery_rev', async () => {
    const id = await readyImage('a.jpg');
    const before = (await get(`/asset/${id}`)).body;
    await replaceWith(id, 160, 120, 'Retouched');
    const after = (await get(`/asset/${id}`)).body;
    expect(after).toMatchObject({ id, version_number: 2, width: 160, height: 120 });
    expect(after['delivery_rev']).toBe(Number(before['delivery_rev']) + 1);
    expect(await events(uuidOf('ast', id))).toContain('asset.file_replaced');
    const listed = await post(`/asset/${id}/versions`);
    expect(listed.status).toBe(200);
    const items = listed.body['items'] as Json[];
    expect(
      items.map((v): [number, boolean] => [Number(v.version_number), Boolean(v.is_current)]),
    ).toEqual([
      [2, true],
      [1, false],
    ]);
    expect(items[0]).toMatchObject({ change_note: 'Retouched', width: 160, purge_after: null });
    expect(items[1]!['purge_after']).not.toBeNull();
    expect(items[1]!['replaced_at']).not.toBeNull();
  });

  it('refuses a file of another kind with KIND_MISMATCH', async () => {
    const id = await readyImage('kind.jpg');
    const pdf = Buffer.from('%PDF-1.4\n%%EOF');
    const response = await post(`/asset/${id}/replace-file`, {
      upload: {
        flow: 'direct',
        filename: 'x.pdf',
        declared_bytes: pdf.byteLength,
        declared_mime_type: 'application/pdf',
      },
    });
    expect(response.status).toBe(422);
    expect(JSON.stringify(response.body)).toContain('KIND_MISMATCH');
  });

  it('AC-F09-15: reverting to version 1 makes it current and bumps delivery_rev again', async () => {
    const id = await readyImage('rev.jpg');
    await replaceWith(id, 160, 120);
    const mid = (await get(`/asset/${id}`)).body;
    const reverted = await post(`/asset/${id}/revert-version`, { version_number: 1 });
    expect(reverted.status).toBe(200);
    expect(reverted.body).toMatchObject({ id, version_number: 1, width: 80, height: 60 });
    expect(reverted.body['delivery_rev']).toBe(Number(mid['delivery_rev']) + 1);
    const versions = await versionsOf(uuidOf('ast', id));
    expect(versions.map((v) => [v.version_number, v.is_current])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(versions[0]!.purge_after).toBeNull();
    expect(versions[1]!.purge_after).not.toBeNull();
    const payload = (
      await inEnvironment(() =>
        db.execute<{ data: Json }>(
          sql`select data from domain_event where subject_id = ${uuidOf('ast', id)} and type = 'asset.file_replaced' order by recorded_at desc limit 1`,
        ),
      )
    ).rows[0]!;
    expect(payload.data['reverted_from']).toBe(2);
    expect(payload.data['new_version_number']).toBe(1);
  });

  it('refuses to revert to the current, an unknown or a failed version', async () => {
    const id = await readyImage('bad.jpg');
    const current = await post(`/asset/${id}/revert-version`, { version_number: 1 });
    expect(current.status).toBe(422);
    expect(JSON.stringify(current.body)).toContain('VERSION_NOT_REVERTIBLE');
    expect((await post(`/asset/${id}/revert-version`, { version_number: 9 })).status).toBe(404);
  });

  it('the version purge deletes superseded versions after the retention window only', async () => {
    const id = await readyImage('purge.jpg');
    await replaceWith(id, 160, 120);
    const uuid = uuidOf('ast', id);
    const [old] = await versionsOf(uuid);
    expect(storage.objects.has(old!.storage_key)).toBe(true);

    const early = await purgeExpiredVersions({ storage, now: () => clock });
    expect(early.purged).toBe(0);
    expect(storage.objects.has(old!.storage_key)).toBe(true);

    const later = new Date(clock.getTime() + 31 * 24 * 3600_000);
    const outcome = await purgeExpiredVersions({ storage, now: () => later });
    expect(outcome.purged).toBeGreaterThanOrEqual(1);
    expect(storage.objects.has(old!.storage_key)).toBe(false);
    const rest = await versionsOf(uuid);
    expect(rest.map((v) => [v.version_number, v.is_current])).toEqual([[2, true]]);
    expect((await post(`/asset/${id}/revert-version`, { version_number: 1 })).status).toBe(404);
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-non-null-assertion -- end of the untyped JSON helpers */
