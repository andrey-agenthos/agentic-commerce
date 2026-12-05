import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/** Cache headers of F26 §5.6: catalogs are immutable, the manifest is cached for a minute. */
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
export const MANIFEST_CACHE = 'public, max-age=60';

/**
 * Where compiled catalogs go. The production implementation is Cloudflare R2 behind the CDN
 * (04 §9, F09); until F09 lands, `FileCatalogStorage` (a directory served by any static host) and
 * `MemoryCatalogStorage` (tests) implement the same port. `path` is `i18n/{version}/…`, never
 * starts with a slash and never contains `..`.
 */
export interface CatalogStorage {
  /** Stores the object (overwriting) and returns its public URL. */
  put(path: string, body: string, cacheControl: string): Promise<string>;
  get(path: string): Promise<string | undefined>;
  url(path: string): string;
}

const SAFE_PATH = /^i18n\/\d+\.\d+\.\d+\/[A-Za-z0-9-]+\/[a-z0-9_.-]+\.json$/;

function assertSafe(path: string): void {
  if (!SAFE_PATH.test(path)) throw new Error(`Unsafe catalog path "${path}".`);
}

export class MemoryCatalogStorage implements CatalogStorage {
  readonly objects = new Map<string, { body: string; cacheControl: string }>();

  constructor(private readonly baseUrl: string = 'https://cdn.example.test') {}

  url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}/${path}`;
  }

  put(path: string, body: string, cacheControl: string): Promise<string> {
    assertSafe(path);
    this.objects.set(path, { body, cacheControl });
    return Promise.resolve(this.url(path));
  }

  get(path: string): Promise<string | undefined> {
    return Promise.resolve(this.objects.get(path)?.body);
  }
}

/** Writes below `directory`; the cache headers are the static host's configuration. */
export class FileCatalogStorage implements CatalogStorage {
  constructor(
    private readonly directory: string,
    private readonly baseUrl: string,
  ) {}

  url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}/${path}`;
  }

  #file(path: string): string {
    assertSafe(path);
    const root = resolve(this.directory);
    const file = resolve(join(root, path));
    if (!file.startsWith(root + sep)) throw new Error(`Unsafe catalog path "${path}".`);
    return file;
  }

  async put(path: string, body: string): Promise<string> {
    const file = this.#file(path);
    await mkdir(dirname(file), { recursive: true });
    // Write then rename, so a reader never sees half a file.
    const temporary = `${file}.${String(process.pid)}.tmp`;
    await writeFile(temporary, body);
    await rename(temporary, file);
    return this.url(path);
  }

  async get(path: string): Promise<string | undefined> {
    try {
      return await readFile(this.#file(path), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
}
