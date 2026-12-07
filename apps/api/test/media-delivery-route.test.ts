import { encodePublicId } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema } from '@commerce/db';
import { sign, signatureInput } from '@commerce/media';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { forgetTokens } from '../src/media/delivery.route.js';
import { DerivedMediaDelivery, NoCdn, defaultMediaDependencies } from '../src/media/ports.js';
import { RenditionRunner, queueRenditions } from '../src/media/renditions.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F09.4 delivery route (§8.5): bytes, headers, signing, the unsigned policy, old revisions and
 * the transform cache. AC-F09-08 to 11 and 34.
 */
const storage = new InMemoryMediaStorage();
const cdn = new NoCdn();
let app: CatalogApp;
let admin: string;
let settings: typeof schema.mediaSettings.$inferSelect;

async function picture(width: number, height: number): Promise<Buffer> {
  // Left half red, right half blue.
  const half = await sharp({
    create: {
      width: Math.floor(width / 2),
      height,
      channels: 3,
      background: { r: 255, g: 0, b: 0 },
    },
  })
    .png()
    .toBuffer();
  return sharp({ create: { width, height, channels: 3, background: { r: 0, g: 0, b: 255 } } })
    .composite([{ input: half, left: 0, top: 0 }])
    .jpeg({ quality: 95 })
    .toBuffer();
}

async function makeAsset(
  values: Partial<typeof schema.asset.$inferInsert> = {},
  size: [number, number] = [1000, 750],
  source?: Buffer,
) {
  const body = source ?? (await picture(...size));
  const assetId = newId();
  const versionId = newId();
  const key = `env/${app.env.id}/originals/${assetId}/v1/original.jpg`;
  await storage.put(key, body, 'image/jpeg');
  await app.inEnvironment(async () => {
    await db.insert(schema.asset).values({
      id: assetId,
      kind: 'image',
      status: 'ready',
      source: 'upload',
      name: 'Photo',
      seo_filename: 'photo',
      extension: 'jpg',
      mime_type: 'image/jpeg',
      width: size[0],
      height: size[1],
      has_alpha: false,
      is_animated: false,
      ...values,
    });
    await db.insert(schema.assetVersion).values({
      id: versionId,
      asset_id: assetId,
      version_number: 1,
      storage_key: key,
      original_filename: 'photo.jpg',
      mime_type: 'image/jpeg',
      bytes: body.length,
      uploaded_bytes: body.length,
      checksum_sha256: 'a'.repeat(64),
      uploaded_checksum_sha256: 'a'.repeat(64),
      is_current: true,
      pipeline_state: 'done',
    });
    await db
      .update(schema.asset)
      .set({ current_version_id: versionId, version_number: 1 })
      .where(eq(schema.asset.id, assetId));
  });
  return { id: encodePublicId('ast', assetId), uuid: assetId, versionId };
}

const path = (id: string, segment: string, rev = 1, file = 'photo.jpg') =>
  `/${settings.media_path_token}/i/${id}/r${String(rev)}/${segment}/${file}`;

async function fetchMedia(
  url: string,
  headers: Record<string, string> = {},
  method: 'GET' | 'HEAD' = 'GET',
) {
  const response = await app.app.inject({
    method,
    url,
    headers: { host: 'media.localhost', ...headers },
  });
  if (process.env['DBG'])
    console.log(method, url, response.statusCode, response.body.slice(0, 200));
  return response;
}

let secret = '';
const signed = (id: string, segment: string, rev = 1) =>
  `${path(id, segment, rev)}?s=${sign(
    secret,
    signatureInput({
      token: settings.media_path_token,
      type: 'i',
      assetId: id,
      rev,
      path: segment,
    }),
  )}`;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'media-route', media: { storage, cdn } });
  // The delivery route serves active environments only; the harness creates one still provisioning.
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db
      .update(schema.environment)
      .set({ status: 'active' })
      .where(eq(schema.environment.id, app.env.id)),
  );
  await app.inEnvironment(() => provisionMedia());
  admin = await app.seedKey(['assets:read', 'assets:write', 'assets:settings']);
  const rows = await app.inEnvironment(() => db.select().from(schema.mediaSettings));
  const first = rows[0];
  if (!first) throw new Error('media not provisioned');
  settings = first;
  secret = new DerivedMediaDelivery().signingKeys(settings.signing_secret_ref).current.secret;
}, 180_000);
afterAll(() => app.stop());

describe('transform responses', () => {
  it('serves a preset rendition with the cache headers of §8.5.4', async () => {
    const { id } = await makeAsset();
    const res = await fetchMedia(path(id, 'p_card_480'), { accept: 'image/webp,*/*' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers['vary']).toBe('Accept');
    expect(res.headers['x-asset-id']).toBe(id);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['timing-allow-origin']).toBe('*');
    expect(res.headers['etag']).toMatch(/^"[0-9A-Za-z]{16}-webp"$/);
    const tags = String(res.headers['surrogate-key']).split(' ');
    expect(tags).toEqual(
      expect.arrayContaining([`env_${app.env.id}`, `ast_${id}`, expect.stringMatching(/^itp_/)]),
    );
    const meta = await sharp(res.rawPayload).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([480, 480, 'webp']);
  });

  it('negotiates the format from Accept (AC-F09-09)', async () => {
    const { id } = await makeAsset();
    const url = path(id, 'w_768');
    const avif = await fetchMedia(url, { accept: 'image/avif,image/webp,*/*' });
    expect(avif.headers['content-type']).toBe('image/avif');
    expect(avif.headers['vary']).toBe('Accept');
    const webp = await fetchMedia(url, { accept: 'image/webp' });
    expect(webp.headers['content-type']).toBe('image/webp');
    const any = await fetchMedia(url, { accept: '*/*' });
    expect(any.headers['content-type']).toBe('image/jpeg');
    expect(any.rawPayload[0]).toBe(0xff);
    expect(avif.headers['etag']).not.toBe(webp.headers['etag']);
  });

  it('serves PNG when the source has alpha and the browser knows no modern format', async () => {
    const { id } = await makeAsset({ has_alpha: true });
    const res = await fetchMedia(path(id, 'w_768'), { accept: '*/*' });
    expect(res.headers['content-type']).toBe('image/png');
  });

  it('does not vary on Accept for an explicit format', async () => {
    const { id } = await makeAsset();
    const res = await fetchMedia(path(id, 'w_768,f_webp'), { accept: 'image/avif' });
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['vary']).toBeUndefined();
  });

  it('never enlarges without upscale (AC-F09-11)', async () => {
    const { id } = await makeAsset({}, [1000, 750]);
    const res = await fetchMedia(signed(id, 'w_2000,f_jpeg'));
    expect(res.statusCode).toBe(200);
    const meta = await sharp(res.rawPayload).metadata();
    expect(meta.width).toBe(1000);
  });

  it('follows the focal point of the asset', async () => {
    // 1000×750 cover 160×160: a 213 px wide picture, red up to x=106, seen through a 160 px window.
    const left = await makeAsset({ focal_point_x: '0.1000', focal_point_y: '0.5000' });
    const right = await makeAsset({ focal_point_x: '0.9000', focal_point_y: '0.5000' });
    const colour = async (id: string) => {
      const res = await fetchMedia(signed(id, 'w_160,h_160,fit_cover,f_png'));
      expect(res.statusCode).toBe(200);
      const { data, info } = await sharp(res.rawPayload)
        .raw()
        .toBuffer({ resolveWithObject: true });
      const at = (80 * info.width + 80) * info.channels;
      return { r: data[at] ?? 0, b: data[at + 2] ?? 0 };
    };
    expect((await colour(left.id)).r).toBeGreaterThan(200);
    expect((await colour(right.id)).b).toBeGreaterThan(200);
  });

  it('answers HEAD with the headers and no body, and 304 for a matching ETag', async () => {
    const { id } = await makeAsset();
    const url = path(id, 'p_card_480');
    const head = await fetchMedia(url, { accept: 'image/webp' }, 'HEAD');
    expect(head.statusCode).toBe(200);
    expect(head.rawPayload.length).toBe(0);
    const first = await fetchMedia(url, { accept: 'image/webp' });
    const again = await fetchMedia(url, {
      accept: 'image/webp',
      'if-none-match': String(first.headers['etag']),
    });
    expect(again.statusCode).toBe(304);
    expect(again.headers['etag']).toBe(first.headers['etag']);
  });
});

describe('transform cache', () => {
  it('renders once and serves the stored bytes afterwards', async () => {
    const { id, versionId } = await makeAsset();
    const url = path(id, 'p_card_480');
    const first = await fetchMedia(url, { accept: 'image/webp' });
    expect(first.headers['x-cache']).toBe('MISS');
    const second = await fetchMedia(url, { accept: 'image/webp' });
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.rawPayload.equals(first.rawPayload)).toBe(true);
    const keys = [...storage.objects.keys()].filter((k) => k.includes(`/tcache/${versionId}/`));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/\/[0-9A-Za-z]{16}-webp$/);
  });

  it('shares one render between simultaneous requests', async () => {
    const { id, uuid, versionId } = await makeAsset();
    const original = `env/${app.env.id}/originals/${uuid}/v1/original.jpg`;
    const reads = vi.spyOn(storage, 'get');
    try {
      const results = await Promise.all(
        Array.from({ length: 5 }, () => fetchMedia(path(id, 'w_640,f_jpeg'))),
      );
      expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
      expect(reads.mock.calls.filter(([key]) => key === original)).toHaveLength(1);
    } finally {
      reads.mockRestore();
    }
    expect(
      [...storage.objects.keys()].filter((k) => k.includes(`/tcache/${versionId}/`)),
    ).toHaveLength(1);
  });
});

describe('pre-generated renditions', () => {
  it('serves a ready rendition without reading the original', async () => {
    const { id, uuid, versionId } = await makeAsset();
    await app.inEnvironment(async () => {
      const [asset] = await db.select().from(schema.asset).where(eq(schema.asset.id, uuid));
      const [version] = await db
        .select()
        .from(schema.assetVersion)
        .where(eq(schema.assetVersion.id, versionId));
      if (!asset || !version) throw new Error('missing fixture');
      expect(await queueRenditions(asset, version)).toBe(6);
    });
    await new RenditionRunner({ ...defaultMediaDependencies(), storage }).tick(1000);
    const original = `env/${app.env.id}/originals/${uuid}/v1/original.jpg`;
    const reads = vi.spyOn(storage, 'get');
    try {
      const res = await fetchMedia(path(id, 'p_thumb_160'), { accept: 'image/webp' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('image/webp');
      const meta = await sharp(res.rawPayload).metadata();
      expect([meta.width, meta.height]).toEqual([160, 160]);
      expect(reads.mock.calls.some(([key]) => key === original)).toBe(false);
    } finally {
      reads.mockRestore();
    }
  });
});

describe('signing and the unsigned policy (AC-F09-10)', () => {
  it('accepts allowed widths, presets with overrides, and a valid signature on anything', async () => {
    const { id } = await makeAsset();
    expect((await fetchMedia(path(id, 'w_768'))).statusCode).toBe(200);
    expect((await fetchMedia(path(id, 'p_card_480,dpr_2'))).statusCode).toBe(200);
    expect((await fetchMedia(path(id, '-'))).statusCode).toBe(200);
    const odd = await fetchMedia(path(id, 'w_777'));
    expect(odd.statusCode).toBe(403);
    expect(odd.headers['cache-control']).toBe('no-store');
    expect(odd.json<Json>()).toEqual({ errors: [{ code: 'SIGNATURE_REQUIRED' }] });
    const good = await fetchMedia(signed(id, 'w_777'));
    expect(good.statusCode).toBe(200);
    const meta = await sharp(good.rawPayload).metadata();
    expect(meta.width).toBe(777);
  });

  it('rejects a wrong or foreign signature and signed-only parameters without one', async () => {
    const { id } = await makeAsset();
    const forged = await fetchMedia(`${path(id, 'w_777')}?s=${'A'.repeat(22)}`);
    expect(forged.statusCode).toBe(403);
    const other = await makeAsset();
    const wrongAsset = signed(other.id, 'w_777').split('?s=')[1];
    expect((await fetchMedia(`${path(id, 'w_777')}?s=${String(wrongAsset)}`)).statusCode).toBe(403);
    const upscale = await fetchMedia(path(id, 'w_768,upscale_true'));
    expect(upscale.statusCode).toBe(403);
    const withKey = await fetchMedia(signed(id, 'w_768,upscale_true'));
    expect(withKey.statusCode).toBe(200);
  });

  it('requires a signature for everything under signing_mode=required', async () => {
    const { id } = await makeAsset();
    await app.inEnvironment(() =>
      db.update(schema.mediaSettings).set({ signing_mode: 'required' }),
    );
    try {
      expect((await fetchMedia(path(id, 'w_768'))).statusCode).toBe(403);
      expect((await fetchMedia(path(id, 'p_card_480'))).statusCode).toBe(403);
      expect((await fetchMedia(signed(id, 'p_card_480'))).statusCode).toBe(200);
    } finally {
      await app.inEnvironment(() =>
        db.update(schema.mediaSettings).set({ signing_mode: 'presets_unsigned' }),
      );
    }
  });

  it('rejects malformed transforms with 400', async () => {
    const { id } = await makeAsset();
    const bad = await fetchMedia(path(id, 'w_0'));
    expect(bad.statusCode).toBe(400);
    expect(bad.json<Json>()).toEqual({ errors: [{ code: 'TRANSFORM_PARAM_INVALID' }] });
    expect((await fetchMedia(path(id, 'zz_9'))).statusCode).toBe(400);
  });
});

describe('revisions and hidden assets (§8.5.1)', () => {
  it('redirects an old revision to the current one and refuses a newer one', async () => {
    const { id, uuid } = await makeAsset();
    await app.inEnvironment(() =>
      db.update(schema.asset).set({ delivery_rev: 3 }).where(eq(schema.asset.id, uuid)),
    );
    const old = await fetchMedia(`${path(id, 'w_768', 1)}?x=1`);
    expect(old.statusCode).toBe(301);
    expect(old.headers['location']).toBe(`${path(id, 'w_768', 3)}?x=1`);
    expect(old.headers['cache-control']).toBe('public, max-age=300');
    expect(old.headers['surrogate-key']).toBe(`ast_${id}`);
    expect((await fetchMedia(path(id, 'w_768', 3))).statusCode).toBe(200);
    expect((await fetchMedia(path(id, 'w_768', 4))).statusCode).toBe(404);
  });

  it('answers 404 for private, trashed, unfinished and unknown assets and tokens', async () => {
    const hidden = [
      await makeAsset({ visibility: 'private' }),
      await makeAsset({ deleted_at: new Date() }),
      await makeAsset({ status: 'processing' }),
    ];
    for (const { id } of hidden) {
      const res = await fetchMedia(path(id, 'w_768'));
      expect(res.statusCode).toBe(404);
      expect(res.headers['cache-control']).toBe('public, max-age=60');
    }
    const { id } = await makeAsset();
    expect((await fetchMedia(path(id, 'p_no_such'))).statusCode).toBe(404);
    expect(
      (await fetchMedia(path(id, 'w_768').replace(settings.media_path_token, 'ZZZZZZZZZZ')))
        .statusCode,
    ).toBe(404);
    expect(
      (await fetchMedia(`/${settings.media_path_token}/i/ast_nope/r1/w_768/x.jpg`)).statusCode,
    ).toBe(404);
  });

  it('blocks delivery of an expired license when the environment says so (451)', async () => {
    const { id } = await makeAsset({ license_status: 'expired' });
    expect((await fetchMedia(path(id, 'w_768'))).statusCode).toBe(200);
    await app.inEnvironment(() =>
      db.update(schema.mediaSettings).set({ license_expiry_action: 'block_delivery' }),
    );
    try {
      expect((await fetchMedia(path(id, 'w_768'))).statusCode).toBe(451);
    } finally {
      await app.inEnvironment(() =>
        db.update(schema.mediaSettings).set({ license_expiry_action: 'warn' }),
      );
    }
  });
});

describe('originals', () => {
  it('serves the stored original with the same cache rules', async () => {
    const { id } = await makeAsset();
    const res = await fetchMedia(`/${settings.media_path_token}/o/${id}/r1/photo.jpg`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await sharp(res.rawPayload).metadata()).width).toBe(1000);
  });
});

describe('preset changes (AC-F09-34)', () => {
  it('purges the preset tag and renders with the new params afterwards', async () => {
    const { id } = await makeAsset();
    const made = await app.call(admin, 'POST', '/image-transform-preset', {
      name: 'Live',
      slug: 'live_preset',
      params: { w: 200, fit: 'inside' },
    });
    expect(made.status).toBe(201);
    const url = path(id, 'p_live_preset');
    const before = await fetchMedia(url, { accept: 'image/webp' });
    expect((await sharp(before.rawPayload).metadata()).width).toBe(200);
    const purgedBefore = cdn.purged.length;
    const changed = await app.call(
      admin,
      'PATCH',
      `/image-transform-preset/${String(made.body['id'])}`,
      {
        params: { w: 320, fit: 'inside' },
      },
    );
    expect(changed.status).toBe(200);
    expect(cdn.purged.slice(purgedBefore)).toEqual([[made.body['id']]]);
    const after = await fetchMedia(url, { accept: 'image/webp' });
    expect(after.headers['etag']).not.toBe(before.headers['etag']);
    expect((await sharp(after.rawPayload).metadata()).width).toBe(320);
    expect(String(after.headers['surrogate-key'])).toContain(String(made.body['id']));
    // Renaming alone changes nothing the CDN holds.
    const renamed = await app.call(
      admin,
      'PATCH',
      `/image-transform-preset/${String(made.body['id'])}`,
      {
        name: 'Live renamed',
      },
    );
    expect(renamed.status).toBe(200);
    expect(cdn.purged).toHaveLength(purgedBefore + 1);
    const gone = await app.call(
      admin,
      'DELETE',
      `/image-transform-preset/${String(made.body['id'])}`,
    );
    expect(gone.status).toBe(200);
    expect(cdn.purged.at(-1)).toEqual([made.body['id']]);
    expect((await fetchMedia(url)).statusCode).toBe(404);
    forgetTokens();
  });
});
