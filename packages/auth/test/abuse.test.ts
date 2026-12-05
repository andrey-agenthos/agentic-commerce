import { describe, expect, it, vi } from 'vitest';
import {
  HibpBreachChecker,
  lockMinutesFor,
  MemoryAbuseStore,
  ResilientAbuseStore,
  TurnstileCaptchaVerifier,
  type AbuseStore,
} from '../src/index.js';

describe('MemoryAbuseStore sliding window', () => {
  it('refuses the attempt after the limit, reports when one fits again, and does not count refusals', async () => {
    let now = 1_000_000;
    const store = new MemoryAbuseStore(() => now);
    for (let i = 0; i < 3; i++) {
      expect((await store.consume('k', 60, 3)).allowed).toBe(true);
      now += 10_000;
    }
    const refused = await store.consume('k', 60, 3);
    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 30 });
    now += 30_000;
    expect((await store.consume('k', 60, 3)).allowed).toBe(true);
    // The refused attempt above left no trace: only the three accepted ones count.
    expect((await store.consume('k', 60, 3)).allowed).toBe(false);
  });

  it('counts distinct members inside the window only', async () => {
    let now = 0;
    const store = new MemoryAbuseStore(() => now);
    await store.addDistinct('d', 'a', 600);
    await store.addDistinct('d', 'a', 600);
    expect(await store.addDistinct('d', 'b', 600)).toBe(2);
    now += 601_000;
    expect(await store.addDistinct('d', 'c', 600)).toBe(1);
  });

  it('expires flags', async () => {
    let now = 0;
    const store = new MemoryAbuseStore(() => now);
    await store.setFlag('f', 3600);
    expect(await store.hasFlag('f')).toBe(true);
    now += 3_601_000;
    expect(await store.hasFlag('f')).toBe(false);
  });
});

describe('ResilientAbuseStore (F01 §14)', () => {
  const broken: AbuseStore = {
    consume: () => Promise.reject(new Error('down')),
    addDistinct: () => Promise.reject(new Error('down')),
    setFlag: () => Promise.reject(new Error('down')),
    hasFlag: () => Promise.reject(new Error('down')),
  };

  it('fails open with half of every limit on its own counters, and reports the failure', async () => {
    const onFailure = vi.fn();
    const store = new ResilientAbuseStore(broken, onFailure);
    expect((await store.consume('k', 60, 4)).allowed).toBe(true);
    expect((await store.consume('k', 60, 4)).allowed).toBe(true);
    expect((await store.consume('k', 60, 4)).allowed).toBe(false);
    expect(onFailure).toHaveBeenCalled();
  });

  it('keeps an IP it flagged in challenge mode while the shared store is down', async () => {
    const store = new ResilientAbuseStore(broken);
    await store.setFlag('challenge:1.2.3.4', 3600);
    expect(await store.hasFlag('challenge:1.2.3.4')).toBe(true);
    expect(await store.hasFlag('challenge:5.6.7.8')).toBe(false);
  });
});

describe('lockout tiers (BR-F01-22)', () => {
  it('maps consecutive failures to minutes', () => {
    expect([1, 4, 5, 9, 10, 14, 15, 19, 20, 50].map(lockMinutesFor)).toEqual([
      0, 0, 1, 1, 5, 5, 30, 30, 1440, 1440,
    ]);
  });
});

describe('HibpBreachChecker (F01 §8.4)', () => {
  // SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
  const SUFFIX = '1E4C9B93F3F0682250B6CF8331B7EE68FD8';
  const range = (lines: string[]): typeof fetch =>
    vi.fn(() => Promise.resolve(new Response(lines.join('\r\n'), { status: 200 })));

  it('sends only the five-character prefix, asks for padding and finds the suffix', async () => {
    const fetchImpl = range([`0018A45C4D1DEF81644B54AB7F969B88D65:0`, `${SUFFIX}:10437277`]);
    const checker = new HibpBreachChecker(fetchImpl);
    expect(await checker.check('password')).toEqual({ breached: true, count: 10_437_277 });
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] ?? [];
    expect(url).toBe('https://api.pwnedpasswords.com/range/5BAA6');
    expect(url).not.toContain(SUFFIX);
    expect((init?.headers as Record<string, string>)['Add-Padding']).toBe('true');
  });

  it('ignores padding rows with a zero count', async () => {
    const checker = new HibpBreachChecker(range([`${SUFFIX}:0`]));
    expect(await checker.check('password')).toEqual({ breached: false });
  });

  it('caches a prefix for 24 hours', async () => {
    let now = 0;
    const fetchImpl = range([`${SUFFIX}:5`]);
    const checker = new HibpBreachChecker(fetchImpl, () => now);
    await checker.check('password');
    await checker.check('password');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 25 * 3600 * 1000;
    await checker.check('password');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('answers unknown, never an error, when the corpus is unreachable (BR-F01-12)', async () => {
    const down = vi.fn(() => Promise.reject(new Error('timeout')));
    expect(await new HibpBreachChecker(down).check('password')).toBe('unknown');
    const bad = vi.fn(() => Promise.resolve(new Response('', { status: 503 })));
    expect(await new HibpBreachChecker(bad).check('password')).toBe('unknown');
  });
});

describe('TurnstileCaptchaVerifier', () => {
  it('accepts only a success answer and refuses on any failure', async () => {
    const ok = vi.fn(() => Promise.resolve(Response.json({ success: true })));
    expect(await new TurnstileCaptchaVerifier('s', ok).verify('t', '1.1.1.1')).toBe(true);
    const no = vi.fn(() => Promise.resolve(Response.json({ success: false })));
    expect(await new TurnstileCaptchaVerifier('s', no).verify('t', '1.1.1.1')).toBe(false);
    const down = vi.fn(() => Promise.reject(new Error('down')));
    expect(await new TurnstileCaptchaVerifier('s', down).verify('t', '1.1.1.1')).toBe(false);
  });
});
