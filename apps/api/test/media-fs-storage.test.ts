import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { FileMediaStorage } from '../src/media/storage.fs.js';

// B1A.19: the file-system object store keeps media across API restarts in development.

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'media-fs-'));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');

describe('FileMediaStorage', () => {
  it('stores, reads, checks, copies and deletes an object, and a second instance sees it', async () => {
    const storage = new FileMediaStorage(directory);
    const body = bytes('original bytes');
    await storage.put('env/a/original.png', body, 'image/png');
    expect(await storage.stat('env/a/original.png')).toEqual({ bytes: 14, sha256: sha(body) });

    // A restarted API opens the same directory.
    const again = new FileMediaStorage(directory);
    expect(Buffer.from((await again.get('env/a/original.png')) ?? [])).toEqual(Buffer.from(body));
    expect(await again.contentType('env/a/original.png')).toBe('image/png');

    await again.copy('env/a/original.png', 'env/b/copy.png');
    expect(await again.stat('env/b/copy.png')).toEqual({ bytes: 14, sha256: sha(body) });
    await expect(again.copy('env/missing', 'env/c')).rejects.toThrow('NoSuchKey');

    await again.delete('env/a/original.png');
    expect(await again.get('env/a/original.png')).toBeNull();
    expect(await again.stat('env/a/original.png')).toBeNull();
  });

  it('joins the parts of a multipart upload in order and checks their ETags', async () => {
    const storage = new FileMediaStorage(directory);
    const id = await storage.createMultipart('env/big/original.bin');
    const second = await storage.putPart(id, 2, bytes('world'));
    const first = await storage.putPart(id, 1, bytes('hello '));
    await expect(
      storage.completeMultipart('env/big/original.bin', id, [
        { n: 1, etag: first },
        { n: 2, etag: '"wrong"' },
      ]),
    ).rejects.toThrow('InvalidPart 2');
    await storage.completeMultipart('env/big/original.bin', id, [
      { n: 2, etag: second },
      { n: 1, etag: first },
    ]);
    expect(
      new TextDecoder().decode((await storage.get('env/big/original.bin')) ?? new Uint8Array()),
    ).toBe('hello world');
    expect(await readdir(join(directory, 'uploads'))).not.toContain(id);

    const aborted = await storage.createMultipart('env/big/other.bin');
    await storage.abortMultipart('env/big/other.bin', aborted);
    await expect(storage.putPart(aborted, 1, bytes('x'))).rejects.toThrow('NoSuchUpload');
  });

  it('never reads or writes outside its directory', async () => {
    const storage = new FileMediaStorage(directory);
    for (const key of ['../escape', 'env/../../escape', '/etc/passwd', '', 'a.type']) {
      await expect(storage.put(key, bytes('x'), 'text/plain'), key).rejects.toThrow(
        'Invalid object key',
      );
    }
    await expect(storage.get('../../etc/passwd')).rejects.toThrow('Invalid object key');
    await expect(storage.completeMultipart('env/x', '../../x', [])).rejects.toThrow('NoSuchUpload');
  });
});

describe('MEDIA_STORAGE', () => {
  const base = { DATABASE_URL_APP: 'postgres://unused' };

  it('keeps media in memory by default and on disk with fs and a directory', () => {
    expect(loadConfig(base).mediaStorageDir).toBeUndefined();
    expect(
      loadConfig({ ...base, MEDIA_STORAGE: 'fs', MEDIA_STORAGE_DIR: '.local/media' })
        .mediaStorageDir,
    ).toBe('.local/media');
    expect(
      loadConfig({ ...base, MEDIA_STORAGE_DIR: '.local/media' }).mediaStorageDir,
    ).toBeUndefined();
  });

  it('needs a directory, and is refused in production', () => {
    expect(() => loadConfig({ ...base, MEDIA_STORAGE: 'fs' })).toThrow('MEDIA_STORAGE_DIR');
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        CURSOR_SIGNING_KEY: 'x'.repeat(32),
        PREVIEW_SIGNING_KEY: 'x'.repeat(32),
        REDIS_URL: 'redis://localhost:6379',
        API_KEY_PEPPER: 'x'.repeat(32),
        BETTER_AUTH_SECRET: 'x'.repeat(32),
        MEDIA_STORAGE: 'fs',
        MEDIA_STORAGE_DIR: '/data/media',
      }),
    ).toThrow('production');
  });
});
