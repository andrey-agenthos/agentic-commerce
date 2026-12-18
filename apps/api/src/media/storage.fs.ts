import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import type { MediaStorage } from './ports.js';

/**
 * An object store in a local directory (B1A.19): development and the local E2E, so uploads
 * survive an API restart. Production uses the R2 adapter once its S3 client is approved (04 §9).
 * Like the in-memory store, the pre-signed URLs are `fs://` addresses that no client can PUT to:
 * files arrive through `asset.upload_inline`, URL imports and the pipeline's own writes.
 *
 * Layout: `objects/<key>` holds the bytes and `objects/<key>.type` the content type; parts of a
 * multipart upload wait in `uploads/<upload id>/<part number>`.
 */
export class FileMediaStorage implements MediaStorage {
  readonly #objects: string;
  readonly #uploads: string;

  constructor(directory: string) {
    this.#objects = join(directory, 'objects');
    this.#uploads = join(directory, 'uploads');
  }

  presignPut(
    key: string,
    input: { bytes: number; contentType: string; ttlSeconds: number },
  ): Promise<{ url: string; headers: Record<string, string>; expiresAt: Date }> {
    this.#path(key);
    return Promise.resolve({
      url: `fs://${key}`,
      headers: { 'Content-Type': input.contentType, 'Content-Length': String(input.bytes) },
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1000),
    });
  }

  async createMultipart(key: string): Promise<string> {
    this.#path(key);
    const id = randomUUID();
    await mkdir(join(this.#uploads, id), { recursive: true });
    await writeFile(join(this.#uploads, id, 'key'), key);
    return id;
  }

  presignPart(
    key: string,
    uploadId: string,
    part: number,
    ttlSeconds: number,
  ): Promise<{ url: string; expiresAt: Date }> {
    this.#path(key);
    return Promise.resolve({
      url: `fs://${key}?uploadId=${uploadId}&partNumber=${String(part)}`,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
    });
  }

  async completeMultipart(
    key: string,
    uploadId: string,
    parts: { n: number; etag: string }[],
  ): Promise<void> {
    const folder = this.#upload(uploadId);
    if ((await readFile(join(folder, 'key'), 'utf8').catch(() => null)) !== key) {
      throw new Error('NoSuchUpload');
    }
    const chunks: Buffer[] = [];
    for (const part of [...parts].sort((a, b) => a.n - b.n)) {
      const body = await readFile(join(folder, String(part.n))).catch(() => null);
      if (!body || etagOf(body) !== part.etag) throw new Error(`InvalidPart ${String(part.n)}`);
      chunks.push(body);
    }
    await this.put(key, Buffer.concat(chunks), 'application/octet-stream');
    await rm(folder, { recursive: true, force: true });
  }

  async abortMultipart(_key: string, uploadId: string): Promise<void> {
    await rm(this.#upload(uploadId), { recursive: true, force: true });
  }

  async stat(key: string): Promise<{ bytes: number; sha256: string } | null> {
    const path = this.#path(key);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return null;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return { bytes: info.size, sha256: hash.digest('hex') };
  }

  async get(key: string): Promise<Uint8Array | null> {
    return readFile(this.#path(key)).catch((error: unknown) => {
      if (isMissing(error)) return null;
      throw error;
    });
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    const path = this.#path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    await writeFile(`${path}.type`, contentType);
  }

  async copy(from: string, to: string): Promise<void> {
    const source = this.#path(from);
    const target = this.#path(to);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target).catch((error: unknown) => {
      throw isMissing(error) ? new Error('NoSuchKey') : error;
    });
    await copyFile(`${source}.type`, `${target}.type`).catch(() => undefined);
  }

  async delete(key: string): Promise<void> {
    const path = this.#path(key);
    await rm(path, { force: true });
    await rm(`${path}.type`, { force: true });
  }

  /** The content type a `put` stored, or null (development tools and tests). */
  async contentType(key: string): Promise<string | null> {
    return readFile(`${this.#path(key)}.type`, 'utf8').catch(() => null);
  }

  /** What a client's PUT of one part would do; returns its ETag (tests). */
  async putPart(uploadId: string, n: number, body: Uint8Array): Promise<string> {
    const folder = this.#upload(uploadId);
    if ((await readdir(folder).catch(() => null)) === null) throw new Error('NoSuchUpload');
    await writeFile(join(folder, String(n)), body);
    return etagOf(body);
  }

  /** The file of a key, never outside the objects directory. */
  #path(key: string): string {
    const relative = normalize(key);
    if (
      key === '' ||
      isAbsolute(key) ||
      relative.startsWith('..') ||
      relative.split(sep).includes('..') ||
      key.includes('\0') ||
      key.endsWith('.type')
    ) {
      throw new Error(`Invalid object key: ${key}`);
    }
    return join(this.#objects, relative);
  }

  #upload(uploadId: string): string {
    if (!/^[0-9a-f-]{36}$/.test(uploadId)) throw new Error('NoSuchUpload');
    return join(this.#uploads, uploadId);
  }
}

function etagOf(body: Uint8Array): string {
  return `"${createHash('md5').update(body).digest('hex')}"`;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}
