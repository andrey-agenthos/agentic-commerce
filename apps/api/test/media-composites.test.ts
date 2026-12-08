import { encodePublicId } from '@commerce/contracts';
import { db, ensureMcpToolCallPartitions, eq, schema } from '@commerce/db';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SafeUrlFetcher, type Resolved } from '../src/media/fetcher.js';
import { MEDIA_DEPENDENCIES } from '../src/media/media.tokens.js';
import type { AltTextProvider, MediaDependencies } from '../src/media/ports.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F09.15: the MCP composites (§9.7) and the full `media_settings.update`, plus AC-F09-35 over a real
 * MCP session. The fetcher never connects: its fake DNS answers and nothing is fetched here.
 */

const suggestions: { asset_id: string; locale: string }[] = [];
const altText: AltTextProvider = {
  suggest: (request) => {
    suggestions.push({ asset_id: request.asset_id, locale: request.locale });
    return Promise.resolve(`Suggested alt for ${request.name}`);
  },
};
const fetcher = new SafeUrlFetcher({
  resolve: (host) =>
    host === 'cdn.supplier.test'
      ? Promise.resolve([{ address: '93.184.216.34', family: 4 } satisfies Resolved])
      : Promise.resolve([{ address: '10.0.0.5', family: 4 } satisfies Resolved]),
  transport: () => Promise.reject(new Error('no network in tests')),
  sleep: () => Promise.resolve(),
});

let app: CatalogApp;
let admin: string;
let reader: string;

const post = (url: string, body: Json = {}, token = admin) => app.call(token, 'POST', url, body);
const aid = (id: string) => encodePublicId('ast', id);

async function insertAsset(values: Partial<typeof schema.asset.$inferInsert> = {}) {
  const [row] = await app.inEnvironment(() =>
    db
      .insert(schema.asset)
      .values({
        kind: 'image',
        status: 'ready',
        source: 'upload',
        name: 'Photo',
        seo_filename: 'photo',
        alt: 'A photo',
        ...values,
      })
      .returning(),
  );
  if (!row) throw new Error('insert failed');
  return row;
}

beforeAll(async () => {
  const storage = new InMemoryMediaStorage();
  app = await startCatalogApp({ slug: 'media-composites', media: { storage, fetcher, altText } });
  await app.inEnvironment(() => provisionMedia());
  admin = await app.seedKey(['assets:read', 'assets:write', 'assets:settings']);
  reader = await app.seedKey(['assets:read']);
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('media.find_issues (§9.7)', () => {
  it('finds each kind of issue with the tool that fixes it and leaves trashed assets out', async () => {
    const noAlt = await insertAsset({ name: 'No alt', alt: null });
    await insertAsset({ name: 'Decorative', alt: '' });
    await insertAsset({ name: 'Trashed', alt: null, deleted_at: new Date() });
    const original = await insertAsset({
      name: 'Original',
      checksum_sha256: 'c'.repeat(64),
      usage_count: 1,
      created_at: new Date('2026-01-01T00:00:00Z'),
    });
    const copy = await insertAsset({
      name: 'Copy',
      checksum_sha256: 'c'.repeat(64),
      usage_count: 1,
      created_at: new Date('2026-02-01T00:00:00Z'),
    });
    const big = await insertAsset({ name: 'Huge', bytes: 6 * 1024 * 1024, usage_count: 1 });
    const failed = await insertAsset({
      name: 'Broken',
      status: 'failed',
      failure_code: 'DECODE_FAILED',
      usage_count: 1,
    });
    const expiring = await insertAsset({
      name: 'Licensed',
      license_expires_on: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
      usage_count: 1,
    });

    const missing = await post('/media/find-issues', { issue: 'missing_alt' });
    expect(missing.status).toBe(200);
    expect(missing.body['items']).toEqual([
      expect.objectContaining({
        asset_id: aid(noAlt.id),
        fix: { tool: 'asset_update', field: 'alt' },
      }),
    ]);

    const duplicates = await post('/media/find-issues', { issue: 'duplicates' });
    expect(duplicates.body['items']).toEqual([
      expect.objectContaining({
        asset_id: aid(copy.id),
        duplicate_of: aid(original.id),
        fix: { tool: 'asset_delete', field: null },
      }),
    ]);

    const oversized = await post('/media/find-issues', { issue: 'oversized' });
    expect((oversized.body['items'] as Json[]).map((item) => item['asset_id'])).toEqual([
      aid(big.id),
    ]);

    const broken = await post('/media/find-issues', { issue: 'failed' });
    expect(broken.body['items']).toEqual([
      expect.objectContaining({ asset_id: aid(failed.id), error_code: 'DECODE_FAILED' }),
    ]);

    const licence = await post('/media/find-issues', { issue: 'license_expiring' });
    expect((licence.body['items'] as Json[]).map((item) => item['asset_id'])).toEqual([
      aid(expiring.id),
    ]);

    const unused = await post('/media/find-issues', { issue: 'unused', limit: 1 }, reader);
    expect(unused.status).toBe(200);
    expect(unused.body['total']).toBe(2);
    expect(unused.body['items']).toHaveLength(1);
  });
});

describe('media.attach_from_urls (§9.7)', () => {
  it('starts one import per URL with its alt text and refuses private addresses per item', async () => {
    const response = await post('/media/attach-from-urls', {
      urls: ['https://cdn.supplier.test/shoe.jpg', 'https://intranet.test/secret.jpg'],
      alt_texts: ['A red shoe', 'Secret'],
    });
    expect(response.status).toBe(200);
    const [ok, refused] = response.body['items'] as Json[];
    expect(ok).toMatchObject({ url: 'https://cdn.supplier.test/shoe.jpg', error: null });
    expect(String(ok?.['session_id'])).toMatch(/^upl_/);
    expect(refused).toMatchObject({
      session_id: null,
      error: { code: 'URL_NOT_ALLOWED', reason: 'private_address' },
    });
    const session = await app.call(admin, 'GET', `/upload-session/${String(ok?.['session_id'])}`);
    expect(session.body).toMatchObject({
      flow: 'url_import',
      source_url: 'https://cdn.supplier.test/shoe.jpg',
    });
    const rows = await app.inEnvironment(() => db.select().from(schema.uploadSession));
    const stored = rows.find((row) => row.source_url === 'https://cdn.supplier.test/shoe.jpg');
    expect(stored?.asset_defaults).toMatchObject({ alt: 'A red shoe' });
  });

  it('needs one alt text per URL and assets:write', async () => {
    const mismatch = await post('/media/attach-from-urls', {
      urls: ['https://cdn.supplier.test/a.jpg'],
      alt_texts: ['one', 'two'],
    });
    expect(mismatch.status).toBe(422);
    const denied = await post(
      '/media/attach-from-urls',
      { urls: ['https://cdn.supplier.test/a.jpg'] },
      reader,
    );
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');
  });
});

describe('media.generate_alt_texts (§9.7)', () => {
  it('suggests without writing, and applies only with assets:write', async () => {
    const first = await insertAsset({ name: 'Navy suit', alt: null, created_at: new Date() });
    const ids = [aid(first.id)];

    const review = await post(
      '/media/generate-alt-texts',
      { asset_ids: ids, locale: 'en' },
      reader,
    );
    expect(review.status).toBe(200);
    expect(review.body).toMatchObject({
      applied: false,
      items: [{ asset_id: ids[0], current_alt: null, suggestion: 'Suggested alt for Navy suit' }],
    });
    expect((await app.call(admin, 'GET', `/asset/${String(ids[0])}`)).body['alt']).toBeNull();

    const denied = await post(
      '/media/generate-alt-texts',
      { asset_ids: ids, locale: 'en', apply: true },
      reader,
    );
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');

    const applied = await post('/media/generate-alt-texts', {
      asset_ids: ids,
      locale: 'en',
      apply: true,
    });
    expect(applied.body['applied']).toBe(true);
    expect((await app.call(admin, 'GET', `/asset/${String(ids[0])}`)).body['alt']).toBe(
      'Suggested alt for Navy suit',
    );

    const translated = await post('/media/generate-alt-texts', {
      asset_ids: ids,
      locale: 'de',
      apply: true,
    });
    expect(translated.status).toBe(200);
    const translations = await app.call(admin, 'GET', `/asset/${String(ids[0])}/translations`);
    expect(translations.body['items']).toEqual([
      expect.objectContaining({
        locale: 'de',
        alt: 'Suggested alt for Navy suit',
        translated_by: 'machine',
      }),
    ]);
    const again = await post('/media/generate-alt-texts', { asset_ids: ids, locale: 'de' });
    expect(again.body['items']).toEqual([
      expect.objectContaining({ current_alt: 'Suggested alt for Navy suit' }),
    ]);
    expect(suggestions.map((entry) => entry.locale)).toEqual(['en', 'en', 'de', 'de']);
  });

  it('answers ALT_TEXT_PROVIDER_MISSING when no app provides alt texts', async () => {
    // The module's dependencies, as F09.12 will set them per environment: no provider app.
    const deps = app.app.get<MediaDependencies>(MEDIA_DEPENDENCIES);
    deps.altText = null;
    const response = await post('/media/generate-alt-texts', { locale: 'en' }, reader);
    deps.altText = altText;
    expect(response.status).toBe(409);
    expect(errorOf(response)?.code).toBe('ALT_TEXT_PROVIDER_MISSING');
  });
});

describe('media_settings.update (§12.7 fields)', () => {
  it('changes upload, lifecycle and AI settings and merges the per-kind maps', async () => {
    const before = await app.call(admin, 'GET', '/media-settings');
    const response = await app.call(admin, 'PATCH', '/media-settings', {
      max_bytes: { image: 20_971_520 },
      dedupe_mode: 'reuse',
      trash_retention_days: 14,
      allowed_widths: [640, 320, 640],
      ai_alt_text: 'off',
      expected_version: before.body['version'] as number,
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      dedupe_mode: 'reuse',
      trash_retention_days: 14,
      allowed_widths: [320, 640],
      ai_alt_text: 'off',
    });
    const maxBytes = response.body['max_bytes'] as Record<string, number>;
    expect(maxBytes['image']).toBe(20_971_520);
    expect(maxBytes['video']).toBe((before.body['max_bytes'] as Record<string, number>)['video']);
    const out = await app.call(admin, 'PATCH', '/media-settings', { trash_retention_days: 91 });
    expect(out.status).toBe(422);
  });

  it('keeps virus scanning on in a production environment', async () => {
    const production = await app.call(admin, 'PATCH', '/media-settings', { virus_scan: 'off' });
    expect(errorOf(production)).toMatchObject({ code: 'INVALID', field: 'virus_scan' });
    const scan = await app.call(admin, 'PATCH', '/media-settings', { virus_scan: 'non_images' });
    expect(scan.body['virus_scan']).toBe('non_images');
  });
});

describe('MCP (§9.7)', () => {
  it('denies asset_delete to a session without assets:delete (AC-F09-35)', async () => {
    await ensureMcpToolCallPartitions();
    const asset = await insertAsset({ name: 'Keep me' });
    const { port } = app.app.getHttpServer().address() as AddressInfo;
    const client = new Client({ name: 'media-test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${String(port)}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${admin}` } },
      }),
    );
    try {
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      expect(tools).not.toContain('asset_delete');
      const result = (await client.callTool({
        name: 'operation_execute',
        arguments: { name: 'asset.delete', input: { id: aid(asset.id) } },
      })) as { isError?: boolean; content: { text: string }[] };
      expect(result.isError).toBe(true);
      const body = JSON.parse(result.content[0]?.text ?? '{}') as {
        errors?: { code: string }[];
      };
      expect(body.errors?.[0]?.code).toBe('PERMISSION_DENIED');
    } finally {
      await client.close();
    }
    const [row] = await app.inEnvironment(() =>
      db.select().from(schema.asset).where(eq(schema.asset.id, asset.id)),
    );
    expect(row?.deleted_at).toBeNull();
  });
});
