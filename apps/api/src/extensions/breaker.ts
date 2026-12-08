/**
 * The circuit breaker of a sync endpoint (F04 §7.6). Closed: calls go out; at least 5 failures
 * that are at least half of the outcomes of the last 60 s open it. Open: calls fail fast without
 * a request. After 30 s (doubling on every reopen, at most 5 min) one probe call is let through
 * (half open): success closes the breaker, failure opens it again. `reset` is the manual close
 * (`app.reenable_sync`).
 *
 * The state lives in this process: every API instance learns an endpoint's health on its own,
 * which bounds the extra calls a failing app gets to a few per instance. The transitions are also
 * written to `webhook_endpoint.circuit_state` for the dashboard and app health (F04.22).
 */

export type CircuitState = 'closed' | 'open' | 'half_open';

export const BREAKER_WINDOW_MS = 60_000;
export const BREAKER_MIN_FAILURES = 5;
export const BREAKER_FAILURE_RATIO = 0.5;
export const BREAKER_COOLDOWN_MS = 30_000;
export const BREAKER_MAX_COOLDOWN_MS = 5 * 60_000;

type Entry = {
  state: CircuitState;
  /** Outcomes in the rolling window: time and success. */
  outcomes: { at: number; ok: boolean }[];
  openedAt: number;
  /** Consecutive opens without a close in between: the cooldown doubles with each. */
  opens: number;
  probing: boolean;
};

export type Transition = { from: CircuitState; to: CircuitState; at: Date };

export class CircuitBreakers {
  readonly #entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  #entry(endpointId: string): Entry {
    let entry = this.#entries.get(endpointId);
    if (!entry) {
      entry = { state: 'closed', outcomes: [], openedAt: 0, opens: 0, probing: false };
      this.#entries.set(endpointId, entry);
    }
    return entry;
  }

  cooldownMs(opens: number): number {
    return Math.min(BREAKER_COOLDOWN_MS * 2 ** Math.max(0, opens - 1), BREAKER_MAX_COOLDOWN_MS);
  }

  state(endpointId: string): CircuitState {
    return this.#entries.get(endpointId)?.state ?? 'closed';
  }

  /**
   * Whether a call may go out now. An open breaker past its cooldown turns half open and lets
   * exactly one probe through; the transition is returned so the caller can record it.
   */
  admit(endpointId: string): { allowed: boolean; transition: Transition | null } {
    const entry = this.#entry(endpointId);
    const now = this.now();
    if (entry.state === 'closed') return { allowed: true, transition: null };
    if (entry.state === 'open' && now - entry.openedAt >= this.cooldownMs(entry.opens)) {
      entry.state = 'half_open';
      entry.probing = true;
      return { allowed: true, transition: { from: 'open', to: 'half_open', at: new Date(now) } };
    }
    if (entry.state === 'half_open' && !entry.probing) {
      entry.probing = true;
      return { allowed: true, transition: null };
    }
    return { allowed: false, transition: null };
  }

  /** Records the outcome of a call that went out; returns the transition it caused, if any. */
  record(endpointId: string, ok: boolean): Transition | null {
    const entry = this.#entry(endpointId);
    const now = this.now();
    if (entry.state === 'half_open') {
      entry.probing = false;
      if (ok) {
        entry.state = 'closed';
        entry.outcomes = [];
        entry.opens = 0;
        return { from: 'half_open', to: 'closed', at: new Date(now) };
      }
      return this.#open(entry, now, 'half_open');
    }
    if (entry.state === 'open') return null;
    entry.outcomes.push({ at: now, ok });
    entry.outcomes = entry.outcomes.filter((outcome) => now - outcome.at < BREAKER_WINDOW_MS);
    const failures = entry.outcomes.filter((outcome) => !outcome.ok).length;
    if (
      failures >= BREAKER_MIN_FAILURES &&
      failures / entry.outcomes.length >= BREAKER_FAILURE_RATIO
    ) {
      return this.#open(entry, now, 'closed');
    }
    return null;
  }

  #open(entry: Entry, now: number, from: CircuitState): Transition {
    entry.state = 'open';
    entry.openedAt = now;
    entry.opens += 1;
    entry.outcomes = [];
    return { from, to: 'open', at: new Date(now) };
  }

  /** The manual reset (`app.reenable_sync`): closed, history forgotten. */
  reset(endpointId: string): void {
    this.#entries.delete(endpointId);
  }
}
