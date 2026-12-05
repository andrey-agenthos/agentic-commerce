import 'reflect-metadata';
import {
  createAuthRuntime,
  InMemoryDomainEvents,
  InMemoryMailer,
  MemoryAbuseStore,
  StaticBreachChecker,
  type EmailMessage,
} from '@commerce/auth';
import { closeDatabase, configureDatabase, db, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const PLATFORM = 'example.test';
const HOST = `api.${PLATFORM}`;
const ORIGIN = 'https://app.example.test';
const PASSWORD = 'violet-anchor-mosaic-7142';
const NEW_PASSWORD = 'lantern-orbit-saffron-5530';
const BREACHED = 'correct-horse-battery-staple-9';

let database: TestDatabase;
let app: NestFastifyApplication;
let clock = Date.parse('2026-12-05T10:00:00Z');
let ipCounter = 0;
const mailer = new InMemoryMailer();
const events = new InMemoryDomainEvents();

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
    breachChecker: new StaticBreachChecker(new Map([[BREACHED, 99]])),
    now: () => new Date(clock),
  });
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
// Every test starts after the rate-limit windows of the one before it.
beforeEach(() => {
  clock += 16 * 60_000;
});
afterAll(async () => {
  await app.close();
  await closeDatabase();
  await database.stop();
});

// ---- helpers -----------------------------------------------------------------------------

/** One browser: its cookies and its own IP, so the per-IP limits of one test never reach another. */
class Browser {
  readonly jar = new Map<string, string>();
  readonly ip = `10.1.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  csrf = '';

  async call(path: string, payload: object, headers: Record<string, string> = {}) {
    const response = await app.inject({
      method: 'POST',
      url: `/org/api/${path}`,
      headers: {
        host: HOST,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...headers,
      },
      remoteAddress: this.ip,
      payload,
    });
    for (const line of [response.headers['set-cookie'] ?? []].flat()) {
      const [pair = ''] = line.split(';');
      const [name = '', ...value] = pair.split('=');
      if (/max-age=0/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value.join('='));
    }
    return response;
  }

  /** Authenticated, state-changing call: origin and CSRF token like the dashboard sends. */
  signedIn(path: string, payload: object) {
    return this.call(path, payload, { origin: ORIGIN, 'x-csrf-token': this.csrf });
  }

  async signIn(email: string, password: string) {
    const response = await this.call('auth/sign-in-password', { email, password });
    if (response.statusCode === 200) this.csrf = response.json<{ csrf_token: string }>().csrf_token;
    return response;
  }

  get hasSession(): boolean {
    return this.jar.has('session');
  }
}

const signUpBody = (email: string, password = PASSWORD) => ({
  email,
  password,
  full_name: 'Ana Petrović',
  accept_terms: true,
  terms_version: '2026-01',
});

function tokenOf(message: EmailMessage | undefined, param: string): string {
  const url = message?.params[param];
  const token = url === undefined ? null : new URL(url).searchParams.get('token');
  if (token === null) throw new Error(`No ${param} link in the email.`);
  return token;
}

/** A verified account with a password. */
async function account(email: string, password = PASSWORD): Promise<void> {
  const browser = new Browser();
  expect((await browser.call('auth/sign-up', signUpBody(email, password))).statusCode).toBe(200);
  const token = tokenOf(mailer.last('email_verification'), 'verify_url');
  expect((await browser.call('auth/verify-email', { token })).statusCode).toBe(200);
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

async function liveSessions(userId: string): Promise<number> {
  return runInScope({ kind: 'platform' }, async () => {
    const rows = await db.select().from(schema.userSession);
    return rows.filter((row) => row.user_account_id === userId && row.status === 'active').length;
  });
}

function codeOf(response: { json: () => unknown }): string | undefined {
  return (response.json() as { errors?: { code: string }[] }).errors?.[0]?.code;
}

// ---- password reset ----------------------------------------------------------------------

describe('password reset (BR-F01-14)', () => {
  const email = 'reset@example.com';

  it('mails a link for an account and says the same for an unknown address', async () => {
    await account(email);
    const before = mailer.sent.length;
    const known = await new Browser().call('auth/password-reset-request', { email });
    expect(known.statusCode).toBe(200);
    expect(known.json()).toEqual({ ok: true });
    const mail = mailer.last('password_reset');
    expect(mail?.to).toBe(email);
    expect(mail?.params['mode']).toBe('reset');

    const unknown = await new Browser().call('auth/password-reset-request', {
      email: 'nobody@example.com',
    });
    expect(unknown.json()).toEqual({ ok: true });
    expect(mailer.sent.length).toBe(before + 1);
    expect((await securityEvents('password.reset_requested')).length).toBe(1);
  });

  it('keeps the link when the new password is refused, and refuses weak, reused and breached ones', async () => {
    const token = tokenOf(mailer.last('password_reset'), 'reset_url');
    const browser = new Browser();
    const weak = await browser.call('auth/password-reset-complete', {
      token,
      new_password: 'password1234',
    });
    expect(codeOf(weak)).toBe('PASSWORD_POLICY');
    const reused = await browser.call('auth/password-reset-complete', {
      token,
      new_password: PASSWORD,
    });
    expect(reused.json()).toMatchObject({
      errors: [{ code: 'PASSWORD_POLICY', details: { reasons: ['reused'] } }],
    });
    const breached = await browser.call('auth/password-reset-complete', {
      token,
      new_password: BREACHED,
    });
    expect(breached.json()).toMatchObject({
      errors: [{ code: 'PASSWORD_BREACHED', details: { breach_count: 99 } }],
    });
  });

  it('sets the password, ends every session, clears the lockout, and does not sign in', async () => {
    const other = new Browser();
    expect((await other.signIn(email, PASSWORD)).statusCode).toBe(200);
    const user = await userRow(email);
    for (let i = 0; i < 5; i++) await new Browser().signIn(email, 'wrong password at all 1');
    expect((await userRow(email))?.locked_until).not.toBeNull();
    expect(await liveSessions(user?.id ?? '')).toBeGreaterThanOrEqual(1);

    const token = tokenOf(mailer.last('password_reset'), 'reset_url');
    const browser = new Browser();
    const done = await browser.call('auth/password-reset-complete', {
      token,
      new_password: NEW_PASSWORD,
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({ ok: true });
    expect(browser.hasSession).toBe(false);

    const after = await userRow(email);
    expect(after?.failed_login_count).toBe(0);
    expect(after?.locked_until).toBeNull();
    expect(after?.password_history.length).toBe(1);
    expect(await liveSessions(user?.id ?? '')).toBe(0);
    expect(mailer.last('password_changed')?.to).toBe(email);
    expect(events.published.map((e) => e.type)).toContain('user.password_reset');
    expect((await securityEvents('password.reset')).length).toBe(1);

    expect((await new Browser().signIn(email, PASSWORD)).statusCode).toBe(401);
    expect((await new Browser().signIn(email, NEW_PASSWORD)).statusCode).toBe(200);
    // The link works once.
    const replay = await browser.call('auth/password-reset-complete', {
      token,
      new_password: 'another-long-pass-phrase-77',
    });
    expect(codeOf(replay)).toBe('TOKEN_INVALID');
  });

  it('expires after 60 minutes and a newer link replaces the older one', async () => {
    const browser = new Browser();
    await browser.call('auth/password-reset-request', { email });
    const first = tokenOf(mailer.last('password_reset'), 'reset_url');
    clock += 61_000;
    await new Browser().call('auth/password-reset-request', { email });
    const second = tokenOf(mailer.last('password_reset'), 'reset_url');
    expect(
      codeOf(
        await browser.call('auth/password-reset-complete', {
          token: first,
          new_password: NEW_PASSWORD,
        }),
      ),
    ).toBe('TOKEN_INVALID');
    clock += 61 * 60_000;
    expect(
      codeOf(
        await browser.call('auth/password-reset-complete', {
          token: second,
          new_password: 'quiet-meadow-lantern-4471',
        }),
      ),
    ).toBe('TOKEN_EXPIRED');
  });

  it('offers a user without a password a link to set one', async () => {
    const other = 'nopass@example.com';
    await account(other);
    await runInScope({ kind: 'platform' }, async () => {
      const user = (await db.select().from(schema.userAccount)).find((u) => u.email === other);
      await db
        .update(schema.userIdentity)
        .set({ password_hash: null })
        .where(sql`${schema.userIdentity.user_account_id} = ${user?.id ?? ''}`);
    });
    await new Browser().call('auth/password-reset-request', { email: other });
    expect(mailer.last('password_reset')?.params['mode']).toBe('set');
    const token = tokenOf(mailer.last('password_reset'), 'reset_url');
    expect(
      (
        await new Browser().call('auth/password-reset-complete', {
          token,
          new_password: NEW_PASSWORD,
        })
      ).statusCode,
    ).toBe(200);
    expect((await new Browser().signIn(other, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('limits reset requests per address: 3 in 15 minutes', async () => {
    const other = 'limited@example.com';
    for (let i = 0; i < 3; i++) {
      expect(
        (await new Browser().call('auth/password-reset-request', { email: other })).statusCode,
      ).toBe(200);
    }
    const limited = await new Browser().call('auth/password-reset-request', { email: other });
    expect(limited.statusCode).toBe(429);
  });
});

// ---- This wasn't me ----------------------------------------------------------------------

describe('"This wasn\'t me" (AC-F01-21)', () => {
  it('ends sessions, disables the account, and a reset brings it back', async () => {
    const email = 'notme@example.com';
    await account(email);
    const session = new Browser();
    expect((await session.signIn(email, PASSWORD)).statusCode).toBe(200);
    // A password reset produces the email that carries the link.
    await new Browser().call('auth/password-reset-request', { email });
    await new Browser().call('auth/password-reset-complete', {
      token: tokenOf(mailer.last('password_reset'), 'reset_url'),
      new_password: NEW_PASSWORD,
    });
    const notMe = tokenOf(mailer.last('password_changed'), 'report_not_me_url');

    const signedIn = new Browser();
    expect((await signedIn.signIn(email, NEW_PASSWORD)).statusCode).toBe(200);
    const reported = await new Browser().call('auth/report-not-me', { token: notMe });
    expect(reported.json()).toEqual({ ok: true, next: 'reset_password' });

    const user = await userRow(email);
    expect(user?.status).toBe('disabled');
    expect(user?.status_reason).toBe('locked_by_user_report');
    expect(await liveSessions(user?.id ?? '')).toBe(0);
    expect((await securityEvents('account.reported_compromised')).length).toBe(1);
    expect(codeOf(await new Browser().signIn(email, NEW_PASSWORD))).toBe('ACCOUNT_DISABLED');
    expect(codeOf(await new Browser().call('auth/report-not-me', { token: notMe }))).toBe(
      'TOKEN_INVALID',
    );

    const mail = mailer.last('password_reset');
    expect(mail?.params['mode']).toBe('recover');
    const done = await new Browser().call('auth/password-reset-complete', {
      token: tokenOf(mail, 'reset_url'),
      new_password: 'copper-willow-harbor-8812',
    });
    expect(done.statusCode).toBe(200);
    expect((await userRow(email))?.status).toBe('active');
    expect((await new Browser().signIn(email, 'copper-willow-harbor-8812')).statusCode).toBe(200);
  });
});

// ---- magic link --------------------------------------------------------------------------

describe('magic link (BR-F01-18, AC-F01-48)', () => {
  const email = 'magic@example.com';

  it('signs in the browser that asked for it, once', async () => {
    await account(email);
    const browser = new Browser();
    const asked = await browser.call('auth/magic-link-request', {
      email,
      return_to: '/org/acme',
    });
    expect(asked.statusCode).toBe(200);
    expect(asked.json<{ request_id: string }>().request_id).toMatch(/^[0-9a-f-]{36}$/);
    const token = tokenOf(mailer.last('magic_link'), 'sign_in_url');

    const used = await browser.call('auth/magic-link-consume', { token });
    expect(used.statusCode).toBe(200);
    expect(used.json()).toMatchObject({ status: 'signed_in', return_to: '/org/acme' });
    expect(browser.hasSession).toBe(true);
    expect(codeOf(await browser.call('auth/magic-link-consume', { token }))).toBe('TOKEN_INVALID');
  });

  it('asks the other device to approve, signs in only the browser that asked, and burns the link', async () => {
    const a = new Browser();
    const b = new Browser();
    const { request_id: requestId } = (await a.call('auth/magic-link-request', { email })).json<{
      request_id: string;
    }>();
    const token = tokenOf(mailer.last('magic_link'), 'sign_in_url');

    expect((await a.call('auth/magic-link-poll', { request_id: requestId })).json()).toEqual({
      status: 'pending',
    });

    const preview = await b.call('auth/magic-link-consume', { token });
    expect(preview.json()).toMatchObject({
      status: 'approval_required',
      requester: { ip: expect.stringMatching(/\.0\/24$/) as string },
    });
    expect(b.hasSession).toBe(false);
    expect((await a.call('auth/magic-link-poll', { request_id: requestId })).json()).toEqual({
      status: 'pending',
    });

    const approved = await b.call('auth/magic-link-consume', { token, action: 'approve' });
    expect(approved.json()).toEqual({ status: 'approved_other_device' });
    expect(b.hasSession).toBe(false);

    // Only the browser that asked can collect the sign-in.
    expect(
      (await new Browser().call('auth/magic-link-poll', { request_id: requestId })).json(),
    ).toEqual({ status: 'expired' });
    const polled = await a.call('auth/magic-link-poll', { request_id: requestId });
    expect(polled.json()).toMatchObject({ status: 'signed_in' });
    expect(a.hasSession).toBe(true);
    expect(b.hasSession).toBe(false);

    expect((await a.call('auth/magic-link-poll', { request_id: requestId })).json()).toEqual({
      status: 'expired',
    });
    expect(codeOf(await b.call('auth/magic-link-consume', { token }))).toBe('TOKEN_INVALID');
  });

  it('lets the other device decline', async () => {
    const a = new Browser();
    const b = new Browser();
    const { request_id: requestId } = (await a.call('auth/magic-link-request', { email })).json<{
      request_id: string;
    }>();
    const token = tokenOf(mailer.last('magic_link'), 'sign_in_url');
    expect((await b.call('auth/magic-link-consume', { token, action: 'decline' })).json()).toEqual({
      status: 'declined',
    });
    expect((await a.call('auth/magic-link-poll', { request_id: requestId })).json()).toEqual({
      status: 'expired',
    });
    expect(a.hasSession).toBe(false);
  });

  it('answers an unknown address like a known one, sends nothing, and polls as pending', async () => {
    const before = mailer.sent.length;
    const browser = new Browser();
    const asked = await browser.call('auth/magic-link-request', { email: 'ghost@example.com' });
    expect(asked.statusCode).toBe(200);
    expect(mailer.sent.length).toBe(before);
    const polled = await browser.call('auth/magic-link-poll', {
      request_id: asked.json<{ request_id: string }>().request_id,
    });
    expect(polled.json()).toEqual({ status: 'pending' });
  });

  it('expires after 15 minutes, drops an off-site return_to, and verifies a pending account', async () => {
    const pending = 'pending@example.com';
    const browser = new Browser();
    await browser.call('auth/sign-up', signUpBody(pending));
    await browser.call('auth/magic-link-request', { email: pending, return_to: '//evil.example' });
    const token = tokenOf(mailer.last('magic_link'), 'sign_in_url');
    const used = await browser.call('auth/magic-link-consume', { token });
    expect(used.json()).toMatchObject({ status: 'signed_in' });
    expect(used.json<{ return_to?: string }>().return_to).toBeUndefined();
    const user = await userRow(pending);
    expect(user?.status).toBe('active');
    expect(user?.email_verified_at).not.toBeNull();

    const late = new Browser();
    await late.call('auth/magic-link-request', { email });
    const lateToken = tokenOf(mailer.last('magic_link'), 'sign_in_url');
    clock += 16 * 60_000;
    expect(codeOf(await late.call('auth/magic-link-consume', { token: lateToken }))).toBe(
      'TOKEN_EXPIRED',
    );
  });
});

// ---- email change ------------------------------------------------------------------------

describe('email change (BR-F01-04, AC-F01-22)', () => {
  const oldEmail = 'old@example.com';
  const newEmail = 'new@example.com';

  it('needs a recent sign-in, a free address and the CSRF token', async () => {
    await account(oldEmail);
    await account('taken@example.com');
    const browser = new Browser();
    expect((await browser.signIn(oldEmail, PASSWORD)).statusCode).toBe(200);

    expect((await browser.call('me/change-email', { new_email: newEmail })).statusCode).toBe(403);
    const taken = await browser.signedIn('me/change-email', { new_email: 'taken@example.com' });
    expect(codeOf(taken)).toBe('UNIQUE');
    const same = await browser.signedIn('me/change-email', { new_email: oldEmail });
    expect(same.statusCode).toBe(422);

    clock += 11 * 60_000;
    const stale = await browser.signedIn('me/change-email', { new_email: newEmail });
    expect(stale.statusCode).toBe(403);
    expect(stale.json()).toMatchObject({
      errors: [{ code: 'STEP_UP_REQUIRED', details: { max_age_seconds: 600 } }],
    });
  });

  it('confirms in the new mailbox, keeps the asking session and ends the others, then reverts from the old one', async () => {
    const asking = new Browser();
    const other = new Browser();
    expect((await asking.signIn(oldEmail, PASSWORD)).statusCode).toBe(200);
    expect((await other.signIn(oldEmail, PASSWORD)).statusCode).toBe(200);
    const requested = await asking.signedIn('me/change-email', { new_email: newEmail });
    expect(requested.json()).toEqual({ status: 'confirmation_sent' });
    expect(mailer.last('email_change_confirm')?.to).toBe(newEmail);
    expect(mailer.last('email_change_notice')?.to).toBe(oldEmail);
    expect((await userRow(oldEmail))?.email).toBe(oldEmail);
    expect((await securityEvents('email.change_requested')).length).toBeGreaterThanOrEqual(1);

    const confirmToken = tokenOf(mailer.last('email_change_confirm'), 'confirm_url');
    const revertToken = tokenOf(mailer.last('email_change_notice'), 'revert_url');
    const confirmed = await new Browser().call('auth/email-change-confirm', {
      token: confirmToken,
    });
    expect(confirmed.json()).toEqual({ ok: true });
    const user = await userRow(newEmail);
    expect(user?.email_verified_at).not.toBeNull();
    expect(await userRow(oldEmail)).toBeUndefined();
    expect(await liveSessions(user?.id ?? '')).toBe(1);
    expect(events.published.some((e) => e.type === 'user.email_changed')).toBe(true);
    expect(
      codeOf(await new Browser().call('auth/email-change-confirm', { token: confirmToken })),
    ).toBe('TOKEN_INVALID');

    expect((await new Browser().signIn(oldEmail, PASSWORD)).statusCode).toBe(401);
    expect((await new Browser().signIn(newEmail, PASSWORD)).statusCode).toBe(200);

    // The revert link from the old mailbox undoes it and demands a new password.
    const reverted = await new Browser().call('auth/email-change-revert', { token: revertToken });
    expect(reverted.json()).toEqual({ ok: true, next: 'reset_password' });
    expect((await userRow(oldEmail))?.id).toBe(user?.id);
    expect(await userRow(newEmail)).toBeUndefined();
    expect(await liveSessions(user?.id ?? '')).toBe(0);
    expect((await securityEvents('email.change_reverted')).length).toBe(1);
    expect((await securityEvents('account.reported_compromised')).length).toBeGreaterThanOrEqual(1);
    expect(codeOf(await new Browser().signIn(oldEmail, PASSWORD))).toBe('INVALID_CREDENTIALS');

    const reset = mailer.last('password_reset');
    expect(reset?.to).toBe(oldEmail);
    expect(
      (
        await new Browser().call('auth/password-reset-complete', {
          token: tokenOf(reset, 'reset_url'),
          new_password: NEW_PASSWORD,
        })
      ).statusCode,
    ).toBe(200);
    expect((await new Browser().signIn(oldEmail, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('cancels a pending change when the revert link is used first', async () => {
    const email = 'pendingchange@example.com';
    await account(email);
    const browser = new Browser();
    await browser.signIn(email, PASSWORD);
    await browser.signedIn('me/change-email', { new_email: 'later@example.com' });
    const confirmToken = tokenOf(mailer.last('email_change_confirm'), 'confirm_url');
    const revertToken = tokenOf(mailer.last('email_change_notice'), 'revert_url');
    expect(
      (await new Browser().call('auth/email-change-revert', { token: revertToken })).statusCode,
    ).toBe(200);
    expect(
      codeOf(await new Browser().call('auth/email-change-confirm', { token: confirmToken })),
    ).toBe('TOKEN_INVALID');
    expect((await userRow(email))?.email).toBe(email);
  });

  it('refuses to confirm when someone else took the address meanwhile', async () => {
    const email = 'race@example.com';
    await account(email);
    const browser = new Browser();
    await browser.signIn(email, PASSWORD);
    await browser.signedIn('me/change-email', { new_email: 'contested@example.com' });
    const token = tokenOf(mailer.last('email_change_confirm'), 'confirm_url');
    await account('contested@example.com');
    expect(codeOf(await new Browser().call('auth/email-change-confirm', { token }))).toBe('UNIQUE');
  });
});

// ---- must_change_password ----------------------------------------------------------------

describe('must_change_password (§8.4)', () => {
  it('limits a flagged session to change-password, me.get and sign-out, until a reset clears it', async () => {
    const email = 'mustchange@example.com';
    await account(email);
    await runInScope({ kind: 'platform' }, async () => {
      await db
        .update(schema.userAccount)
        .set({ must_change_password: true })
        .where(sql`${schema.userAccount.email} = ${email}`);
    });
    const browser = new Browser();
    const login = await browser.signIn(email, PASSWORD);
    expect(login.json()).toMatchObject({ status: 'password_change_required' });

    const blocked = await browser.signedIn('me/change-email', { new_email: 'x@example.com' });
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json()).toMatchObject({
      errors: [{ code: 'PASSWORD_POLICY', details: { reason: 'must_change' } }],
    });
    expect((await browser.signedIn('auth/sign-out', {})).statusCode).toBe(200);

    await new Browser().call('auth/password-reset-request', { email });
    await new Browser().call('auth/password-reset-complete', {
      token: tokenOf(mailer.last('password_reset'), 'reset_url'),
      new_password: NEW_PASSWORD,
    });
    expect((await userRow(email))?.must_change_password).toBe(false);
    const again = new Browser();
    expect((await again.signIn(email, NEW_PASSWORD)).json()).toMatchObject({ status: 'signed_in' });
  });
});
