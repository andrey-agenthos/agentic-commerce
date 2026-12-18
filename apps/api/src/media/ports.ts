import { createHmac } from 'node:crypto';
import { EicarScanner } from './scanner.js';
import { InMemoryMediaStorage } from './storage.memory.js';
import { DatabaseUsages } from './usages.js';
import { SafeUrlFetcher, type UrlFetcher } from './fetcher.js';
/**
 * Ports to modules that are not built yet (91 rule 3). Each default accepts everything and is
 * replaced when the owning slice lands: F05.3 for locales.
 */

/** F05.3 `environment_locale`. */
export interface MediaLocales {
  /** The source locale of the environment (BCP-47). */
  defaultLocale(): Promise<string>;
  /** Whether the locale is enabled for the environment. */
  isEnabled(locale: string): Promise<boolean>;
}
export class AnyLocale implements MediaLocales {
  defaultLocale(): Promise<string> {
    return Promise.resolve('en');
  }
  isEnabled(locale: string): Promise<boolean> {
    return Promise.resolve(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale));
  }
}
export const MEDIA_LOCALES = Symbol('MEDIA_LOCALES');

/** F09.5 `asset_usage`: facts about where an asset is referenced. */
export interface MediaUsages {
  /** Entity types of usages that forbid a public asset (BR-F09-11), among the asset's usages. */
  privateOnlyContexts(assetId: string): Promise<string[]>;
}
export class NoUsages implements MediaUsages {
  privateOnlyContexts(): Promise<string[]> {
    return Promise.resolve([]);
  }
}
export const MEDIA_USAGES = Symbol('MEDIA_USAGES');

/**
 * The object store behind the library (04 §5: Cloudflare R2). The R2 adapter needs an S3 client,
 * which 04 §9 records first; until then the default is the in-memory store of `storage.memory.ts`,
 * which is also what the tests use.
 */
export interface MediaStorage {
  /** A pre-signed PUT for a single-request upload (§8.1.3). */
  presignPut(
    key: string,
    input: { bytes: number; contentType: string; ttlSeconds: number },
  ): Promise<{ url: string; headers: Record<string, string>; expiresAt: Date }>;
  createMultipart(key: string, contentType: string): Promise<string>;
  presignPart(
    key: string,
    uploadId: string,
    part: number,
    ttlSeconds: number,
  ): Promise<{ url: string; expiresAt: Date }>;
  completeMultipart(
    key: string,
    uploadId: string,
    parts: { n: number; etag: string }[],
  ): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  /** The verifier of §8.1.3: size and SHA-256 of the stored object, or null when it is missing. */
  stat(key: string): Promise<{ bytes: number; sha256: string } | null>;
  /** The whole object, or null when it is missing (the pipeline reads uploads with this). */
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  copy(from: string, to: string): Promise<void>;
  delete(key: string): Promise<void>;
}
export const MEDIA_STORAGE = Symbol('MEDIA_STORAGE');

/** F03 entitlements (stub, 91 rule 3): what the plan allows for media. */
export interface MediaEntitlements {
  /** The plan's cap on one file of this kind; null = no cap beyond `media_settings.max_bytes`. */
  maxFileBytes(kind: string): Promise<number | null>;
  /** Bytes the environment may still store; null = unlimited. */
  storageHeadroomBytes(): Promise<number | null>;
}
export class UnlimitedMedia implements MediaEntitlements {
  maxFileBytes(): Promise<number | null> {
    return Promise.resolve(null);
  }
  storageHeadroomBytes(): Promise<number | null> {
    return Promise.resolve(null);
  }
}
export const MEDIA_ENTITLEMENTS = Symbol('MEDIA_ENTITLEMENTS');

/** F09.3 hands uploaded versions to the processing pipeline; until it lands nothing is queued. */
export interface MediaPipeline {
  enqueue(job: { assetId: string; versionId: string; reason: 'upload' | 'replace' }): Promise<void>;
}
export class NoPipeline implements MediaPipeline {
  enqueue(): Promise<void> {
    return Promise.resolve();
  }
}
export const MEDIA_PIPELINE = Symbol('MEDIA_PIPELINE');

/** F09.3 §8.2: the antivirus engine (ClamAV `clamd`, 04 §1). Throws when it cannot be reached. */
export interface MalwareScanner {
  scan(body: Uint8Array): Promise<{ clean: true } | { clean: false; signature: string }>;
}
export const MEDIA_SCANNER = Symbol('MEDIA_SCANNER');

/**
 * F09.4 delivery: where public URLs point and the keys that sign them. F09.7 replaces the key
 * source with the KMS-backed secrets of `media_settings.signing_secret_ref` and owns rotation.
 */
export interface MediaDelivery {
  /** The public media host without scheme (`media.example.com`); local development may give a full origin (`http://localhost:4000`). */
  host(): string;
  /** The current signing key and, during rotation, the previous one. */
  signingKeys(secretRef: string): { current: SigningKey; previous?: SigningKey };
}
export interface SigningKey {
  kid: string;
  secret: string;
}
/** Derives per-environment keys from one master secret until F09.7 stores real ones. */
export class DerivedMediaDelivery implements MediaDelivery {
  host(): string {
    return process.env['MEDIA_HOST'] ?? 'media.localhost';
  }
  signingKeys(secretRef: string): { current: SigningKey } {
    const master =
      process.env['MEDIA_SIGNING_MASTER'] ??
      process.env['BETTER_AUTH_SECRET'] ??
      (process.env['NODE_ENV'] === 'production' ? undefined : 'development-media-signing-master');
    if (master === undefined) throw new Error('MEDIA_SIGNING_MASTER is not set.');
    const secret = createHmac('sha256', master).update(secretRef).digest('base64url');
    return { current: { kid: secretRef.split('/').at(-1) ?? '1', secret } };
  }
}
export const MEDIA_DELIVERY = Symbol('MEDIA_DELIVERY');

/** Purges CDN entries by surrogate key (§8.5.4); the Cloudflare adapter replaces the default. */
export interface MediaCdn {
  purge(tags: readonly string[]): Promise<void>;
}
export class NoCdn implements MediaCdn {
  readonly purged: string[][] = [];
  purge(tags: readonly string[]): Promise<void> {
    this.purged.push([...tags]);
    return Promise.resolve();
  }
}
export const MEDIA_CDN = Symbol('MEDIA_CDN');

/**
 * F09.12: the app that answers `asset.suggest_alt_text` (§9.6). Until that slice installs one per
 * environment, the default is none and `media.generate_alt_texts` answers ALT_TEXT_PROVIDER_MISSING.
 */
export interface AltTextProvider {
  suggest(request: {
    asset_id: string;
    name: string;
    mime_type: string | null;
    locale: string;
  }): Promise<string | null>;
}

export type MediaDependencies = {
  altText: AltTextProvider | null;
  /** F09.8: the SSRF-safe fetcher of URL imports, oEmbed and external video posters. */
  fetcher: UrlFetcher;
  delivery: MediaDelivery;
  cdn: MediaCdn;
  scanner: MalwareScanner;
  locales: MediaLocales;
  usages: MediaUsages;
  storage: MediaStorage;
  entitlements: MediaEntitlements;
  pipeline: MediaPipeline;
  now: () => Date;
};
export function defaultMediaDependencies(): MediaDependencies {
  return {
    locales: new AnyLocale(),
    usages: new DatabaseUsages(),
    storage: new InMemoryMediaStorage(),
    scanner: new EicarScanner(),
    entitlements: new UnlimitedMedia(),
    pipeline: new NoPipeline(),
    delivery: new DerivedMediaDelivery(),
    cdn: new NoCdn(),
    fetcher: new SafeUrlFetcher(),
    altText: null,
    now: () => new Date(),
  };
}
