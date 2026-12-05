/**
 * The fast counter store behind the abuse limits of F01 §6.4 (BR-F01-21 to BR-F01-23). Redis in
 * production (`RedisAbuseStore` in the API), memory in tests and bare local runs. Nothing here is
 * the source of truth: losing it only resets counters (04 §5).
 */
export type ConsumeResult = {
  allowed: boolean;
  /** Seconds until one more attempt fits in the window; 0 when allowed. */
  retryAfterSeconds: number;
};

export type AbuseStore = {
  /**
   * Sliding window: counts one attempt in `key` unless `limit` attempts already happened in the
   * last `windowSeconds`. A refused attempt is not counted, so waiting always helps.
   */
  consume(key: string, windowSeconds: number, limit: number): Promise<ConsumeResult>;
  /** Adds `member` to the set `key` and returns how many distinct members the last `windowSeconds` hold. */
  addDistinct(key: string, member: string, windowSeconds: number): Promise<number>;
  setFlag(key: string, ttlSeconds: number): Promise<void>;
  hasFlag(key: string): Promise<boolean>;
};

/** One process only: tests, development, and the fallback when the shared store is down. */
export class MemoryAbuseStore implements AbuseStore {
  readonly #windows = new Map<string, number[]>();
  readonly #distinct = new Map<string, Map<string, number>>();
  readonly #flags = new Map<string, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  consume(key: string, windowSeconds: number, limit: number): Promise<ConsumeResult> {
    const now = this.now();
    const window = windowSeconds * 1000;
    const hits = (this.#windows.get(key) ?? []).filter((at) => at > now - window);
    if (hits.length >= limit) {
      this.#windows.set(key, hits);
      const oldest = hits[0] ?? now;
      return Promise.resolve({
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + window - now) / 1000)),
      });
    }
    hits.push(now);
    this.#windows.set(key, hits);
    return Promise.resolve({ allowed: true, retryAfterSeconds: 0 });
  }

  addDistinct(key: string, member: string, windowSeconds: number): Promise<number> {
    const now = this.now();
    const members = this.#distinct.get(key) ?? new Map<string, number>();
    members.set(member, now);
    for (const [seen, at] of members) if (at <= now - windowSeconds * 1000) members.delete(seen);
    this.#distinct.set(key, members);
    return Promise.resolve(members.size);
  }

  setFlag(key: string, ttlSeconds: number): Promise<void> {
    this.#flags.set(key, this.now() + ttlSeconds * 1000);
    return Promise.resolve();
  }

  hasFlag(key: string): Promise<boolean> {
    const until = this.#flags.get(key);
    return Promise.resolve(until !== undefined && until > this.now());
  }
}

/**
 * Non-functional rule of F01 §14: when the shared store fails, sign-in does not stop (fail open),
 * but this process applies half of every limit on its own counters, and an IP it knows to be in
 * challenge mode stays in it. Calls `onFailure` so the error is logged and counted.
 */
export class ResilientAbuseStore implements AbuseStore {
  readonly #local: MemoryAbuseStore;

  constructor(
    private readonly primary: AbuseStore,
    private readonly onFailure: (error: unknown) => void = () => undefined,
    now: () => number = () => Date.now(),
  ) {
    this.#local = new MemoryAbuseStore(now);
  }

  async consume(key: string, windowSeconds: number, limit: number): Promise<ConsumeResult> {
    try {
      return await this.primary.consume(key, windowSeconds, limit);
    } catch (error) {
      this.onFailure(error);
      return this.#local.consume(key, windowSeconds, Math.max(1, Math.floor(limit / 2)));
    }
  }

  async addDistinct(key: string, member: string, windowSeconds: number): Promise<number> {
    try {
      return await this.primary.addDistinct(key, member, windowSeconds);
    } catch (error) {
      this.onFailure(error);
      return this.#local.addDistinct(key, member, windowSeconds);
    }
  }

  async setFlag(key: string, ttlSeconds: number): Promise<void> {
    await this.#local.setFlag(key, ttlSeconds);
    try {
      await this.primary.setFlag(key, ttlSeconds);
    } catch (error) {
      this.onFailure(error);
    }
  }

  async hasFlag(key: string): Promise<boolean> {
    if (await this.#local.hasFlag(key)) return true;
    try {
      return await this.primary.hasFlag(key);
    } catch (error) {
      this.onFailure(error);
      return false;
    }
  }
}
