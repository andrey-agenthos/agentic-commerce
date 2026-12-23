import { createHash } from 'node:crypto';
import type { RecommendationResponse } from '@commerce/contracts';

// F11 §8.8.1 / §14 response cache of `recommendations.get` (slice F11.7), in process. The key holds
// what makes an answer (placement version, A/B variant, anchors, channel, locale, the minute) and
// the version of the anchors' edges, so a relation, placement or settings change is a new key at
// once; stock and price changes show within the minute bucket or the placement's TTL, whichever
// ends first. Shared (CDN) caching is the gateway's (F04.15): the entry keeps the surrogate tags
// the first answer rendered.

type Entry = {
  response: Omit<RecommendationResponse, 'request_id' | 'cache'>;
  tags: string[];
  expires: number;
};

/** At most this many answers per API process; the oldest go first. */
const MAX_ENTRIES = 2000;

export class RecommendationCache {
  readonly #entries = new Map<string, Entry>();

  static key(parts: readonly unknown[]): string {
    return createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
  }

  get(key: string, now: number): Entry | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expires <= now) {
      this.#entries.delete(key);
      return undefined;
    }
    return entry;
  }

  set(key: string, entry: Entry): void {
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    while (this.#entries.size > MAX_ENTRIES) {
      const oldest = this.#entries.keys().next();
      if (oldest.done === true) break;
      this.#entries.delete(oldest.value);
    }
  }

  clear(): void {
    this.#entries.clear();
  }
}
