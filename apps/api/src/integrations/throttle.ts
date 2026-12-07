// F24 §8.1, §8.8: the outbound token bucket per connection (or account), with the temporary
// halving after `RATE_LIMITED` (AC-F24-21): rate × 0.5 for 10 minutes, then +10 % per minute.

export type RateLimit = { requests_per_second: number; burst: number; per: string };

type Bucket = {
  tokens: number;
  refilledAt: number;
  /** Multiplier of the configured rate, 1 when not penalized. */
  factor: number;
  penaltyUntil: number;
  recoveredAt: number;
};

const PENALTY_MS = 10 * 60_000;
const RECOVERY_STEP = 0.1;
const RECOVERY_EVERY_MS = 60_000;
export const MAX_THROTTLE_WAIT_MS = 2_000;

export class OutboundThrottle {
  readonly #buckets = new Map<string, Bucket>();

  #bucket(key: string, limit: RateLimit, now: number): Bucket {
    let bucket = this.#buckets.get(key);
    if (!bucket) {
      bucket = {
        tokens: limit.burst,
        refilledAt: now,
        factor: 1,
        penaltyUntil: 0,
        recoveredAt: 0,
      };
      this.#buckets.set(key, bucket);
    }
    if (bucket.factor < 1 && now >= bucket.penaltyUntil) {
      const steps = Math.floor(
        (now - Math.max(bucket.penaltyUntil, bucket.recoveredAt)) / RECOVERY_EVERY_MS,
      );
      if (steps > 0) {
        bucket.factor = Math.min(1, bucket.factor + steps * RECOVERY_STEP);
        bucket.recoveredAt = now;
      }
    }
    const rate = limit.requests_per_second * bucket.factor;
    bucket.tokens = Math.min(
      limit.burst,
      bucket.tokens + ((now - bucket.refilledAt) / 1000) * rate,
    );
    bucket.refilledAt = now;
    return bucket;
  }

  /**
   * Takes a token. Returns how long the caller must wait first (0 = go now), or `null` when the
   * wait would exceed `MAX_THROTTLE_WAIT_MS` (the caller answers `RATE_LIMITED`).
   */
  acquire(key: string, limit: RateLimit, now: number): number | null {
    const bucket = this.#bucket(key, limit, now);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return 0;
    }
    const rate = limit.requests_per_second * bucket.factor;
    const waitMs = Math.ceil(((1 - bucket.tokens) / rate) * 1000);
    if (waitMs > MAX_THROTTLE_WAIT_MS) return null;
    bucket.tokens -= 1;
    return waitMs;
  }

  /** The provider said `RATE_LIMITED`: halve the rate for 10 minutes. */
  penalize(key: string, now: number): void {
    const bucket = this.#buckets.get(key);
    if (!bucket) return;
    bucket.factor = bucket.factor * 0.5 < 0.05 ? 0.05 : bucket.factor * 0.5;
    bucket.penaltyUntil = now + PENALTY_MS;
    bucket.recoveredAt = now + PENALTY_MS;
  }

  /** The multiplier now in force (1 = full rate). */
  factor(key: string, limit: RateLimit, now: number): number {
    return this.#bucket(key, limit, now).factor;
  }
}
