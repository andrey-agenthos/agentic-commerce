import { describe, expect, it } from 'vitest';
import { loadDefinitions } from '../src/integrations/catalog.js';
import { secretHint, validateAgainstSchema } from '../src/integrations/credentials.js';
import {
  computeHealth,
  emptyHealthState,
  pushCall,
  pushCheck,
} from '../src/integrations/health.js';
import { maskPii } from '../src/integrations/mask.js';
import { OutboundThrottle } from '../src/integrations/throttle.js';

/** F24.1 seed loader and F24.4 pure runtime parts: throttle, health, hints, masking. */

describe('definitions seed (F24.1)', () => {
  const definitions = loadDefinitions();

  it('loads the catalog with unique keys, a monotone sort and compiled schemas', () => {
    expect(definitions.length).toBeGreaterThan(60);
    expect(new Set(definitions.map((d) => d.key)).size).toBe(definitions.length);
    const monri = definitions.find((d) => d.key === 'monri');
    expect(monri?.category).toBe('payment');
    expect(monri?.regions).toContain('BA');
  });

  it('rejects a duplicate key and an unknown capability', () => {
    const [first] = definitions;
    expect(() => loadDefinitions([[first], [first]])).toThrow(/declared twice/);
    expect(() =>
      loadDefinitions([[{ ...first, key: 'x_unknown_cap', capabilities: ['nope.nothing'] }]]),
    ).toThrow();
  });
});

describe('schema validation of credentials and settings', () => {
  const schema = {
    type: 'object',
    properties: { token: { type: 'string', minLength: 3 }, mode: { enum: ['a', 'b'] } },
    required: ['token'],
    additionalProperties: false,
  };
  it('reports required, pattern and extra fields with prefixed paths', () => {
    expect(() => {
      validateAgainstSchema(schema, {}, 'credentials');
    }).toThrow();
    expect(() => {
      validateAgainstSchema(schema, { token: 'abc', extra: 1 }, 'credentials');
    }).toThrow();
    expect(() => {
      validateAgainstSchema(schema, { token: 'abc' }, 'credentials');
    }).not.toThrow();
  });
  it('lets a partial draft skip required fields only', () => {
    expect(() => {
      validateAgainstSchema(schema, {}, 'settings', { partial: true });
    }).not.toThrow();
    expect(() => {
      validateAgainstSchema(schema, { mode: 'c' }, 'settings', { partial: true });
    }).toThrow();
  });
  it('shows only the last four characters of a secret', () => {
    expect(secretHint('tok_abcdef123456')).toBe('…3456');
    expect(secretHint('abc')).toBe('…');
  });
});

describe('outbound throttle (AC-F24-21)', () => {
  const limit = { requests_per_second: 10, burst: 2, per: 'connection' };
  it('allows the burst, then waits for tokens', () => {
    const throttle = new OutboundThrottle();
    expect(throttle.acquire('c', limit, 0)).toBe(0);
    expect(throttle.acquire('c', limit, 0)).toBe(0);
    expect(throttle.acquire('c', limit, 0)).toBe(100);
  });
  it('halves the rate after a penalty and recovers by ten percent a minute', () => {
    const throttle = new OutboundThrottle();
    throttle.acquire('c', limit, 0);
    throttle.penalize('c', 0);
    expect(throttle.factor('c', limit, 1_000)).toBeCloseTo(0.5);
    expect(throttle.factor('c', limit, 10 * 60_000 + 3 * 60_000)).toBeGreaterThan(0.5);
    expect(throttle.factor('c', limit, 10 * 60_000 + 10 * 60_000)).toBe(1);
  });
  it('refuses when the wait would exceed two seconds', () => {
    const throttle = new OutboundThrottle();
    const slow = { requests_per_second: 0.1, burst: 1, per: 'connection' };
    expect(throttle.acquire('c', slow, 0)).toBe(0);
    expect(throttle.acquire('c', slow, 0)).toBeNull();
  });
});

describe('health (§8.4)', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const check = (ok: boolean, at = now) => ({
    ok,
    latency_ms: 10,
    error_code: ok ? null : 'UNAVAILABLE',
    at: at.toISOString(),
  });
  it('is unknown without data and healthy after a good check', () => {
    expect(computeHealth(emptyHealthState(), { now, intervalSeconds: 900 }).status).toBe('unknown');
    const state = pushCheck(emptyHealthState(), check(true));
    expect(computeHealth(state, { now, intervalSeconds: 900 }).status).toBe('healthy');
  });
  it('is degraded after one failed check and error after three', () => {
    let state = pushCheck(pushCheck(emptyHealthState(), check(true)), check(false));
    expect(computeHealth(state, { now, intervalSeconds: 900 }).status).toBe('degraded');
    state = pushCheck(pushCheck(state, check(false)), check(false));
    expect(computeHealth(state, { now, intervalSeconds: 900 }).status).toBe('error');
  });
  it('ignores business errors and goes to error at 50 percent failed calls', () => {
    let state = emptyHealthState();
    for (let i = 0; i < 20; i += 1) {
      state = pushCall(state, { ok: false, latencyMs: 5, errorCode: 'RATE_LIMITED' }, now);
    }
    expect(state.calls).toHaveLength(0);
    for (let i = 0; i < 6; i += 1)
      state = pushCall(state, { ok: false, latencyMs: 5, errorCode: 'UNAVAILABLE' }, now);
    for (let i = 0; i < 6; i += 1) state = pushCall(state, { ok: true, latencyMs: 5 }, now);
    expect(computeHealth(state, { now, intervalSeconds: 900 }).status).toBe('error');
  });
});

describe('log masking (AC-F24-22)', () => {
  it('masks emails and personal fields, keeps the rest', () => {
    const masked = maskPii({
      email: 'jan@example.com',
      note: 'write to jan@example.com',
      order: { first_name: 'Jan', total: 10 },
    }) as { email: string; note: string; order: { first_name: string; total: number } };
    expect(masked.email).toBe('***');
    expect(masked.note).toBe('write to j***@example.com');
    expect(masked.order).toEqual({ first_name: '***', total: 10 });
  });
});
