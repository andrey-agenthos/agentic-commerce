import 'reflect-metadata';
import {
  createAuthRuntime,
  InMemoryDomainEvents,
  InMemoryMailer,
  MemoryAbuseStore,
  StaticBreachChecker,
  StaticCaptchaVerifier,
  type BreachChecker,
  type BreachResult,
} from '@commerce/auth';
import { closeDatabase, configureDatabase, db, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const PLATFORM = 'example.test';
const HOST = `api.${PLATFORM}`;
const ORIGIN = 'https://app.example.test';
const PASSWORD = 'violet-anchor-mosaic-7142';
const WRONG = 'not the password at all 123';

let database: TestDatabase;
let app: NestFastifyApplication;
let clock = Date.parse('2026-12-05T10:00:00Z');
const mailer = new InMemoryMailer();
const events = new InMemoryDomainEvents();

/** What the corpus says, switchable per test. */
class SwitchableBreachChecker implements BreachChecker {
  mode: 'static' | 'unknown' = 'static';
  readonly inner = new StaticBreachChecker(new Map([['correct-horse-battery-staple-9', 4321]]));
  check(password: string): Promise<BreachResult> {
    return this.mode === 'unknown' ? Promise.resolve('unknown') : this.inner.check(password);
  }
}
const breach = new SwitchableBreachChecker();

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const authRuntime = createAuthRuntime({
    secret: 's'.repeat(40),
    apiBaseUrl: `https://${HOST}`,
    dashboardBaseUrl: ORIGIN,
    secureCookies: false,
    allowedOrigins: [ORIGIN],
    mailer,
    events,
    abuseStore: new MemoryAbuseStore(() => clock),
    captcha: new StaticCaptchaVerifier(new Set(['good-captcha'])),
    breachChecker: breach,
    now: () => new Date(clock),
  });
  // The gateway's own request buckets (F04.7) are not under test here; they would answer first.
  const unlimited = {
    take: () =>
      Promise.resolve({ allowed: true, remaining: 1000, resetSeconds: 0, retryAfterSeconds: 0 }),
  };
  app = await createApp(
    { logLevel: 'silent', platformDomain: PLATFORM },
    { authRuntime, rateLimitStore: unlimited },
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 120_000);
afterAll(async () => {
  await app.close();
  await closeDatabase();
  await database.stop();
});

async function post(operation: string, payload: object, ip: string, cookie = '') {
  return app.inject({
    method: 'POST',
    url: `/org/api/auth/${operation}`,
    headers: { host: HOST, cookie },
    remoteAddress: ip,
    payload,
  });
}

const signUpBody = (email: string, password = PASSWORD) => ({
  email,
  password,
  full_name: 'Ana Petrović',
  accept_terms: true,
  terms_version: '2026-01',
});

/** Signs up and verifies, so the account is active and has a password. */
async function account(email: string, ip: string, password = PASSWORD): Promise<void> {
  expect((await post('sign-up', signUpBody(email, password), ip)).statusCode).toBe(200);
  const link = mailer.last('email_verification')?.params['verify_url'] ?? '';
  const token = new URL(link).searchParams.get('token');
  expect((await post('verify-email', { token }, ip)).statusCode).toBe(200);
}

async function userRow(email: string) {
  return runInScope({ kind: 'platform' }, async () => {
    const rows = await db.select().from(schema.userAccount);
    return rows.find((row) => row.email === email);
  });
}

async function securityEvents(type: string) {
  return runInScope({ kind: 'platform' }, async () => {
    const rows = await db.select().from(schema.securityEvent);
    return rows.filter((row) => row.type === type);
  });
}

const signIn = (email: string, password: string, ip: string, extra: object = {}) =>
  post('sign-in-password', { email, password, ...extra }, ip);

function codeOf(response: { json: () => unknown }): string | undefined {
  return (response.json() as { errors?: { code: string }[] }).errors?.[0]?.code;
}

describe('progressive lockout (BR-F01-22, AC-F01-06)', () => {
  const email = 'lock@example.com';
  const ip = '10.0.1.1';

  it('locks at the 5th failure, mails an unlock link, and refuses even the right password', async () => {
    await account(email, ip);
    for (let i = 0; i < 5; i++) {
      expect(codeOf(await signIn(email, WRONG, ip))).toBe('INVALID_CREDENTIALS');
    }
    const locked = mailer.last('account_locked');
    expect(locked?.to).toBe(email);
    expect(locked?.params['unlock_url']).toContain('/unlock?token=');

    const user = await userRow(email);
    expect(user?.failed_login_count).toBe(5);
    expect(user?.locked_until?.getTime()).toBe(clock + 60_000);

    // Within the minute the right password gets the very same answer as a wrong one (BR-F01-16).
    const refused = await signIn(email, PASSWORD, ip);
    expect(refused.statusCode).toBe(401);
    expect(codeOf(refused)).toBe('INVALID_CREDENTIALS');
    const refusals = (await securityEvents('login.failed')).filter(
      (row) => row.failure_code === 'ACCOUNT_LOCKED',
    );
    expect(refusals).toHaveLength(1);
    expect((await securityEvents('login.locked')).length).toBeGreaterThanOrEqual(1);
    expect(events.published.map((e) => e.type)).toContain('user.locked');
  });

  it('lets the right password in after the minute and resets the counter', async () => {
    clock += 61_000;
    const response = await signIn(email, PASSWORD, ip);
    expect(response.statusCode).toBe(200);
    const user = await userRow(email);
    expect(user?.failed_login_count).toBe(0);
    expect(user?.locked_until).toBeNull();
  });

  it('unlocks at once with the emailed link, once only', async () => {
    const other = 'unlock@example.com';
    await account(other, ip);
    for (let i = 0; i < 5; i++) await signIn(other, WRONG, ip);
    expect((await signIn(other, PASSWORD, ip)).statusCode).toBe(401);

    const token = new URL(
      mailer.last('account_locked')?.params['unlock_url'] ?? '',
    ).searchParams.get('token');
    const unlocked = await post('unlock', { token }, ip);
    expect(unlocked.statusCode).toBe(200);
    expect(unlocked.json()).toEqual({ ok: true });
    expect((await signIn(other, PASSWORD, ip)).statusCode).toBe(200);
    expect((await securityEvents('login.unlocked')).length).toBeGreaterThanOrEqual(1);
    expect(events.published.map((e) => e.type)).toContain('user.unlocked');

    const replay = await post('unlock', { token }, ip);
    expect(codeOf(replay)).toBe('TOKEN_INVALID');
  });

  it('refuses an expired unlock link', async () => {
    const other = 'expired@example.com';
    await account(other, ip);
    for (let i = 0; i < 5; i++) await signIn(other, WRONG, ip);
    const token = new URL(
      mailer.last('account_locked')?.params['unlock_url'] ?? '',
    ).searchParams.get('token');
    clock += 25 * 3600 * 1000;
    expect(codeOf(await post('unlock', { token }, ip))).toBe('TOKEN_EXPIRED');
  });

  it('keeps counting through the tiers: the 10th failure locks for 5 minutes', async () => {
    const other = 'tiers@example.com';
    await account(other, ip);
    // Each failure from the 5th on renews the lock, so the next one has to wait for it to end.
    for (let i = 0; i < 10; i++) {
      await signIn(other, WRONG, ip);
      if (i >= 4 && i < 9) clock += 61_000;
    }
    const user = await userRow(other);
    expect(user?.failed_login_count).toBe(10);
    expect(user?.locked_until?.getTime()).toBe(clock + 5 * 60_000);
    // Emails go out at 5, 15 and 20 only.
    expect(
      mailer.sent.filter((m) => m.template === 'account_locked' && m.to === other),
    ).toHaveLength(1);
  });

  it('emits sign_in_failed at most once a minute per user', async () => {
    const other = 'throttle@example.com';
    await account(other, ip);
    const before = events.published.filter((e) => e.type === 'user.sign_in_failed').length;
    for (let i = 0; i < 3; i++) await signIn(other, WRONG, ip);
    expect(events.published.filter((e) => e.type === 'user.sign_in_failed').length).toBe(
      before + 1,
    );
    clock += 61_000;
    await signIn(other, WRONG, ip);
    expect(events.published.filter((e) => e.type === 'user.sign_in_failed').length).toBe(
      before + 2,
    );
  });
});

describe('rate limits (BR-F01-21)', () => {
  it('limits sign-in attempts per email, existing or not: 10 in 15 minutes', async () => {
    const ip = '10.0.2.1';
    for (let i = 0; i < 10; i++) {
      expect((await signIn('ghost@example.com', WRONG, ip)).statusCode).toBe(401);
    }
    const limited = await signIn('ghost@example.com', WRONG, ip);
    expect(limited.statusCode).toBe(429);
    expect(codeOf(limited)).toBe('RATE_LIMITED');
    const body = limited.json<{ errors: { details: { retry_after_seconds: number } }[] }>();
    expect(body.errors[0]?.details.retry_after_seconds).toBeGreaterThan(0);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

    // The same address in another case or with spaces shares the bucket; the window then slides.
    expect((await signIn(' GHOST@example.com ', WRONG, ip)).statusCode).toBe(429);
    clock += 15 * 60_000 + 1000;
    expect((await signIn('ghost@example.com', WRONG, ip)).statusCode).toBe(401);
  });

  it('limits sign-in attempts per IP: 30 in 5 minutes', async () => {
    const ip = '10.0.2.2';
    for (let i = 0; i < 30; i++) {
      expect((await signIn(`ip-${i}@example.com`, WRONG, ip)).statusCode).toBe(401);
    }
    expect((await signIn('ip-31@example.com', WRONG, ip)).statusCode).toBe(429);
    // Another IP is not affected.
    expect((await signIn('ip-31@example.com', WRONG, '10.0.2.3')).statusCode).toBe(401);
    clock += 5 * 60_000 + 1000;
  });

  it('limits verification emails per address: 3 in 15 minutes', async () => {
    const ip = '10.0.2.4';
    for (let i = 0; i < 3; i++) {
      expect(
        (await post('resend-verification', { email: 'mail@example.com' }, ip)).statusCode,
      ).toBe(200);
    }
    const limited = await post('resend-verification', { email: 'mail@example.com' }, ip);
    expect(codeOf(limited)).toBe('RATE_LIMITED');
    clock += 15 * 60_000 + 1000;
    expect((await post('resend-verification', { email: 'mail@example.com' }, ip)).statusCode).toBe(
      200,
    );
  });

  it('limits sign-ups per IP: 10 in an hour', async () => {
    const ip = '10.0.2.5';
    for (let i = 0; i < 10; i++) {
      expect((await post('sign-up', signUpBody(`new-${i}@example.com`), ip)).statusCode).toBe(200);
    }
    expect(codeOf(await post('sign-up', signUpBody('new-11@example.com'), ip))).toBe(
      'RATE_LIMITED',
    );
    clock += 3600_000 + 1000;
  });
});

describe('credential-stuffing challenge (BR-F01-23, AC-F01-50)', () => {
  it('puts an IP in challenge mode after 50 distinct failing emails and accepts a valid CAPTCHA token', async () => {
    const ip = '10.0.3.1';
    // The per-IP limit allows 30 per 5 minutes, so 51 distinct failures take two windows; the
    // 51st is the one that exceeds 50 and starts challenge mode.
    for (let i = 0; i < 51; i++) {
      if (i === 30) clock += 5 * 60_000 + 1000;
      expect((await signIn(`stuff-${i}@example.com`, WRONG, ip)).statusCode).toBe(401);
    }
    expect((await securityEvents('login.suspicious')).length).toBe(1);

    const blocked = await signIn('stuff-new@example.com', WRONG, ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({
      errors: [{ code: 'RATE_LIMITED', details: { challenge_required: true } }],
    });
    const badToken = await signIn('stuff-new@example.com', WRONG, ip, { captcha_token: 'nope' });
    expect(codeOf(badToken)).toBe('RATE_LIMITED');

    const challenged = await signIn('stuff-new@example.com', WRONG, ip, {
      captcha_token: 'good-captcha',
    });
    expect(challenged.statusCode).toBe(401);
    // Sign-up is behind the same gate.
    const signUp = await post('sign-up', signUpBody('stuffed@example.com'), ip);
    expect(signUp.statusCode).toBe(429);

    // Another IP is untouched; an hour later this one is free again.
    expect((await signIn('stuff-new@example.com', WRONG, '10.0.3.2')).statusCode).toBe(401);
    clock += 3600_000 + 1000;
    expect((await signIn('stuff-new@example.com', WRONG, ip)).statusCode).toBe(401);
  }, 90_000);
});

describe('timing equalization (BR-F01-16, AC-F01-07)', () => {
  it('answers an unknown email like a wrong password, in the same time', async () => {
    // Nine interleaved pairs, alternating which side goes first, compared by the median of the
    // per-pair differences: one slow request (other test files load the CPU) cannot decide it.
    // Three accounts take three wrong passwords each, so none reaches the 5-failure lockout tier.
    const accounts = ['timing-0@example.com', 'timing-1@example.com', 'timing-2@example.com'];
    for (const [n, email] of accounts.entries()) await account(email, `10.0.4.${n + 1}`);
    const sample = async (address: string, ip: string) => {
      const started = performance.now();
      const response = await signIn(address, WRONG, ip);
      return {
        ms: performance.now() - started,
        body: response.json<unknown>(),
        status: response.statusCode,
      };
    };
    const differences: number[] = [];
    let lastWrong;
    let lastUnknown;
    for (let i = 0; i < 9; i++) {
      const wrong = () => sample(accounts[i % 3] as string, `10.0.4.${10 + i}`);
      const unknown = () => sample(`nobody-${i}@example.com`, `10.0.4.${30 + i}`);
      if (i % 2 === 0) {
        lastWrong = await wrong();
        lastUnknown = await unknown();
      } else {
        lastUnknown = await unknown();
        lastWrong = await wrong();
      }
      differences.push(lastWrong.ms - lastUnknown.ms);
    }
    const median = [...differences].sort((a, b) => a - b)[4] ?? 0;
    expect(Math.abs(median)).toBeLessThan(50);
    expect(lastWrong?.status).toBe(lastUnknown?.status);
    expect(lastWrong?.body).toMatchObject({ errors: [{ code: 'INVALID_CREDENTIALS' }] });
    expect(lastUnknown?.body).toMatchObject({ errors: [{ code: 'INVALID_CREDENTIALS' }] });
  }, 60_000);
});

describe('breached passwords (BR-F01-10, BR-F01-12, §8.4, AC-F01-03)', () => {
  const ip = '10.0.5.1';
  const breached = 'correct-horse-battery-staple-9';

  it('refuses a breached password at sign-up with the count', async () => {
    breach.mode = 'static';
    const response = await post('sign-up', signUpBody('pwned@example.com', breached), ip);
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      errors: [{ code: 'PASSWORD_BREACHED', field: 'password', details: { breach_count: 4321 } }],
    });
    expect(await userRow('pwned@example.com')).toBeUndefined();
  });

  it('fails open when the corpus is down, then flags the account at the next sign-in', async () => {
    const email = 'failopen@example.com';
    breach.mode = 'unknown';
    await account(email, ip, breached);
    expect((await userRow(email))?.password_breach_checked_at).toBeNull();

    breach.mode = 'static';
    const response = await signIn(email, breached, ip);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'password_change_required' });
    const user = await userRow(email);
    expect(user?.must_change_password).toBe(true);
    expect(user?.password_breach_checked_at).not.toBeNull();
    expect((await securityEvents('password.breached_detected')).length).toBe(1);
    expect(mailer.last('password_breached')?.to).toBe(email);
  });

  it('does not ask the corpus again within 30 days, and a clean password stays signed_in', async () => {
    const email = 'clean@example.com';
    breach.mode = 'static';
    await account(email, ip);
    const checked = (await userRow(email))?.password_breach_checked_at;
    expect(checked).not.toBeNull();
    breach.mode = 'unknown';
    const response = await signIn(email, PASSWORD, ip);
    expect(response.json()).toMatchObject({ status: 'signed_in' });
    // A recheck after 30 days that cannot reach the corpus changes nothing.
    clock += 31 * 86_400_000;
    expect((await signIn(email, PASSWORD, ip)).json()).toMatchObject({ status: 'signed_in' });
  });
});
