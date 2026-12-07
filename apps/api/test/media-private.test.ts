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
import type { AuditEntry } from '../src/audit/ports.js';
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
let skewMs = 0;
const audits: AuditEntry[] = [];
let reader: string;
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
      slug: 'private-org',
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
  // The delivery route serves active environments only; this one starts out provisioning.
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db
      .update(schema.environment)
      .set({ status: 'active' })
      .where(sql`${schema.environment.id} = ${env.id}`),
  );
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
        now: () => new Date(Date.now() + skewMs),
        audit: { write: (entry: AuditEntry) => Promise.resolve(void audits.push(entry)) },
      },
    },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey(['assets:read', 'assets:write', 'assets:read_private', 'assets:settings']);
  reader = await seedKey(['assets:read', 'assets:write']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const uuidOf = (prefix: 'ast' | 'upl', id: string) => decodePublicId(prefix, id) ?? '';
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

const settingsRow = () =>
  inEnvironment(async () => (await db.select().from(schema.mediaSettings).limit(1))[0]!);
async function media(url: string, headers: Record<string, string> = {}) {
  const parsed = new URL(url, 'https://media.localhost');
  return app.inject({
    method: 'GET',
    url: `${parsed.pathname}${parsed.search}`,
    headers: { host: 'media.localhost', ...headers },
  });
}
async function readyAsset(name: string, extra: Json = {}) {
  const first = await upload(name, await photo(80, 60, false), 'image/jpeg', extra);
  await runner.drain();
  return first.assetId;
}

describe('private assets and signed URLs (F09 §8.5, BR-F09-10)', () => {
  it('AC-F09-16: a private asset has no public URL and a signed one that expires', async () => {
    const id = await readyAsset('secret.jpg', { visibility: 'private' });
    const token = (await settingsRow()).media_path_token;
    expect((await get(`/asset/${id}`)).body['visibility']).toBe('private');
    // The public path answers 404, even with a plausible signature-less original request.
    const publicRev = Number((await get(`/asset/${id}`)).body['delivery_rev']);
    const publicUrl = `/${token}/o/${id}/r${String(publicRev)}/secret.jpg`;
    expect((await media(publicUrl)).statusCode).toBe(404);

    const made = await post(`/asset/${id}/signed-url`, { type: 'original', ttl_s: 300 });
    expect(made.status).toBe(200);
    const url = String(made.body['url']);
    expect(url).toContain(`/${token}/x/${id}/r${String(publicRev)}/o/`);
    expect(new Date(String(made.body['expires_at'])).getTime()).toBeGreaterThan(Date.now());

    const ok = await media(url);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.headers['surrogate-key']).toBeUndefined();
    expect(ok.headers['content-type']).toBe('image/jpeg');
    expect((await sharp(ok.rawPayload).metadata()).width).toBe(80);

    const transform = await post(`/asset/${id}/signed-url`, {
      type: 'transform',
      transform: 'w_40,f_webp',
    });
    const thumb = await media(String(transform.body['url']));
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/webp');
    expect(thumb.headers['cache-control']).toBe('private, no-store');
    expect((await sharp(thumb.rawPayload).metadata()).width).toBe(40);

    const forged = url.replace(/s=[^&]+/, 's=AAAAAAAAAAAAAAAAAAAAAA');
    const bad = await media(forged);
    expect(bad.statusCode).toBe(403);
    expect(bad.json<Json>()['errors'][0].code).toBe('INVALID_SIGNATURE');
    // The expiry is part of the signature: moving it forward invalidates the URL.
    const moved = url.replace(/exp=\d+/, `exp=${String(Math.floor(Date.now() / 1000) + 99999)}`);
    expect((await media(moved)).statusCode).toBe(403);

    skewMs = 301_000;
    const expired = await media(url);
    expect(expired.statusCode).toBe(403);
    expect(expired.json<Json>()['errors'][0].code).toBe('URL_EXPIRED');
    skewMs = 0;
  });

  it('download adds an attachment disposition and is part of the signature', async () => {
    const id = await readyAsset('invoice.jpg', { visibility: 'private' });
    const made = await post(`/asset/${id}/signed-url`, {
      type: 'original',
      download: true,
      filename: 'invoice-1042',
    });
    const url = String(made.body['url']);
    expect(url).toContain('dl=1');
    const res = await media(url);
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-disposition'])).toContain(
      'attachment; filename="invoice-1042.',
    );
    expect((await media(url.replace('&dl=1', ''))).statusCode).toBe(403);
  });

  it('needs assets:read_private for a private asset and audits each private URL', async () => {
    const id = await readyAsset('hr.jpg', { visibility: 'private' });
    const denied = await call(reader, 'POST', `/asset/${id}/signed-url`, { type: 'original' });
    expect(denied.status).toBe(403);
    const before = audits.filter((entry) => entry.operation === 'asset.signed_url').length;
    await post(`/asset/${id}/signed-url`, { type: 'original' });
    const entries = audits.filter((entry) => entry.operation === 'asset.signed_url');
    expect(entries.length).toBe(before + 1);
    expect(entries.at(-1)).toMatchObject({
      resource: { type: 'asset' },
      after: { type: 'original', ttl_s: 900, download: false },
    });
  });

  it('a public asset gets a signed URL without expiry; a visibility change ends private URLs', async () => {
    const id = await readyAsset('pub.jpg');
    const pub = await call(reader, 'POST', `/asset/${id}/signed-url`, {
      type: 'transform',
      transform: 'w_41',
    });
    expect(pub.status).toBe(200);
    expect(pub.body['expires_at']).toBeNull();
    expect((await media(String(pub.body['url']))).statusCode).toBe(200);

    const priv = await readyAsset('later.jpg', { visibility: 'private' });
    const url = String((await post(`/asset/${priv}/signed-url`, { type: 'original' })).body['url']);
    expect((await media(url)).statusCode).toBe(200);
    const changed = await call(writer, 'PATCH', `/asset/${priv}`, { visibility: 'public' });
    expect(changed.status).toBe(200);
    expect((await media(url)).statusCode).toBe(404);
  });

  it('signs a transform under a preset and refuses what cannot be delivered', async () => {
    const id = await readyAsset('preset.jpg');
    const preset = await post(`/asset/${id}/signed-url`, {
      type: 'transform',
      transform: 'p_card_480',
    });
    expect(preset.status).toBe(200);
    expect((await media(String(preset.body['url']))).statusCode).toBe(200);
    const rendition = await post(`/asset/${id}/signed-url`, {
      type: 'rendition',
      rendition_path: 'poster.jpg',
    });
    expect(rendition.status).toBe(422);
    expect(JSON.stringify(rendition.body)).toContain('ASSET_NOT_DELIVERABLE');
    const unknown = await post('/asset/ast_0000000000000000000000/signed-url', {
      type: 'original',
    });
    expect(unknown.status).toBe(404);
  });
});

describe('rotation (F09 §9.4)', () => {
  it('rotating the signing secret keeps old private URLs valid for the grace period only', async () => {
    const id = await readyAsset('rot.jpg', { visibility: 'private' });
    const oldUrl = String(
      (await post(`/asset/${id}/signed-url`, { type: 'original' })).body['url'],
    );
    expect(oldUrl).toContain('kid=1');
    const rotated = await post('/media-settings/rotate-signing-secret', { grace_hours: 2 });
    expect(rotated.status).toBe(200);
    expect(rotated.body['kid']).toBe('2');
    expect((await media(oldUrl)).statusCode).toBe(200);
    const fresh = String((await post(`/asset/${id}/signed-url`, { type: 'original' })).body['url']);
    expect(fresh).toContain('kid=2');
    expect((await media(fresh)).statusCode).toBe(200);

    skewMs = 3 * 3600_000;
    const stale = await media(oldUrl);
    expect(stale.statusCode).toBe(403);
    expect(stale.json<Json>()['errors'][0].code).toBe('INVALID_SIGNATURE');
    // The new key outlives the old URL's expiry window only if the URL itself is still current.
    skewMs = 0;
  });

  it('rotating the path token redirects the old one and re-signs signed URLs', async () => {
    const id = await readyAsset('tok.jpg', { visibility: 'private' });
    const before = (await settingsRow()).media_path_token;
    const oldUrl = String(
      (await post(`/asset/${id}/signed-url`, { type: 'original' })).body['url'],
    );
    const rotated = await post('/media-settings/rotate-path-token');
    expect(rotated.status).toBe(200);
    const after = String(rotated.body['media_path_token']);
    expect(after).not.toBe(before);
    expect(after).toBe((await settingsRow()).media_path_token);

    const redirect = await media(oldUrl);
    expect(redirect.statusCode).toBe(301);
    const location = String(redirect.headers['location']);
    expect(location).toContain(`/${after}/x/${id}/`);
    const followed = await media(location);
    expect(followed.statusCode).toBe(200);
    expect(followed.headers['cache-control']).toBe('private, no-store');

    skewMs = 8 * 24 * 3600_000;
    const gone = await media(oldUrl);
    expect(gone.statusCode).toBe(404);
    skewMs = 0;
  });
});

describe('hotlink protection (BR-F09-56)', () => {
  it('refuses unlisted referrers on unsigned public delivery only', async () => {
    const id = await readyAsset('hot.jpg');
    const settings = await settingsRow();
    const unsigned = `/${settings.media_path_token}/o/${id}/r1/hot.jpg`;
    expect((await media(unsigned, { referer: 'https://evil.test/page' })).statusCode).toBe(200);

    const updated = await call(writer, 'PATCH', '/media-settings', {
      hotlink_allowed_referrers: ['shop.example.com', '*.cdn.example.com'],
    });
    expect(updated.status).toBe(200);
    expect(updated.body['hotlink_allowed_referrers']).toEqual([
      'shop.example.com',
      '*.cdn.example.com',
    ]);
    const blocked = await media(unsigned, { referer: 'https://evil.test/page' });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json<Json>()['errors'][0].code).toBe('HOTLINK_FORBIDDEN');
    expect((await media(unsigned, { referer: 'https://shop.example.com/p/1' })).statusCode).toBe(
      200,
    );
    expect((await media(unsigned, { referer: 'https://a.b.cdn.example.com/' })).statusCode).toBe(
      200,
    );
    expect((await media(unsigned, { referer: 'https://cdn.example.com/' })).statusCode).toBe(403);
    expect((await media(unsigned)).statusCode).toBe(200);

    const signedUrl = String(
      (await post(`/asset/${id}/signed-url`, { type: 'original' })).body['url'],
    );
    expect((await media(signedUrl, { referer: 'https://evil.test/' })).statusCode).toBe(200);

    const cleared = await call(writer, 'PATCH', '/media-settings', {
      hotlink_allowed_referrers: null,
    });
    expect(cleared.body['hotlink_allowed_referrers']).toBeNull();
    expect((await media(unsigned, { referer: 'https://evil.test/' })).statusCode).toBe(200);
  });

  it('media_settings.update needs assets:settings and records an event and an audit entry', async () => {
    const denied = await call(reader, 'PATCH', '/media-settings', { private_url_ttl_s: 600 });
    expect(denied.status).toBe(403);
    const ok = await call(writer, 'PATCH', '/media-settings', { private_url_ttl_s: 600 });
    expect(ok.status).toBe(200);
    expect(ok.body['private_url_ttl_s']).toBe(600);
    expect(audits.some((entry) => entry.operation === 'media_settings.update')).toBe(true);
    const row = await settingsRow();
    const emitted = await inEnvironment(() =>
      db.execute<{ type: string }>(
        sql`select type from domain_event where type = 'media_settings.updated' and subject_id = ${row.environment_id}`,
      ),
    );
    expect(emitted.rows.length).toBeGreaterThan(0);
    const stale = await call(writer, 'PATCH', '/media-settings', {
      private_url_ttl_s: 700,
      expected_version: 1,
    });
    expect(stale.status).toBe(409);
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-non-null-assertion -- end of the untyped JSON helpers */
