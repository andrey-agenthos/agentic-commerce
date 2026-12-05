/** Same tool and arguments failing this many times within the window is a loop (E-19). */
export const REPEATED_FAILURE_LIMIT = 5;
export const REPEATED_FAILURE_WINDOW_MS = 60_000;

/**
 * Per session: remembers failed calls by (tool, arguments hash) and refuses the next identical
 * one once it has failed `REPEATED_FAILURE_LIMIT` times in the last 60 s, so a looping agent
 * stops hitting the same wall (F04 §E-19).
 */
export class RepeatedFailureGuard {
  readonly #failures = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Seconds until the oldest counted failure leaves the window, or null when the call may run. */
  blockedFor(key: string): number | null {
    const recent = this.recent(key);
    if (recent.length < REPEATED_FAILURE_LIMIT) return null;
    const oldest = recent[0] as number;
    return Math.max(1, Math.ceil((oldest + REPEATED_FAILURE_WINDOW_MS - this.now()) / 1000));
  }

  failed(key: string): void {
    this.#failures.set(key, [...this.recent(key), this.now()]);
  }

  succeeded(key: string): void {
    this.#failures.delete(key);
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - REPEATED_FAILURE_WINDOW_MS;
    const kept = (this.#failures.get(key) ?? []).filter((at) => at > cutoff);
    if (kept.length === 0) this.#failures.delete(key);
    else this.#failures.set(key, kept);
    return kept;
  }
}
