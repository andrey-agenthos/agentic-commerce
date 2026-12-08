import { createHash } from 'node:crypto';
import { encodePublicId, type DeveloperSettings } from '@commerce/contracts';

/** At most this many surrogate tags on a response, each at most 64 characters (§8.16). */
export const MAX_SURROGATE_TAGS = 1000;
export const MAX_SURROGATE_TAG_LENGTH = 64;
/** How long a CDN may serve a stale response while the origin is failing (§8.16). */
export const STALE_IF_ERROR_SECONDS = 86_400;

/** Request headers that change a Storefront response, and so the shared-cache key (§8.16). */
export const STOREFRONT_VARY =
  'Accept-Language, X-Channel, X-Locale, API-Version, X-Publishable-Key, Authorization';

/**
 * What a Storefront handler says about the cacheability of its response (F04.15): the surrogate
 * tags of every entity it rendered (`prd_…`, `list:product:chn_…`) and, when something changes on
 * a schedule, the longest lifetime the response may have. A response without tags is not shared-
 * cached. The gateway turns this into `Cache-Control`, `Surrogate-Key`, `ETag` and `Vary`.
 */
export class StorefrontCache {
  readonly tags = new Set<string>();
  #maxAge: number | undefined;
  #private = false;

  tag(...tags: readonly string[]): this {
    for (const tag of tags) this.tags.add(tag);
    return this;
  }

  /** Caps the shared-cache lifetime, e.g. at the next scheduled publication. */
  maxAge(seconds: number): this {
    const value = Math.max(1, Math.floor(seconds));
    this.#maxAge = this.#maxAge === undefined ? value : Math.min(this.#maxAge, value);
    return this;
  }

  /** The response is for this caller only (customer-specific prices, preview). */
  private(): this {
    this.#private = true;
    return this;
  }

  get maxAgeSeconds(): number | undefined {
    return this.#maxAge;
  }

  get isPrivate(): boolean {
    return this.#private;
  }
}

export type CacheDecision = {
  method: string;
  /** `get`, `list` and `read_action` operations only. */
  read: boolean;
  hasCustomerToken: boolean;
  preview: boolean;
  environmentId: string;
  settings: Pick<
    DeveloperSettings,
    'storefront_cache_enabled' | 'storefront_cache_ttl_seconds' | 'storefront_cache_swr_seconds'
  >;
  cache: StorefrontCache;
  body: unknown;
};

/** The weak ETag of a response body. */
export function bodyEtag(body: unknown): string {
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 27);
  return `W/"${hash}"`;
}

/** Valid surrogate tags, deduplicated and capped: `env:` first so purge-all always matches. */
export function surrogateTags(environmentId: string, tags: Iterable<string>): string[] {
  const out = new Set<string>([`env:${encodePublicId('env', environmentId)}`]);
  for (const tag of tags) {
    if (out.size >= MAX_SURROGATE_TAGS) break;
    if (tag.length > 0 && tag.length <= MAX_SURROGATE_TAG_LENGTH && !/\s/.test(tag)) out.add(tag);
  }
  return [...out];
}

/**
 * The cache headers of a successful Storefront response (§8.16). Shared-cacheable only for a GET
 * read without a customer token and without `preview`, when the handler tagged what it rendered
 * and the environment has the cache on; everything else is `private, no-store`.
 */
export function storefrontCacheHeaders(decision: CacheDecision): Record<string, string> {
  const { cache, settings } = decision;
  const cacheable =
    decision.method === 'GET' &&
    decision.read &&
    !decision.hasCustomerToken &&
    !decision.preview &&
    !cache.isPrivate &&
    cache.tags.size > 0 &&
    settings.storefront_cache_enabled &&
    settings.storefront_cache_ttl_seconds > 0;
  if (!cacheable) return { 'Cache-Control': 'private, no-store' };
  const ttl = Math.min(
    settings.storefront_cache_ttl_seconds,
    cache.maxAgeSeconds ?? settings.storefront_cache_ttl_seconds,
  );
  return {
    'Cache-Control': `public, max-age=0, s-maxage=${String(ttl)}, stale-while-revalidate=${String(settings.storefront_cache_swr_seconds)}, stale-if-error=${String(STALE_IF_ERROR_SECONDS)}`,
    'Surrogate-Key': surrogateTags(decision.environmentId, cache.tags).join(' '),
    ETag: bodyEtag(decision.body),
    Vary: STOREFRONT_VARY,
  };
}

/** Request headers a browser may send to the Storefront API (§8.17). */
export const STOREFRONT_ALLOW_HEADERS =
  'Authorization, Content-Type, X-Publishable-Key, X-Customer-Token, X-Channel, X-Locale, API-Version, Idempotency-Key, X-Request-Id, If-None-Match';
/** Response headers a browser may read. */
export const STOREFRONT_EXPOSE_HEADERS =
  'X-Request-Id, RateLimit, RateLimit-Policy, Retry-After, Deprecation, Sunset, X-Query-Cost, Idempotent-Replayed, ETag, X-Channel, Content-Language, X-Currency';
/** How long a browser keeps a preflight answer. */
export const STOREFRONT_PREFLIGHT_MAX_AGE = 600;

/** The answer to a Storefront preflight: any origin, the allowed headers; the key is checked on the real request. */
export function storefrontPreflightHeaders(origin: string | undefined): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin ?? '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': STOREFRONT_ALLOW_HEADERS,
    'Access-Control-Max-Age': String(STOREFRONT_PREFLIGHT_MAX_AGE),
    Vary: 'Origin',
  };
}
