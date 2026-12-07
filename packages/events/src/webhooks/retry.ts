/** F04 §8.12: delay before attempt n+1, after attempt n. */
export const RETRY_DELAYS_MS = [
  60_000, // after attempt 1
  5 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
  6 * 3_600_000,
  15 * 3_600_000, // after attempt 6
] as const;
export const MAX_ATTEMPTS = 7;
export const HELD_WHILE_PAUSED_MS = 72 * 3_600_000;

/**
 * The delay before the next attempt, ±20 % jitter; null after the last attempt. A `Retry-After`
 * of a 429 (seconds) replaces the schedule, clamped to 1 s – 1 h.
 */
export function nextDelayMs(
  attempt: number,
  random: () => number = Math.random,
  retryAfterSeconds?: number,
): number | null {
  if (attempt >= MAX_ATTEMPTS) return null;
  if (retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds)) {
    return Math.min(Math.max(retryAfterSeconds * 1000, 1000), 3_600_000);
  }
  const base = RETRY_DELAYS_MS[attempt - 1] as number;
  return Math.round(base * (0.8 + random() * 0.4));
}
