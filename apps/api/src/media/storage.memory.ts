import { createHash, randomUUID } from 'node:crypto';
import type { MediaStorage } from './ports.js';

type Multipart = { key: string; parts: Map<number, Uint8Array>; etags: Map<number, string> };

/**
 * An object store in memory: the default until the R2 adapter exists, and the test double. URLs
 * are `memory://` addresses; `putObject` and `putPart` stand in for the client's HTTP PUT.
 */
export class InMemoryMediaStorage implements MediaStorage {
  readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();
  readonly #uploads = new Map<string, Multipart>();

  presignPut(
    key: string,
    input: { bytes: number; contentType: string; ttlSeconds: number },
  ): Promise<{ url: string; headers: Record<string, string>; expiresAt: Date }> {
    return Promise.resolve({
      url: `memory://${key}`,
      headers: { 'Content-Type': input.contentType, 'Content-Length': String(input.bytes) },
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1000),
    });
  }

  createMultipart(key: string): Promise<string> {
    const id = randomUUID();
    this.#uploads.set(id, { key, parts: new Map(), etags: new Map() });
    return Promise.resolve(id);
  }

  presignPart(
    key: string,
    uploadId: string,
    part: number,
    ttlSeconds: number,
  ): Promise<{ url: string; expiresAt: Date }> {
    return Promise.resolve({
      url: `memory://${key}?uploadId=${uploadId}&partNumber=${String(part)}`,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
    });
  }

  completeMultipart(
    key: string,
    uploadId: string,
    parts: { n: number; etag: string }[],
  ): Promise<void> {
    const upload = this.#uploads.get(uploadId);
    if (!upload) return Promise.reject(new Error('NoSuchUpload'));
    const chunks: Uint8Array[] = [];
    for (const part of [...parts].sort((a, b) => a.n - b.n)) {
      const body = upload.parts.get(part.n);
      if (!body || upload.etags.get(part.n) !== part.etag) {
        return Promise.reject(new Error(`InvalidPart ${String(part.n)}`));
      }
      chunks.push(body);
    }
    this.objects.set(key, {
      body: Buffer.concat(chunks),
      contentType: 'application/octet-stream',
    });
    this.#uploads.delete(uploadId);
    return Promise.resolve();
  }

  abortMultipart(_key: string, uploadId: string): Promise<void> {
    this.#uploads.delete(uploadId);
    return Promise.resolve();
  }

  stat(key: string): Promise<{ bytes: number; sha256: string } | null> {
    const object = this.objects.get(key);
    if (!object) return Promise.resolve(null);
    return Promise.resolve({
      bytes: object.body.byteLength,
      sha256: createHash('sha256').update(object.body).digest('hex'),
    });
  }

  get(key: string): Promise<Uint8Array | null> {
    return Promise.resolve(this.objects.get(key)?.body ?? null);
  }

  put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    this.objects.set(key, { body, contentType });
    return Promise.resolve();
  }

  copy(from: string, to: string): Promise<void> {
    const object = this.objects.get(from);
    if (!object) return Promise.reject(new Error('NoSuchKey'));
    this.objects.set(to, object);
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }

  // Test helpers: what the client's PUT would do.

  /** The client PUT a single-request upload. */
  putObject(key: string, body: Uint8Array, contentType = 'application/octet-stream'): void {
    this.objects.set(key, { body, contentType });
  }

  /** The client PUT one part; returns its ETag. */
  putPart(uploadId: string, n: number, body: Uint8Array): string {
    const upload = this.#uploads.get(uploadId);
    if (!upload) throw new Error('NoSuchUpload');
    const etag = `"${createHash('md5').update(body).digest('hex')}"`;
    upload.parts.set(n, body);
    upload.etags.set(n, etag);
    return etag;
  }

  hasMultipart(uploadId: string): boolean {
    return this.#uploads.has(uploadId);
  }
}
