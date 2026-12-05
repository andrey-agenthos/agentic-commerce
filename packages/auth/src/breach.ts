import { createHash, timingSafeEqual } from 'node:crypto';
import { normalizePassword } from './password.js';

/** `unknown` means the corpus could not be asked: the caller fails open and checks again later (BR-F01-12). */
export type BreachResult = { breached: true; count: number } | { breached: false } | 'unknown';

export type BreachChecker = {
  check(password: string): Promise<BreachResult>;
};

/** Never reaches the corpus. The default until HIBP is switched on for the deployment. */
export class UnavailableBreachChecker implements BreachChecker {
  check(): Promise<BreachResult> {
    return Promise.resolve('unknown');
  }
}

/** Knows the passwords it was given. For tests. */
export class StaticBreachChecker implements BreachChecker {
  constructor(private readonly breached: ReadonlyMap<string, number>) {}

  check(password: string): Promise<BreachResult> {
    const count = this.breached.get(normalizePassword(password));
    return Promise.resolve(count === undefined ? { breached: false } : { breached: true, count });
  }
}

export const HIBP_RANGE_URL = 'https://api.pwnedpasswords.com/range/';
export const HIBP_TIMEOUT_MS = 1500;
const CACHE_TTL_MS = 24 * 3600 * 1000;
const CACHE_MAX_PREFIXES = 5000;

/**
 * F01 §8.4: Have I Been Pwned with k-anonymity. Only the first five characters of the SHA-1 leave
 * the process; the suffix is compared here, in constant time. The answer for a prefix is cached for
 * 24 h (it does not depend on the rest of the hash). Padding is requested so response size leaks
 * nothing.
 */
export class HibpBreachChecker implements BreachChecker {
  readonly #cache = new Map<string, { lines: string[]; at: number }>();

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = () => Date.now(),
    private readonly timeoutMs = HIBP_TIMEOUT_MS,
  ) {}

  async check(password: string): Promise<BreachResult> {
    const sha1 = createHash('sha1').update(normalizePassword(password), 'utf8').digest('hex');
    const upper = sha1.toUpperCase();
    const prefix = upper.slice(0, 5);
    const suffix = upper.slice(5);
    const lines = await this.range(prefix);
    if (lines === null) return 'unknown';
    for (const line of lines) {
      const [candidate = '', count = '0'] = line.trim().split(':');
      if (candidate.length === suffix.length && constantTimeEqual(candidate, suffix)) {
        const parsed = Number.parseInt(count, 10);
        if (parsed > 0) return { breached: true, count: parsed };
      }
    }
    return { breached: false };
  }

  private async range(prefix: string): Promise<string[] | null> {
    const cached = this.#cache.get(prefix);
    if (cached && this.now() - cached.at < CACHE_TTL_MS) return cached.lines;
    try {
      const response = await this.fetchImpl(`${HIBP_RANGE_URL}${prefix}`, {
        headers: { 'Add-Padding': 'true', 'User-Agent': 'commerce-platform' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) return null;
      const lines = (await response.text()).split('\n');
      if (this.#cache.size >= CACHE_MAX_PREFIXES) {
        const oldest = this.#cache.keys().next();
        if (!oldest.done) this.#cache.delete(oldest.value);
      }
      this.#cache.set(prefix, { lines, at: this.now() });
      return lines;
    } catch {
      return null;
    }
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
