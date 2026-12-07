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
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { MediaPipelineRunner, retryDelayMs } from '../src/media/pipeline.js';
import { RenditionRunner } from '../src/media/renditions.js';
import { defaultMediaDependencies } from '../src/media/ports.js';
import { EICAR } from '../src/media/scanner.js';
import { jpegHasGps } from '@commerce/media';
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
      slug: 'pipeline-org',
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

let clock = new Date('2026-06-01T10:00:00.000Z');
const scannerState = { down: false };
const runner = new MediaPipelineRunner(
  {
    ...defaultMediaDependencies(),
    storage,
    now: () => clock,
    scanner: {
      scan: (body) => {
        if (scannerState.down) return Promise.reject(new Error('clamd unreachable'));
        return Promise.resolve(
          Buffer.from(body).includes(Buffer.from(EICAR))
            ? { clean: false as const, signature: 'Win.Test.EICAR_HDB-1' }
            : { clean: true as const },
        );
      },
    },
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

describe('the ingestion pipeline (F09 §8.2)', () => {
  it('AC-F09-01: a 3 MB JPEG becomes a ready asset with derived data', async () => {
    const bytes = await photo(2000, 1400, false, true);
    expect(bytes.byteLength).toBeGreaterThan(2_500_000);
    const { assetId, sessionId } = await upload('big.jpg', bytes, 'image/jpeg');
    expect((await get(`/asset/${assetId}`)).body['status']).toBe('processing');
    expect((await get(`/upload-session/${sessionId}`)).body['status']).toBe('verifying');

    expect(await runner.drain()).toBe(1);
    const asset = (await get(`/asset/${assetId}`)).body;
    expect(asset).toMatchObject({
      status: 'ready',
      kind: 'image',
      mime_type: 'image/jpeg',
      width: 2000,
      height: 1400,
      orientation: 'landscape',
      scan_status: 'clean',
    });
    expect(asset['placeholder'].blurhash).toMatch(/^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{6,}$/);
    expect(asset['placeholder'].lqip_data_uri).toMatch(/^data:image\/webp;base64,/);
    expect(asset['dominant_colors'].length).toBeGreaterThan(0);
    expect(asset['ready_at']).not.toBeNull();
    const session = (await get(`/upload-session/${sessionId}`)).body;
    expect(session).toMatchObject({ status: 'completed', progress_percent: 100 });
    expect(await events(uuidOf('ast', assetId))).toEqual(['asset.created', 'asset.ready']);
    expect(await events(uuidOf('upl', sessionId))).toEqual(['upload_session.completed']);
    expect(await runner.drain()).toBe(0);
  });

  it('AC-F09-02: GPS is stripped from the stored original and from the exif retained', async () => {
    const original = await photo(300, 200, true);
    expect(jpegHasGps(original)).toBe(true);
    const { assetId } = await upload('gps.jpg', original, 'image/jpeg');
    await runner.drain();
    const asset = (await get(`/asset/${assetId}`)).body;
    expect(asset['status']).toBe('ready');
    expect(asset['metadata_stripped']).toBe(true);
    expect(asset['exif']).toMatchObject({ Make: 'Acme', Model: 'Cam 1' });
    expect(JSON.stringify(asset['exif'])).not.toMatch(/GPS|Secret|Latitude/);
    const [version] = await versionsOf(uuidOf('ast', assetId));
    const stored = storage.objects.get(version!.storage_key)!.body;
    expect(jpegHasGps(stored)).toBe(false);
    expect(Buffer.from(stored).includes(Buffer.from('Secret editor'))).toBe(false);
    expect(version!.checksum_sha256).toBe(sha(stored));
    expect(asset['checksum_sha256']).toBe(sha(stored));
  });

  it('AC-F09-06: an executable named photo.jpg fails the session and nothing stays deliverable', async () => {
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(400, 0x90)]);
    const { assetId, sessionId } = await upload('photo.jpg', exe, 'image/jpeg');
    await runner.drain();
    const asset = (await get(`/asset/${assetId}`)).body;
    expect(asset).toMatchObject({ status: 'failed', failure_code: 'FORBIDDEN_FILE_TYPE' });
    expect((await get(`/upload-session/${sessionId}`)).body).toMatchObject({
      status: 'failed',
      error_code: 'FORBIDDEN_FILE_TYPE',
    });
    const [version] = await versionsOf(uuidOf('ast', assetId));
    expect(storage.objects.has(version!.storage_key)).toBe(false);
    expect(await events(uuidOf('ast', assetId))).toEqual([
      'asset.created',
      'asset.processing_failed',
    ]);
    expect(await events(uuidOf('upl', sessionId))).toEqual(['upload_session.failed']);
  });

  it('AC-F09-07: an infected file is quarantined and cannot be retrieved', async () => {
    const infected = Buffer.from(`${EICAR}\n`);
    const { assetId, sessionId } = await upload('notes.txt', infected, 'text/plain');
    await runner.drain();
    const asset = (await get(`/asset/${assetId}`)).body;
    expect(asset).toMatchObject({ status: 'quarantined', scan_status: 'infected' });
    const row = (await versionsOf(uuidOf('ast', assetId)))[0]!;
    expect(row.scan_status).toBe('infected');
    expect(row.is_current).toBe(false);
    expect(storage.objects.has(row.storage_key)).toBe(false);
    expect([...storage.objects.keys()].some((key) => key.includes('/quarantine/'))).toBe(true);
    expect(await events(uuidOf('ast', assetId))).toEqual(['asset.created', 'asset.quarantined']);
    expect((await get(`/upload-session/${sessionId}`)).body['status']).toBe('failed');
  });

  it('refuses a type the environment does not allow', async () => {
    const wav = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.alloc(4),
      Buffer.from('WAVEfmt '),
      Buffer.alloc(100),
    ]);
    await inEnvironment(() =>
      db.update(schema.mediaSettings).set({
        allowed_mime_types: { ...schema.DEFAULT_ALLOWED_MIME_TYPES, audio: [] },
      }),
    );
    try {
      const created = await post('/upload-session', {
        flow: 'direct',
        filename: 'x.bin',
        declared_bytes: wav.byteLength,
        declared_mime_type: 'application/octet-stream',
      });
      const id = String(created.body['session'].id);
      storage.putObject((await sessionRow(id))!.staging_key!, wav);
      await post(`/upload-session/${id}/complete`);
      await runner.drain();
      const asset = (await get(`/asset/${String(created.body['asset_id'])}`)).body;
      expect(asset).toMatchObject({ status: 'failed', failure_code: 'UNSUPPORTED_MEDIA_TYPE' });
    } finally {
      await inEnvironment(() =>
        db
          .update(schema.mediaSettings)
          .set({ allowed_mime_types: schema.DEFAULT_ALLOWED_MIME_TYPES }),
      );
    }
  });

  it('retries with backoff while the scanner is down, then succeeds', async () => {
    const { assetId } = await upload('retry.jpg', await photo(64, 64, false), 'image/jpeg');
    scannerState.down = true;
    expect(await runner.drain()).toBe(1);
    let [version] = await versionsOf(uuidOf('ast', assetId));
    expect(version).toMatchObject({ pipeline_state: 'queued', pipeline_attempt: 1 });
    expect(version!.pipeline_next_at!.getTime()).toBe(clock.getTime() + retryDelayMs(1));
    expect((await get(`/asset/${assetId}`)).body['status']).toBe('processing');
    expect(await runner.drain()).toBe(0); // not due yet

    scannerState.down = false;
    clock = new Date(clock.getTime() + 11_000);
    expect(await runner.drain()).toBe(1);
    [version] = await versionsOf(uuidOf('ast', assetId));
    expect(version).toMatchObject({ pipeline_state: 'done', pipeline_attempt: 2 });
    expect((await get(`/asset/${assetId}`)).body['status']).toBe('ready');
  });

  it('fails SCAN_UNAVAILABLE once the scanner has been down for an hour', async () => {
    const { assetId } = await upload('down.jpg', await photo(64, 48, false), 'image/jpeg');
    scannerState.down = true;
    try {
      await runner.drain();
      clock = new Date(clock.getTime() + 61 * 60 * 1000);
      await runner.drain();
    } finally {
      scannerState.down = false;
    }
    expect((await get(`/asset/${assetId}`)).body).toMatchObject({
      status: 'failed',
      failure_code: 'SCAN_UNAVAILABLE',
    });
  });

  it('sanitizes SVG and keeps vectors out of the raster pipeline', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10" onclick="x()"/></svg>',
    );
    const { assetId } = await upload('logo.svg', svg, 'image/svg+xml');
    await runner.drain();
    const asset = (await get(`/asset/${assetId}`)).body;
    expect(asset).toMatchObject({ status: 'ready', mime_type: 'image/svg+xml' });
    const [version] = await versionsOf(uuidOf('ast', assetId));
    const stored = Buffer.from(storage.objects.get(version!.storage_key)!.body).toString('utf8');
    expect(stored).not.toMatch(/script|onclick/);
    expect(stored).toContain('<rect');
  });

  it('queues and renders the pre-generated preset renditions of a ready image (§8.2 step 12)', async () => {
    const { assetId } = await upload('pregen.jpg', await photo(800, 600, false), 'image/jpeg');
    await runner.drain();
    const uuid = uuidOf('ast', assetId);
    const rows = () =>
      inEnvironment(() =>
        db
          .select()
          .from(schema.assetRendition)
          .where(sql`${schema.assetRendition.asset_id} = ${uuid}`),
      );
    const queued = await rows();
    // thumb_160 and admin_grid pre-generate; each in AVIF, WebP and JPEG (no alpha).
    expect(queued).toHaveLength(6);
    expect(new Set(queued.map((r) => r.format))).toEqual(new Set(['avif', 'webp', 'jpeg']));
    expect(queued.every((r) => r.status === 'pending' && r.role === 'image_preset')).toBe(true);

    const renditions = new RenditionRunner({
      ...defaultMediaDependencies(),
      storage,
      now: () => clock,
    });
    // Earlier images of this suite queued theirs too: drain them all.
    expect(await renditions.tick(1000)).toBeGreaterThanOrEqual(6);
    const done = await rows();
    expect(done.every((r) => r.status === 'ready' && r.storage_key !== null)).toBe(true);
    const grid = done.find((r) => r.label === 'admin_grid' && r.format === 'webp')!;
    expect([grid.width, grid.height]).toEqual([320, 320]);
    expect(grid.bytes).toBeGreaterThan(0);
    expect(storage.objects.has(grid.storage_key!)).toBe(true);
    const thumb = done.find((r) => r.label === 'thumb_160' && r.format === 'jpeg')!;
    expect([thumb.width, thumb.height]).toEqual([160, 160]);
    expect(await renditions.tick(1000)).toBe(0);
  });

  it('a replacement swaps the current version only when it is ready', async () => {
    const first = await upload('v.jpg', await photo(80, 60, false), 'image/jpeg');
    await runner.drain();
    const before = (await get(`/asset/${first.assetId}`)).body;
    expect(before['status']).toBe('ready');

    const replaced = await upload('v2.jpg', await photo(160, 120, false), 'image/jpeg', {
      replace_asset_id: first.assetId,
    });
    expect(replaced.assetId).toBe(first.assetId);
    const mid = (await get(`/asset/${first.assetId}`)).body;
    expect(mid).toMatchObject({ status: 'ready', width: 80, version_number: 1 });

    await runner.drain();
    const after = (await get(`/asset/${first.assetId}`)).body;
    expect(after).toMatchObject({ status: 'ready', width: 160, height: 120, version_number: 2 });
    expect(after['delivery_rev']).toBe(Number(before['delivery_rev']) + 1);
    const versions = await versionsOf(uuidOf('ast', first.assetId));
    expect(versions.map((v) => v.is_current)).toEqual([false, true]);
    expect(versions[0]!.purge_after).not.toBeNull();
    expect(await events(uuidOf('ast', first.assetId))).toEqual([
      'asset.created',
      'asset.ready',
      'asset.file_replaced',
    ]);
  });

  it('a failed replacement leaves the previous version current', async () => {
    const first = await upload('keep.jpg', await photo(80, 60, false), 'image/jpeg');
    await runner.drain();
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(400, 0x90)]);
    await upload('bad.jpg', exe, 'image/jpeg', { replace_asset_id: first.assetId });
    await runner.drain();
    const asset = (await get(`/asset/${first.assetId}`)).body;
    expect(asset).toMatchObject({ status: 'ready', width: 80, version_number: 1 });
    const versions = await versionsOf(uuidOf('ast', first.assetId));
    expect(versions.map((v) => [v.is_current, v.pipeline_state])).toEqual([
      [true, 'done'],
      [false, 'failed'],
    ]);
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-non-null-assertion -- end of the untyped JSON helpers */
