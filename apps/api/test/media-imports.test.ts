import { decodePublicId } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { SafeUrlFetcher, type Resolved, type Transport } from '../src/media/fetcher.js';
import { ImportRunner } from '../src/media/imports.js';
import { MediaPipelineRunner } from '../src/media/pipeline.js';
import { defaultMediaDependencies, type MediaDependencies } from '../src/media/ports.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';
import { makeZip } from './support/zip.js';

/**
 * F09.8 against the database: `asset.import_from_url` (AC-F09-24 refusal, file import), external
 * video (AC-F09-23) and ZIP import (AC-F09-22). The fetcher has a fake DNS and a fake transport:
 * no test touches the network.
 */

const storage = new InMemoryMediaStorage();
const dns: Record<string, string[]> = {
  'cdn.supplier.test': ['93.184.216.34'],
  'metadata.attacker.test': ['169.254.169.254'],
  'www.youtube.com': ['142.250.1.1'],
  'youtu.be': ['142.250.1.1'],
  'i.ytimg.com': ['142.250.1.2'],
};
const pages = new Map<string, { status: number; body: Uint8Array; type?: string }>();
const connected: string[] = [];
const transport: Transport = ({ url }) => {
  connected.push(url.href);
  const page = pages.get(url.href) ?? { status: 404, body: new Uint8Array() };
  return Promise.resolve({
    status: page.status,
    headers: page.type ? { 'content-type': page.type } : {},
    body: (async function* () {
      await Promise.resolve();
      yield page.body;
    })(),
    close: () => undefined,
  });
};
const fetcher = new SafeUrlFetcher({
  resolve: (host) => {
    const answers = dns[host];
    return answers
      ? Promise.resolve(answers.map((address): Resolved => ({ address, family: 4 })))
      : Promise.reject(new Error('NXDOMAIN'));
  },
  transport,
  sleep: () => Promise.resolve(),
});

let app: CatalogApp;
let admin: string;
let deps: MediaDependencies;
let imports: ImportRunner;
let pipeline: MediaPipelineRunner;
let jpeg: Uint8Array;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);

async function drain() {
  while ((await imports.tick()) > 0) {
    // keep going until no import is due
  }
  await pipeline.drain();
}

beforeAll(async () => {
  deps = { ...defaultMediaDependencies(), storage, fetcher };
  app = await startCatalogApp({ slug: 'media-imports', media: { storage, fetcher } });
  await app.inEnvironment(() => provisionMedia());
  admin = await app.seedKey(['assets:read', 'assets:write']);
  imports = new ImportRunner(deps, new NoopAuditWriter());
  pipeline = new MediaPipelineRunner(deps, new NoopAuditWriter());
  jpeg = new Uint8Array(
    await sharp({ create: { width: 40, height: 30, channels: 3, background: '#336699' } })
      .jpeg()
      .toBuffer(),
  );
}, 180_000);
afterAll(() => app.stop());

describe('asset.import_from_url (§8.1.6)', () => {
  it('refuses a URL that resolves to the metadata address (AC-F09-24) and never connects', async () => {
    connected.length = 0;
    const res = await post('/asset/import-from-url', {
      items: [
        { url: 'http://metadata.attacker.test/latest/meta-data/' },
        { url: 'http://169.254.169.254/latest/meta-data/' },
        { url: 'http://[::ffff:169.254.169.254]/x' },
        { url: 'gopher://cdn.supplier.test/x' },
      ],
    });
    expect(res.status).toBe(200);
    const items = res.body['items'] as { error: { code: string } | null; session_id: unknown }[];
    expect(items.map((item) => item.error?.code)).toEqual([
      'URL_NOT_ALLOWED',
      'URL_NOT_ALLOWED',
      'URL_NOT_ALLOWED',
      'URL_NOT_ALLOWED',
    ]);
    expect(items.every((item) => item.session_id === null)).toBe(true);
    await drain();
    expect(connected).toEqual([]);
  });

  it('fetches a file in the background and runs it through the pipeline', async () => {
    pages.set('https://cdn.supplier.test/images/navy-suit-front.jpg', {
      status: 200,
      body: jpeg,
      type: 'application/octet-stream',
    });
    const res = await post('/asset/import-from-url', {
      items: [
        {
          url: 'https://cdn.supplier.test/images/navy-suit-front.jpg',
          alt: 'Navy suit, front',
          tags: ['ss27'],
        },
      ],
    });
    const [item] = res.body['items'] as { session_id: string; asset_id: null; error: null }[];
    expect(item).toMatchObject({ asset_id: null, error: null });
    await drain();
    const session = await get(`/upload-session/${String(item?.session_id)}`);
    expect(session.body).toMatchObject({
      flow: 'url_import',
      status: 'completed',
      source_url: 'https://cdn.supplier.test/images/navy-suit-front.jpg',
    });
    const asset = await get(`/asset/${String(session.body['asset_id'])}`);
    expect(asset.body).toMatchObject({
      kind: 'image',
      status: 'ready',
      source: 'url_import',
      source_url: 'https://cdn.supplier.test/images/navy-suit-front.jpg',
      name: 'navy-suit-front',
      // The sniffed type, not the `Content-Type` the server sent (BR-F09-35).
      mime_type: 'image/jpeg',
      alt: 'Navy suit, front',
      tags: ['ss27'],
      width: 40,
    });

    // The same file again reuses the asset by default.
    const again = await post('/asset/import-from-url', {
      items: [{ url: 'https://cdn.supplier.test/images/navy-suit-front.jpg' }],
    });
    await drain();
    const [second] = again.body['items'] as { session_id: string }[];
    const reused = await get(`/upload-session/${String(second?.session_id)}`);
    expect(reused.body).toMatchObject({
      status: 'completed',
      asset_id: session.body['asset_id'],
      dedupe_result: { action: 'reused' },
    });
  });

  it('fails the session when a redirect points into a private network', async () => {
    dns['redirector.test'] = ['93.184.216.40'];
    const original = pages.get.bind(pages);
    pages.set('https://redirector.test/a.jpg', { status: 302, body: new Uint8Array() });
    // The fake transport answers redirects through the location header below.
    const redirecting: Transport = (input) =>
      input.url.href === 'https://redirector.test/a.jpg'
        ? Promise.resolve({
            status: 302,
            headers: { location: 'http://10.0.0.7/internal.jpg' },
            body: (async function* () {})(),
            close: () => undefined,
          })
        : transport(input);
    const runner = new ImportRunner(
      {
        ...deps,
        fetcher: new SafeUrlFetcher({
          resolve: (h) =>
            Promise.resolve((dns[h] ?? []).map((address): Resolved => ({ address, family: 4 }))),
          transport: redirecting,
        }),
      },
      new NoopAuditWriter(),
    );
    const res = await post('/asset/import-from-url', {
      items: [{ url: 'https://redirector.test/a.jpg' }],
    });
    const [item] = res.body['items'] as { session_id: string }[];
    await runner.tick();
    const session = await get(`/upload-session/${String(item?.session_id)}`);
    expect(session.body).toMatchObject({ status: 'failed', error_code: 'URL_NOT_ALLOWED' });
    expect(original('http://10.0.0.7/internal.jpg')).toBeUndefined();
  });

  it('rejects more than 100 items and needs assets:write', async () => {
    const tooMany = await post('/asset/import-from-url', {
      items: Array.from({ length: 101 }, () => ({ url: 'https://cdn.supplier.test/x.jpg' })),
    });
    expect(tooMany.status).toBe(422);
    const reader = await app.seedKey(['assets:read']);
    const denied = await app.call(reader, 'POST', '/asset/import-from-url', {
      items: [{ url: 'https://cdn.supplier.test/x.jpg' }],
    });
    expect(denied.status).toBe(403);
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');
  });
});

describe('external video (AC-F09-23)', () => {
  it('creates one external_video asset with a privacy-enhanced embed and a poster', async () => {
    const oembed = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    )}&format=json`;
    pages.set(oembed, {
      status: 200,
      type: 'application/json',
      body: new TextEncoder().encode(
        JSON.stringify({ title: 'Runway SS27', author_name: 'Brand', width: 480, height: 270 }),
      ),
    });
    pages.set('https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg', {
      status: 200,
      body: jpeg,
      type: 'image/jpeg',
    });
    const first = await post('/asset/import-from-url', {
      items: [{ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', name: 'Runway' }],
    });
    expect(first.body).toHaveProperty('items');
    const [item] = first.body['items'] as { asset_id: string; session_id: string }[];
    expect(item?.asset_id).toMatch(/^ast_/);
    await drain();
    const asset = await get(`/asset/${String(item?.asset_id)}`);
    expect(asset.body).toMatchObject({
      kind: 'external_video',
      status: 'ready',
      source: 'url_import',
      name: 'Runway',
      external: {
        provider: 'youtube',
        id: 'dQw4w9WgXcQ',
        embed_url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
        status: 'available',
      },
    });
    const uuid = decodePublicId('ast', String(item?.asset_id)) ?? '';
    const posters = await app.inEnvironment(() =>
      db.select().from(schema.assetRendition).where(eq(schema.assetRendition.asset_id, uuid)),
    );
    expect(posters.map((row) => [row.role, row.status])).toEqual([['external_poster', 'ready']]);

    const again = await post('/asset/import-from-url', {
      items: [{ url: 'https://youtu.be/dQw4w9WgXcQ' }],
    });
    expect(again.body['items']).toEqual([
      {
        url: 'https://youtu.be/dQw4w9WgXcQ',
        session_id: null,
        asset_id: item?.asset_id,
        error: null,
      },
    ]);
  });
});

describe('ZIP import (§8.1.7)', () => {
  async function uploadZip(archive: Uint8Array, extra: Json = {}) {
    const created = await post('/upload-session', {
      flow: 'direct',
      filename: 'catalog.zip',
      declared_bytes: archive.byteLength,
      declared_mime_type: 'application/zip',
      zip_options: {},
      ...extra,
    });
    expect(created.status).toBe(201);
    const session = created.body['session'] as Json;
    expect(created.body['asset_id']).toBeNull();
    const uuid = decodePublicId('upl', String(session['id'])) ?? '';
    const [row] = await app.inEnvironment(() =>
      db.select().from(schema.uploadSession).where(eq(schema.uploadSession.id, uuid)),
    );
    storage.putObject(row?.staging_key ?? '', archive, 'application/zip');
    const completed = await post(`/upload-session/${String(session['id'])}/complete`);
    expect(completed.body['status']).toBe('uploaded');
    await drain();
    return (await get(`/upload-session/${String(session['id'])}`)).body;
  }

  it('preserves folders, applies manifest.csv and skips unsafe entries (AC-F09-22)', async () => {
    const target = await post('/asset-folder', { name: 'Imports SS27' });
    const archive = makeZip([
      { path: 'Suits/Navy/1.jpg', body: jpeg },
      { path: 'Suits/Navy/2.jpg', body: jpeg },
      { path: 'Shirts/white.jpg', body: jpeg, deflate: true },
      { path: '../../evil.jpg', body: jpeg },
      { path: '__MACOSX/Suits/._1.jpg', body: 'x' },
      {
        path: 'manifest.csv',
        body: 'filename,name,alt,tags,alt@de\nSuits/Navy/1.jpg,Navy front,"Navy suit, front",suit|navy,Marineblauer Anzug\nmissing.jpg,Ghost,,,\n',
      },
    ]);
    const parent = await uploadZip(archive, { target_folder_id: target.body['id'] });
    expect(parent).toMatchObject({
      status: 'completed',
      zip_stats: {
        entries_total: 3,
        entries_done: 3,
        entries_failed: 0,
        entries_skipped: 2,
        warnings: [{ row: 'missing.jpg', reason: 'no_matching_entry' }],
      },
    });
    const skipped = (parent['zip_stats'] as { skipped: { reason: string }[] }).skipped;
    expect(skipped.map((entry) => entry.reason)).toEqual(['ZIP_ENTRY_UNSAFE', 'hidden']);

    const folders = (await get('/asset-folder?first=100&recursive=true')).body['items'] as {
      id: string;
      path_names: string;
    }[];
    const navy = folders.find((folder) => folder.path_names === 'Imports SS27/Suits/Navy');
    expect(navy).toBeDefined();
    expect(folders.some((folder) => folder.path_names === 'Imports SS27/Shirts')).toBe(true);
    const inNavy = (await get(`/asset?folder_id=${String(navy?.id)}&first=10`)).body[
      'items'
    ] as Json[];
    const front = inNavy.find((asset) => asset['name'] === 'Navy front');
    expect(front).toMatchObject({
      source: 'zip_import',
      status: 'ready',
      alt: 'Navy suit, front',
      tags: ['navy', 'suit'],
    });
    const translations = await get(`/asset/${String(front?.['id'])}/translations`);
    expect(JSON.stringify(translations.body)).toContain('Marineblauer Anzug');
  });

  it('fails the archive as a whole when it is not a zip or is a bomb', async () => {
    const broken = await uploadZip(new TextEncoder().encode('definitely not a zip archive'));
    expect(broken).toMatchObject({ status: 'failed', error_code: 'ZIP_INVALID' });
    const retried = await post(`/upload-session/${String(broken['id'])}/retry`);
    expect(retried.body).toMatchObject({ status: 'uploaded', error_code: null });
    await drain();
    expect((await get(`/upload-session/${String(broken['id'])}`)).body).toMatchObject({
      status: 'failed',
      error_code: 'ZIP_INVALID',
    });
    const bomb = await uploadZip(
      makeZip([{ path: 'zeros.bin', body: new Uint8Array(2_000_000), deflate: true }]),
    );
    expect(bomb).toMatchObject({ status: 'failed', error_code: 'ZIP_BOMB' });
  });

  it('refuses zip_options on a file that is not a ZIP', async () => {
    const res = await post('/upload-session', {
      flow: 'direct',
      filename: 'photo.jpg',
      declared_bytes: 10,
      declared_mime_type: 'image/jpeg',
      zip_options: {},
    });
    expect(errorOf(res)?.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });
});
