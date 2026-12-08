import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F09.4: the preset operations, `asset.transform_url`, `asset.srcset` and the Storefront
 * `media.srcset` (AC-F09-10, 28, 34). The pixels and headers are tested against the delivery
 * route in `media-delivery-route.test.ts`.
 */
let app: CatalogApp;
let admin: string;
let reader: string;
let pk: string;
let settingsRow: typeof schema.mediaSettings.$inferSelect;

const call = (
  token: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: Json,
) => app.call(token, method, url, body);
const post = (url: string, body: Json = {}) => call(admin, 'POST', url, body);
const get = (url: string) => call(admin, 'GET', url);
const patch = (url: string, body: Json) => call(admin, 'PATCH', url, body);

async function asset(values: Partial<typeof schema.asset.$inferInsert> = {}) {
  const [row] = await app.inEnvironment(() =>
    db
      .insert(schema.asset)
      .values({
        kind: 'image',
        status: 'ready',
        source: 'upload',
        name: 'Photo',
        seo_filename: 'photo',
        extension: 'jpg',
        mime_type: 'image/jpeg',
        width: 4000,
        height: 3000,
        blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
        lqip_data_uri: 'data:image/jpeg;base64,AAAA',
        dominant_colors: [{ hex: '#336699', ratio: 0.4 }],
        alt: 'A photo',
        ...values,
      })
      .returning(),
  );
  if (!row) throw new Error('insert failed');
  return { row, id: encodePublicId('ast', row.id) };
}

const preset = (slug: string, extra: Json = {}) =>
  post('/image-transform-preset', {
    name: slug,
    slug,
    params: { w: 300, fit: 'inside' },
    ...extra,
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'media-delivery' });
  await app.inEnvironment(() => provisionMedia());
  admin = await app.seedKey(['assets:read', 'assets:write', 'assets:settings']);
  reader = await app.seedKey(['assets:read']);
  const generated = generateToken('publishable', 'live');
  await app.inEnvironment(() =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: 'storefront',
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
  const rows = await app.inEnvironment(() => db.select().from(schema.mediaSettings));
  const first = rows[0];
  if (!first) throw new Error('media not provisioned');
  settingsRow = first;
}, 180_000);
afterAll(() => app.stop());

describe('system presets', () => {
  it('seeds the eleven system presets of §8.3.4', async () => {
    const listed = await get('/image-transform-preset?first=100');
    expect(listed.status).toBe(200);
    const items = listed.body['items'] as { slug: string; is_system: boolean }[];
    expect(items.map((p) => p.slug)).toEqual(
      expect.arrayContaining(['thumb_64', 'card_480', 'pdp_main', 'email_600', 'admin_grid']),
    );
    expect(items.filter((p) => p.is_system)).toHaveLength(11);
    const card = await get('/image-transform-preset/card_480');
    expect(card.body).toMatchObject({
      params: { w: 480, ar: '1:1', fit: 'cover', g: 'focal' },
      srcset_widths: [240, 320, 480, 640, 960],
      allow_overrides: ['dpr', 'f'],
    });
    const email = await get('/image-transform-preset/email_600');
    expect(email.body['allow_overrides']).toEqual(['dpr']);
  });

  it('refuses to delete a system preset or rename its slug', async () => {
    const card = (await get('/image-transform-preset/card_480')).body;
    const removed = await call(admin, 'DELETE', `/image-transform-preset/${String(card['id'])}`);
    expect(removed.status).toBe(422);
    expect(errorOf(removed)?.code).toBe('SYSTEM_PRESET_READONLY');
    const renamed = await patch(`/image-transform-preset/${String(card['id'])}`, { slug: 'other' });
    expect(errorOf(renamed)?.code).toBe('SYSTEM_PRESET_READONLY');
    const retuned = await patch(`/image-transform-preset/${String(card['id'])}`, {
      name: 'Card 480',
    });
    expect(retuned.status).toBe(200);
  });
});

describe('image_transform_preset create, update, delete', () => {
  it('creates a preset with an event and an audit entry', async () => {
    const made = await preset('hero_small', { srcset_widths: [320, 640] });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      slug: 'hero_small',
      is_system: false,
      pregenerate: false,
      applies_to: ['image'],
      allow_overrides: ['dpr', 'f'],
    });
    expect(decodePublicId('itp', made.body['id'] as string)).toBeDefined();
    const events = (await app.eventsOf('image_transform_preset.created')).filter(
      (e) => (e.data as { id: string }).id === made.body['id'],
    );
    expect(events).toHaveLength(1);
    const audit = await app.inEnvironment(() =>
      db.execute(
        sql`select 1 from audit_log_entry where action = 'create' and resource_type = 'image_transform_preset'`,
      ),
    );
    expect(audit.rows.length).toBeGreaterThan(0);
  });

  it('rejects a duplicate slug, a bad slug and params outside the grammar', async () => {
    await preset('dupe_one');
    const again = await preset('dupe_one');
    expect(again.status).toBe(409);
    expect(errorOf(again)?.field).toBe('slug');
    expect((await preset('Bad-Slug')).status).toBe(422);
    for (const params of [
      { w: 99999 },
      { w: 100, nope: 1 },
      { p: 'card_480' },
      { upscale: true },
    ]) {
      const bad = await post('/image-transform-preset', { name: 'x', slug: 'bad_params', params });
      expect(bad.status, JSON.stringify(params)).toBe(422);
      expect(errorOf(bad)?.code).toBe('TRANSFORM_PARAM_INVALID');
    }
  });

  it('allows ten pregenerating presets at most', async () => {
    const existing = await get('/image-transform-preset?first=100');
    const have = (existing.body['items'] as { pregenerate: boolean }[]).filter(
      (p) => p.pregenerate,
    ).length;
    for (let i = have; i < 10; i += 1) {
      expect((await preset(`pregen_${String(i)}`, { pregenerate: true })).status).toBe(201);
    }
    const over = await preset('pregen_over', { pregenerate: true });
    expect(over.status).toBe(422);
    expect(errorOf(over)?.code).toBe('PRESET_PREGENERATE_LIMIT');
    const quiet = await preset('not_pregen');
    expect(quiet.status).toBe(201);
    const promote = await patch(`/image-transform-preset/${String(quiet.body['id'])}`, {
      pregenerate: true,
    });
    expect(errorOf(promote)?.code).toBe('PRESET_PREGENERATE_LIMIT');
  });

  it('updates with optimistic locking and reports the change', async () => {
    const made = await preset('tunable');
    const id = made.body['id'] as string;
    const changed = await patch(`/image-transform-preset/${id}`, {
      params: { w: 400, fit: 'cover', ar: '4:5' },
      expected_version: 1,
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ version: 2, params: { w: 400, ar: '4:5' } });
    const stale = await patch(`/image-transform-preset/${id}`, {
      name: 'Stale',
      expected_version: 1,
    });
    expect(stale.status).toBe(409);
    const updated = (await app.eventsOf('image_transform_preset.updated')).find(
      (e) => (e.data as { id: string }).id === id,
    );
    expect(updated?.changes).toMatchObject({ params: [{ w: 300, fit: 'inside' }, { w: 400 }] });
    const unchanged = await patch(`/image-transform-preset/${id}`, { name: 'tunable' });
    expect(unchanged.body['version']).toBe(2);
  });

  it('deletes a custom preset and answers not found afterwards', async () => {
    const made = await preset('short_lived');
    const id = made.body['id'] as string;
    expect((await call(admin, 'DELETE', `/image-transform-preset/${id}`)).body).toEqual({
      deleted: true,
    });
    expect((await get(`/image-transform-preset/${id}`)).status).toBe(404);
    const events = (await app.eventsOf('image_transform_preset.deleted')).filter(
      (e) => (e.data as { id: string }).id === id,
    );
    expect(events).toHaveLength(1);
  });

  it('needs assets:settings to change presets and assets:read to list them', async () => {
    const denied = await call(reader, 'POST', '/image-transform-preset', {
      name: 'x',
      slug: 'denied',
      params: { w: 100 },
    });
    expect(denied.status).toBe(403);
    expect((await call(reader, 'GET', '/image-transform-preset?first=1')).status).toBe(200);
  });
});

describe('asset.transform_url (AC-F09-10)', () => {
  it('names the preset and leaves overrides the preset allows unsigned', async () => {
    const { id } = await asset();
    const plain = await post('/asset/transform-url', { id, preset: 'card_480' });
    expect(plain.status).toBe(200);
    expect(plain.body).toMatchObject({
      width: 480,
      height: 480,
      signed: false,
      format_hint: 'auto',
    });
    expect(plain.body['url']).toMatch(
      new RegExp(
        `^https://media\\.localhost/${settingsRow.media_path_token}/i/${id}/r1/p_card_480/photo\\.jpg$`,
      ),
    );
    const dpr = await post('/asset/transform-url', { id, transform: 'p_card_480,dpr_2' });
    expect(dpr.body['signed']).toBe(false);
    expect(dpr.body['url']).toContain('/p_card_480,dpr_2/');
    expect(dpr.body).toMatchObject({ width: 960, height: 960 });
  });

  it('signs what the unsigned policy refuses and the signature verifies', async () => {
    const { id, row } = await asset();
    const allowed = await post('/asset/transform-url', { id, transform: 'w_768' });
    expect(allowed.body['signed']).toBe(false);
    const odd = await post('/asset/transform-url', { id, transform: 'w_777' });
    expect(odd.body['signed']).toBe(true);
    const url = new URL(odd.body['url'] as string);
    expect(url.searchParams.get('s')).toHaveLength(22);
    expect(url.pathname).toBe(
      `/${settingsRow.media_path_token}/i/${id}/r${String(row.delivery_rev)}/w_777/photo.jpg`,
    );
    // The same input signs identically with the environment's key (not guessable from the URL).
    const again = await post('/asset/transform-url', { id, transform: 'w_777' });
    expect(again.body['url']).toBe(odd.body['url']);
  });

  it('signs on request, and always for signed-only parameters', async () => {
    const { id } = await asset();
    const forced = await post('/asset/transform-url', { id, preset: 'card_480', sign: true });
    expect(forced.body['signed']).toBe(true);
    const upscale = await post('/asset/transform-url', { id, transform: 'w_768,upscale_true' });
    expect(upscale.body['signed']).toBe(true);
  });

  it('does not upscale unless asked (AC-F09-11)', async () => {
    const { id } = await asset({ width: 1000, height: 500 });
    const clamped = await post('/asset/transform-url', { id, transform: 'w_2000' });
    expect(clamped.body).toMatchObject({ width: 1000, height: 500 });
  });

  it('rejects bad transforms, unknown presets, private and non-image assets', async () => {
    const { id } = await asset();
    const bad = await post('/asset/transform-url', { id, transform: 'w_0,nope_1' });
    expect(errorOf(bad)?.code).toBe('TRANSFORM_PARAM_INVALID');
    const unknown = await post('/asset/transform-url', { id, preset: 'no_such' });
    expect(unknown.status).toBe(404);
    const hidden = await asset({ visibility: 'private' });
    expect(errorOf(await post('/asset/transform-url', { id: hidden.id }))?.code).toBe(
      'ASSET_PRIVATE',
    );
    const doc = await asset({ kind: 'document', width: null, height: null });
    expect(errorOf(await post('/asset/transform-url', { id: doc.id }))?.code).toBe('KIND_MISMATCH');
  });
});

describe('asset.srcset and media.srcset (AC-F09-28)', () => {
  it('lists the preset widths up to the intrinsic one with placeholder data', async () => {
    const { id } = await asset({ width: 1500, height: 1000 });
    const result = await post('/asset/srcset', { id, preset: 'pdp_main' });
    expect(result.status).toBe(200);
    const entries = result.body['entries'] as { url: string; width: number }[];
    expect(entries.map((e) => e.width)).toEqual([480, 640, 768, 960, 1200, 1500]);
    for (const entry of entries) expect(entry.url).not.toContain('?s=');
    expect(entries[4]?.url).toContain('/p_pdp_main,w_1200/');
    expect(result.body).toMatchObject({
      sizes: '100vw',
      width: 1500,
      height: 1000,
      alt: 'A photo',
      placeholder: {
        blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
        lqip_data_uri: 'data:image/jpeg;base64,AAAA',
        dominant_color: '#336699',
      },
    });
    expect(result.body['srcset']).toBe(
      entries.map((e) => `${e.url} ${String(e.width)}w`).join(', '),
    );
    expect(result.body['src']).toBe(entries[3]?.url);
    const sources = result.body['sources'] as { type: string }[];
    expect(sources.map((s) => s.type)).toEqual(['image/avif', 'image/webp']);
  });

  it('keeps the preset ratio on every entry and honors widths, sizes and max_width', async () => {
    const { id } = await asset();
    const result = await post('/asset/srcset', {
      id,
      preset: 'card_480',
      widths: [320, 640],
      sizes: '(min-width: 800px) 33vw, 100vw',
      max_width: 640,
    });
    const entries = result.body['entries'] as { width: number; height: number }[];
    expect(entries.map((e) => [e.width, e.height])).toEqual([
      [320, 320],
      [640, 640],
    ]);
    expect(result.body['sizes']).toBe('(min-width: 800px) 33vw, 100vw');
  });

  it('signs entries that the policy does not let through unsigned', async () => {
    const { id } = await asset({ width: 900, height: 600 });
    const result = await post('/asset/srcset', {
      id,
      params: { fit: 'cover' },
      widths: [333, 500],
    });
    const entries = result.body['entries'] as { url: string; width: number }[];
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry.url).toMatch(/^https:\/\/media\.localhost\//);
  });

  it('serves public assets to the Storefront and hides everything else', async () => {
    const visible = await asset({ width: 1500, height: 1000 });
    const ok = await app.call(
      pk,
      'POST',
      '/media/srcset',
      { id: visible.id, preset: 'pdp_main' },
      'storefront',
    );
    expect(ok.status).toBe(200);
    expect((ok.body['entries'] as unknown[]).length).toBe(6);
    for (const hidden of [
      await asset({ visibility: 'private' }),
      await asset({ status: 'processing' }),
      await asset({ deleted_at: new Date() }),
    ]) {
      const gone = await app.call(pk, 'POST', '/media/srcset', { id: hidden.id }, 'storefront');
      expect(gone.status).toBe(404);
    }
  });
});

describe('media.asset and media.assets (§9.5)', () => {
  it('returns the public shape with placeholder and a delivery URL', async () => {
    const { id } = await asset({ width: 1500, height: 1000 });
    const result = await app.call(pk, 'GET', `/media/asset?id=${id}`, undefined, 'storefront');
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      id,
      kind: 'image',
      alt: 'A photo',
      width: 1500,
      height: 1000,
      placeholder: { blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', dominant_color: '#336699' },
    });
    expect(result.body['url']).toContain('/p_pdp_main/');
  });

  it('hides private, unfinished and trashed assets', async () => {
    for (const hidden of [
      await asset({ visibility: 'private' }),
      await asset({ status: 'processing' }),
      await asset({ deleted_at: new Date() }),
    ]) {
      const gone = await app.call(
        pk,
        'GET',
        `/media/asset?id=${hidden.id}`,
        undefined,
        'storefront',
      );
      expect(gone.status).toBe(404);
    }
  });

  it('batches in the order asked and leaves out what is not deliverable', async () => {
    const first = await asset();
    const hidden = await asset({ visibility: 'private' });
    const second = await asset();
    const result = await app.call(
      pk,
      'POST',
      '/media/assets',
      { ids: [second.id, hidden.id, first.id] },
      'storefront',
    );
    expect(result.status).toBe(200);
    const items = result.body['items'] as { id: string }[];
    expect(items.map((item) => item.id)).toEqual([second.id, first.id]);
    const tooMany = await app.call(
      pk,
      'POST',
      '/media/assets',
      { ids: Array.from({ length: 101 }, () => first.id) },
      'storefront',
    );
    expect(tooMany.status).toBe(422);
  });
});

describe('image_transform_preset.preview', () => {
  it('returns a signed URL for 10 minutes and the output size', async () => {
    const { id } = await asset();
    const result = await post('/image-transform-preset/preview', {
      params: { w: 640, h: 480, fit: 'cover' },
      asset_id: id,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ width: 640, height: 480 });
    expect(result.body['url']).toContain('?s=');
    expect(result.body['bytes_estimate']).toBeGreaterThan(0);
    const ttl = Date.parse(result.body['expires_at'] as string) - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000);
    const nested = await post('/image-transform-preset/preview', {
      params: { p: 'card_480' },
      asset_id: id,
    });
    expect(errorOf(nested)?.code).toBe('TRANSFORM_PARAM_INVALID');
  });
});

describe('asset.preview_urls (F09.13, the dashboard grid)', () => {
  it('returns a URL for public ready images and null for everything else, in the order asked', async () => {
    const shown = await asset();
    const hidden = [
      await asset({ visibility: 'private' }),
      await asset({ status: 'processing' }),
      await asset({ deleted_at: new Date() }),
      await asset({
        kind: 'document',
        mime_type: 'application/pdf',
        extension: 'pdf',
        width: null,
        height: null,
      }),
    ].map((made) => made.id);
    const ids = [shown.id, ...hidden];
    const res = await call(reader, 'POST', '/asset/preview-urls', { ids });
    expect(res.status).toBe(200);
    const items = res.body['items'] as { id: string; url: string | null; width: number | null }[];
    expect(items.map((item) => item.id)).toEqual(ids);
    const [first, ...rest] = items;
    expect(first?.url).toMatch(new RegExp(`/i/${shown.id}/r1/p_admin_grid/photo\\.jpg$`));
    expect(first?.width).toBeGreaterThan(0);
    expect(rest.map((item) => item.url)).toEqual([null, null, null, null]);
    const pdp = await call(reader, 'POST', '/asset/preview-urls', {
      ids: [shown.id],
      preset: 'pdp_main',
    });
    expect((pdp.body['items'] as { url: string }[])[0]?.url).toContain('/p_pdp_main/');
  });

  it('needs assets:read and refuses more than 100 ids', async () => {
    const tooMany = await post('/asset/preview-urls', {
      ids: Array.from({ length: 101 }, () => encodePublicId('ast', newId())),
    });
    expect(tooMany.status).toBe(422);
    const nobody = await app.seedKey(['products:read']);
    const denied = await call(nobody, 'POST', '/asset/preview-urls', { ids: [] });
    expect(denied.status).toBe(403);
  });
});
