import { BUSINESS_ADAPTER_ERRORS, type HealthStatus } from '@commerce/contracts';

// F24 §8.4: health from the last health checks and the call outcomes of the last 15 minutes.

export type HealthSample = {
  ok: boolean;
  latency_ms: number;
  error_code: string | null;
  at: string;
};
/** One minute of call outcomes: counts and latencies of provider-health-relevant calls. */
export type CallBucket = { minute: number; ok: number; failed: number; latencies: number[] };
export type HealthState = {
  checks: HealthSample[];
  calls: CallBucket[];
  /** AUTH_FAILED calls since the last success (BR-F24-25). */
  auth_failures?: number;
};

export const CHECK_WINDOW = 10;
export const CALL_WINDOW_MINUTES = 15;
const MAX_LATENCIES_PER_BUCKET = 50;

export function emptyHealthState(): HealthState {
  return { checks: [], calls: [] };
}

export function readHealthState(raw: Record<string, unknown>): HealthState {
  const checks = Array.isArray(raw['checks']) ? (raw['checks'] as HealthSample[]) : [];
  const calls = Array.isArray(raw['calls']) ? (raw['calls'] as CallBucket[]) : [];
  const auth = typeof raw['auth_failures'] === 'number' ? raw['auth_failures'] : 0;
  return { checks, calls, auth_failures: auth };
}

export function pushCheck(state: HealthState, sample: HealthSample): HealthState {
  return { ...state, checks: [...state.checks, sample].slice(-CHECK_WINDOW) };
}

/**
 * Records one call. Business errors (`RATE_LIMITED`, `INVALID_REQUEST`, `NOT_FOUND`, `DECLINED`, …)
 * say nothing about the provider's health and are left out (§8.4).
 */
export function pushCall(
  state: HealthState,
  outcome: { ok: boolean; latencyMs: number; errorCode?: string | null },
  now: Date,
): HealthState {
  if (!outcome.ok && outcome.errorCode && BUSINESS_ADAPTER_ERRORS.has(outcome.errorCode)) {
    return state;
  }
  const minute = Math.floor(now.getTime() / 60_000);
  const cutoff = minute - CALL_WINDOW_MINUTES;
  const calls = state.calls.filter((bucket) => bucket.minute > cutoff);
  let bucket = calls.find((entry) => entry.minute === minute);
  if (!bucket) {
    bucket = { minute, ok: 0, failed: 0, latencies: [] };
    calls.push(bucket);
  }
  if (outcome.ok) bucket.ok += 1;
  else bucket.failed += 1;
  if (bucket.latencies.length < MAX_LATENCIES_PER_BUCKET) bucket.latencies.push(outcome.latencyMs);
  return { ...state, calls };
}

function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
}

export type HealthVerdict = { status: HealthStatus; message: string | null };

/**
 * `compute_health` of §8.4. Only an active connection has a health; any other status is `error`
 * in the pseudocode, but the stored value then stays what it was (health is orthogonal, §7.1),
 * so callers use this for active connections only.
 */
export function computeHealth(
  state: HealthState,
  options: { now: Date; intervalSeconds: number },
): HealthVerdict {
  const minute = Math.floor(options.now.getTime() / 60_000);
  const recent = state.calls.filter((bucket) => bucket.minute > minute - CALL_WINDOW_MINUTES);
  const okCalls = recent.reduce((sum, bucket) => sum + bucket.ok, 0);
  const failedCalls = recent.reduce((sum, bucket) => sum + bucket.failed, 0);
  const total = okCalls + failedCalls;
  const ratio = total === 0 ? 0 : failedCalls / total;
  const latency = p95(recent.flatMap((bucket) => bucket.latencies));

  const lastThree = state.checks.slice(-3);
  if (lastThree.length === 3 && lastThree.every((check) => !check.ok)) {
    return { status: 'error', message: 'The last 3 health checks failed.' };
  }
  if (total >= 10 && ratio >= 0.5) {
    return {
      status: 'error',
      message: `${String(Math.round(ratio * 100))}% of recent calls failed.`,
    };
  }
  const last = state.checks.at(-1);
  if (last && !last.ok) {
    return {
      status: 'degraded',
      message: `The last health check failed (${last.error_code ?? 'error'}).`,
    };
  }
  if (total >= 10 && ratio >= 0.1) {
    return {
      status: 'degraded',
      message: `${String(Math.round(ratio * 100))}% of recent calls failed.`,
    };
  }
  if (latency > 5000) {
    return { status: 'degraded', message: 'Calls are slow (p95 above 5 s).' };
  }
  const horizon = options.now.getTime() - options.intervalSeconds * 3 * 1000;
  const recentOk =
    state.checks.some((check) => check.ok && new Date(check.at).getTime() >= horizon) ||
    okCalls > 0;
  return recentOk ? { status: 'healthy', message: null } : { status: 'unknown', message: null };
}
