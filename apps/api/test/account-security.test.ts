import 'reflect-metadata';
import { db, eq, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Browser,
  HOST,
  ORIGIN,
  PASSWORD,
  errorCode,
  securityEvents,
  signUp,
  startAccountApp,
  totpCode,
  userId,
  type AccountApp,
} from './support/account-app.js';
import { SoftwareAuthenticator } from './support/software-authenticator.js';

let test: AccountApp;
beforeAll(async () => {
  test = await startAccountApp();
});
afterAll(async () => {
  await test.close();
});

const EMAIL = 'ana@example.com';
type Rec = Record<string, unknown>;

describe('two-step verification with an authenticator app (F01.5)', () => {
  const home = new Browser(test as never);
  let browser: Browser;
  let secret = '';
  let recoveryCodes: string[] = [];
  let factorId = '';
  let uid = '';

  beforeAll(async () => {
    browser = new Browser(test);
    uid = await signUp(test, browser, EMAIL);
  });
  void home;

  it('enrols TOTP: a pending factor, the secret once, then ten recovery codes once (AC-F01-12)', async () => {
    const start = await browser.post('/me/mfa-totp-enroll-start');
    expect(start.status).toBe(200);
    secret = start.body['secret_base32'] as string;
    factorId = start.body['factor_id'] as string;
    expect(String(start.body['otpauth_uri'])).toContain(`secret=${secret}`);
    expect(String(start.body['qr_svg'])).toContain('<svg');

    const wrong = await browser.post('/me/mfa-totp-enroll-verify', {
      factor_id: factorId,
      code: '000000',
    });
    expect(errorCode(wrong)).toBe('MFA_INVALID_CODE');

    const verified = await browser.post('/me/mfa-totp-enroll-verify', {
      factor_id: factorId,
      code: totpCode(test, secret),
    });
    expect(verified.status).toBe(200);
    recoveryCodes = verified.body['recovery_codes'] as string[];
    expect(recoveryCodes).toHaveLength(10);
    expect(test.mailer.last('mfa_factor_added')?.to).toBe(EMAIL);

    const me = await browser.get('/me');
    const mfa = me.body['mfa'] as Rec;
    expect(mfa['enabled']).toBe(true);
    expect(mfa['recovery_codes_remaining']).toBe(10);
    expect(JSON.stringify(me.body)).not.toContain(secret);
    // A second factor does not show the codes again.
    expect(JSON.stringify(me.body)).not.toContain(recoveryCodes[0] as string);
  });

  it('answers a password sign-in with mfa_required and no session; the code finishes it with aal 2 (AC-F01-08)', async () => {
    test.clock.advance(31_000);
    const second = new Browser(test);
    second.jar.set('cdid', browser.jar.get('cdid') ?? '');
    const first = await second.post('/auth/sign-in-password', { email: EMAIL, password: PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body['status']).toBe('mfa_required');
    expect(first.body['mfa_token']).toBeTypeOf('string');
    expect(second.signedIn()).toBe(false);
    expect((first.body['factors'] as Rec[])[0]?.['type']).toBe('totp');
    expect(first.body['recovery_code_available']).toBe(true);

    const code = totpCode(test, secret);
    const done = second.adopt(
      await second.post('/auth/mfa-verify', {
        mfa_token: first.body['mfa_token'],
        method: 'totp',
        code,
      }),
    );
    expect(done.status).toBe(200);
    expect(done.body['status']).toBe('signed_in');
    expect(second.signedIn()).toBe(true);
    const sessions = await runInScope({ kind: 'platform' }, () =>
      db.select().from(schema.userSession).where(eq(schema.userSession.user_account_id, uid)),
    );
    const newest = sessions.sort((a, b) => b.created_at.getTime() - a.created_at.getTime())[0];
    expect(newest?.aal).toBe(2);
    expect(newest?.mfa_method).toBe('totp');

    // AC-F01-09: the same code, in its window, is refused.
    const again = new Browser(test);
    again.jar.set('cdid', browser.jar.get('cdid') ?? '');
    const pending = await again.post('/auth/sign-in-password', {
      email: EMAIL,
      password: PASSWORD,
    });
    const replay = await again.post('/auth/mfa-verify', {
      mfa_token: pending.body['mfa_token'],
      method: 'totp',
      code,
    });
    expect(replay.status).toBe(401);
    expect(errorCode(replay)).toBe('MFA_INVALID_CODE');
  });

  it('burns the token after five wrong codes (AC-F01-10)', async () => {
    test.clock.advance(31_000);
    const second = new Browser(test);
    second.jar.set('cdid', browser.jar.get('cdid') ?? '');
    const pending = await second.post('/auth/sign-in-password', {
      email: EMAIL,
      password: PASSWORD,
    });
    const token = pending.body['mfa_token'];
    for (let i = 0; i < 5; i += 1) {
      const wrong = await second.post('/auth/mfa-verify', {
        mfa_token: token,
        method: 'totp',
        code: '123456',
      });
      expect(errorCode(wrong)).toBe(i < 4 ? 'MFA_INVALID_CODE' : 'TOKEN_EXPIRED');
    }
    const late = await second.post('/auth/mfa-verify', {
      mfa_token: token,
      method: 'totp',
      code: totpCode(test, secret),
    });
    expect(errorCode(late)).toBe('TOKEN_INVALID');
    expect(second.signedIn()).toBe(false);
  });

  it('accepts a recovery code once and mails the count left (AC-F01-12)', async () => {
    const second = new Browser(test);
    second.jar.set('cdid', browser.jar.get('cdid') ?? '');
    const pending = await second.post('/auth/sign-in-password', {
      email: EMAIL,
      password: PASSWORD,
    });
    const done = await second.post('/auth/mfa-verify', {
      mfa_token: pending.body['mfa_token'],
      method: 'recovery_code',
      code: recoveryCodes[0],
    });
    expect(done.status).toBe(200);
    expect(done.body['recovery_codes_remaining']).toBe(9);
    expect(test.mailer.last('recovery_code_used')?.params['remaining']).toBe('9');

    const third = new Browser(test);
    third.jar.set('cdid', browser.jar.get('cdid') ?? '');
    const pendingAgain = await third.post('/auth/sign-in-password', {
      email: EMAIL,
      password: PASSWORD,
    });
    const reuse = await third.post('/auth/mfa-verify', {
      mfa_token: pendingAgain.body['mfa_token'],
      method: 'recovery_code',
      code: recoveryCodes[0],
    });
    expect(errorCode(reuse)).toBe('MFA_INVALID_CODE');
  });

  it('does not let a password alone step up when MFA is on (AC-F01-18)', async () => {
    const options = await browser.get('/me/step-up-options');
    expect(options.body['methods']).toEqual(expect.not.arrayContaining(['password']));
    expect(options.body['methods']).toContain('totp');
    const attempt = await browser.post('/me/step-up', { method: 'password', password: PASSWORD });
    expect(errorCode(attempt)).toBe('STEP_UP_REQUIRED');
    expect((attempt.body['errors'] as { details: Rec }[])[0]?.details['methods']).not.toContain(
      'password',
    );
  });

  it('asks for a step-up after ten minutes and accepts a TOTP code (AC-F01-17)', async () => {
    await runInScope({ kind: 'platform' }, () =>
      db
        .update(schema.userSession)
        .set({ authenticated_at: new Date(test.clock.now.getTime() - 11 * 60_000) })
        .where(eq(schema.userSession.user_account_id, uid)),
    );
    const refused = await browser.post('/me/change-email', { new_email: 'ana2@example.com' });
    expect(refused.status).toBe(403);
    expect(errorCode(refused)).toBe('STEP_UP_REQUIRED');
    expect((refused.body['errors'] as { details: Rec }[])[0]?.details['max_age_seconds']).toBe(600);

    test.clock.advance(60_000);
    const stepped = await browser.post('/me/step-up', {
      method: 'totp',
      code: totpCode(test, secret),
    });
    expect(stepped.status).toBe(200);
    expect(stepped.body['aal']).toBe(2);
    const retried = await browser.post('/me/change-email', { new_email: 'ana2@example.com' });
    expect(retried.status).toBe(200);
  });

  it('lists the factor and removes it, which ends the other sessions and deletes the codes', async () => {
    const others = await runInScope({ kind: 'platform' }, () =>
      db.select().from(schema.userSession).where(eq(schema.userSession.user_account_id, uid)),
    );
    expect(others.filter((s) => s.status === 'active').length).toBeGreaterThan(1);
    const removed = await browser.call('DELETE', `/me/mfa-factors/${factorId}`);
    expect(removed.status).toBe(200);
    const me = await browser.get('/me');
    expect((me.body['mfa'] as Rec)['enabled']).toBe(false);
    expect((me.body['mfa'] as Rec)['recovery_codes_remaining']).toBe(0);
    const after = await runInScope({ kind: 'platform' }, () =>
      db.select().from(schema.userSession).where(eq(schema.userSession.user_account_id, uid)),
    );
    expect(after.filter((s) => s.status === 'active')).toHaveLength(1);
    expect(test.mailer.last('mfa_factor_removed')).toBeDefined();
  });
});

describe('passkeys (F01.5, AC-F01-11)', () => {
  it('registers a passkey, signs in without typing the email, and counts it for webauthn-only policies', async () => {
    const browser = new Browser(test);
    const email = 'pia@example.com';
    const uid = await signUp(test, browser, email, { fullName: 'Pia' });
    const authenticator = new SoftwareAuthenticator('app.example.test', ORIGIN);

    const start = await browser.post('/me/mfa-webauthn-register-start', { kind: 'passkey' });
    expect(start.status).toBe(200);
    const creation = start.body['options'] as {
      challenge: string;
      rp: { id: string };
      user: { id: string };
      authenticatorSelection: { residentKey: string; userVerification: string };
    };
    expect(creation.authenticatorSelection).toMatchObject({
      residentKey: 'required',
      userVerification: 'required',
    });
    const finished = await browser.post('/me/mfa-webauthn-register-finish', {
      challenge_id: start.body['challenge_id'],
      credential: authenticator.register(creation),
      name: 'MacBook',
    });
    expect(finished.status).toBe(200);
    const factor = finished.body['factor'] as Rec;
    expect(factor['type']).toBe('webauthn');
    expect(factor['is_passwordless']).toBe(true);
    expect(finished.body['recovery_codes']).toHaveLength(10);

    // F02: a passkey makes a webauthn-only policy acceptable (BR-F02-05).
    const { DatabaseMfaAdmin } = await import('../src/members/ports.js');
    await runInScope({ kind: 'platform' }, async () => {
      expect(await new DatabaseMfaAdmin().hasPasskey(uid)).toBe(true);
    });

    const stranger = new Browser(test);
    const options = await stranger.post('/auth/passkey-options');
    expect(options.status).toBe(200);
    const request = options.body['options'] as { challenge: string; allowCredentials?: unknown[] };
    expect(request.allowCredentials ?? []).toHaveLength(0);
    const signedIn = stranger.adopt(
      await stranger.post('/auth/sign-in-passkey', {
        challenge_id: options.body['challenge_id'],
        assertion: authenticator.assert({ challenge: request.challenge, rpId: 'app.example.test' }),
        remember: true,
      }),
    );
    expect(signedIn.status).toBe(200);
    expect(signedIn.body['status']).toBe('signed_in');
    const row = await runInScope({ kind: 'platform' }, async () => {
      const rows = await db
        .select()
        .from(schema.userSession)
        .where(eq(schema.userSession.user_account_id, uid));
      return rows.sort((a, b) => b.created_at.getTime() - a.created_at.getTime())[0];
    });
    expect(row?.aal).toBe(2);
    expect(row?.auth_method).toBe('passkey');
    expect(row?.mfa_method).toBe('passkey');

    // The same challenge is single-use, and a signature counter that does not advance is flagged.
    const replay = await new Browser(test).post('/auth/sign-in-passkey', {
      challenge_id: options.body['challenge_id'],
      assertion: authenticator.assert({ challenge: request.challenge, rpId: 'app.example.test' }),
    });
    expect(replay.status).toBe(401);
    const second = await stranger.post('/auth/passkey-options');
    const secondRequest = second.body['options'] as { challenge: string };
    const cloned = await new Browser(test).post('/auth/sign-in-passkey', {
      challenge_id: second.body['challenge_id'],
      assertion: authenticator.assert({ challenge: secondRequest.challenge }, { counter: 1 }),
    });
    expect(cloned.status).toBe(401);
    expect((await securityEvents('mfa.clone_suspected', uid)).length).toBe(1);
  });
});

describe('sessions and devices (F01.6)', () => {
  const email = 'dev@example.com';
  let uid = '';
  let laptop: Browser;
  let phone: Browser;

  beforeAll(async () => {
    laptop = new Browser(test);
    uid = await signUp(test, laptop, email);
    phone = new Browser(test);
    phone.userAgent =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
    phone.ip = '203.0.113.77';
  });

  it('mails and records a sign-in from a new device, once per browser (AC-F01-20)', async () => {
    const before = test.mailer.sent.filter((m) => m.template === 'new_device_sign_in').length;
    phone.adopt(await phone.post('/auth/sign-in-password', { email, password: PASSWORD }));
    expect(phone.signedIn()).toBe(true);
    expect(test.mailer.sent.filter((m) => m.template === 'new_device_sign_in').length).toBe(
      before + 1,
    );
    expect(test.events.published.some((e) => e.type === 'user.new_device_sign_in')).toBe(true);
    const again = new Browser(test);
    again.jar.set('cdid', phone.jar.get('cdid') ?? '');
    await again.post('/auth/sign-in-password', { email, password: PASSWORD });
    expect(test.mailer.sent.filter((m) => m.template === 'new_device_sign_in').length).toBe(
      before + 1,
    );
  });

  it('lists devices with a masked address and the current one flagged', async () => {
    const list = await laptop.get('/me/sessions');
    const items = list.body['items'] as Rec[];
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.filter((s) => s['current'] === true)).toHaveLength(1);
    const mobile = items.find((s) => s['device_type'] === 'mobile');
    expect(mobile?.['ip_masked']).toBe('203.0.113.0/24');
    expect(mobile?.['os']).toMatch(/iOS/);
    expect(JSON.stringify(list.body)).not.toContain('203.0.113.77');
  });

  it("renames a device, and refuses somebody else's session with NOT_FOUND", async () => {
    const items = (await laptop.get('/me/sessions')).body['items'] as {
      id: string;
      current: boolean;
    }[];
    const other = items.find((s) => !s.current);
    const renamed = await laptop.call('PATCH', `/me/sessions/${other?.id}`, {
      device_name: 'Work phone',
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body['device_name']).toBe('Work phone');

    const stranger = new Browser(test);
    await signUp(test, stranger, 'other@example.com');
    const probe = await stranger.call('DELETE', `/me/sessions/${other?.id}`);
    expect(probe.status).toBe(404);
  });

  it('signs a device out from another one: its cookie fails at once and for good (AC-F01-13)', async () => {
    const items = (await laptop.get('/me/sessions')).body['items'] as {
      id: string;
      current: boolean;
    }[];
    const other = items.find((s) => !s.current);
    expect((await phone.get('/me')).status).toBe(200);
    const revoked = await laptop.call('DELETE', `/me/sessions/${other?.id}`);
    expect(revoked.status).toBe(200);
    for (let i = 0; i < 2; i += 1) {
      const dead = await phone.get('/me');
      expect(dead.status).toBe(401);
      expect(errorCode(dead)).toBe('SESSION_EXPIRED');
    }
  });

  it('signs out everywhere but here, with a step-up and an email', async () => {
    const extra = new Browser(test);
    extra.adopt(await extra.post('/auth/sign-in-password', { email, password: PASSWORD }));
    const all = await laptop.post('/me/sessions/revoke-all', { include_current: false });
    expect(all.status).toBe(200);
    expect(all.body['revoked_count']).toBeGreaterThanOrEqual(1);
    expect((await extra.get('/me')).status).toBe(401);
    expect((await laptop.get('/me')).status).toBe(200);
    expect(test.mailer.last('sessions_revoked_everywhere')?.to).toBe(email);
  });

  it('evicts the least recently active session beyond fifty (AC-F01-47)', async () => {
    const now = test.clock.now;
    await runInScope({ kind: 'platform' }, async () => {
      for (let i = 0; i < 49; i += 1) {
        await db.insert(schema.userSession).values({
          user_account_id: uid,
          token: `filler-${String(i)}-${Math.random()}`,
          auth_method: 'password',
          device_id: crypto.randomUUID(),
          created_ip: '198.51.100.1',
          last_ip: '198.51.100.1',
          expires_at: new Date(now.getTime() + 86_400_000),
          last_active_at: new Date(now.getTime() - (60 - i) * 60_000),
        });
      }
    });
    const trigger = new Browser(test);
    trigger.adopt(await trigger.post('/auth/sign-in-password', { email, password: PASSWORD }));
    const rows = await runInScope({ kind: 'platform' }, () =>
      db.select().from(schema.userSession).where(eq(schema.userSession.user_account_id, uid)),
    );
    const active = rows.filter((r) => r.status === 'active');
    expect(active.length).toBeLessThanOrEqual(50);
    const evicted = rows.filter((r) => r.revoked_reason === 'evicted');
    expect(evicted.length).toBeGreaterThanOrEqual(1);
    const oldest = rows.filter((r) => r.token.startsWith('filler-0-'))[0];
    expect(oldest?.status).toBe('revoked');
  });
});

describe('the personal account (F01.7)', () => {
  it('updates the profile with an optimistic version and rejects a stale one', async () => {
    const browser = new Browser(test);
    await signUp(test, browser, 'prof@example.com');
    const me = await browser.get('/me');
    const version = me.body['version'] as number;
    const updated = await browser.call('PATCH', '/me', {
      full_name: 'Prof Ile',
      timezone: 'Europe/Sarajevo',
      dashboard_language: 'bs',
      expected_version: version,
    });
    expect(updated.status).toBe(200);
    expect(updated.body['full_name']).toBe('Prof Ile');
    expect(updated.body['version']).toBe(version + 1);
    const stale = await browser.call('PATCH', '/me', { full_name: 'X', expected_version: version });
    expect(stale.status).toBe(409);
    const badZone = await browser.call('PATCH', '/me', {
      timezone: 'Mars/Base',
      expected_version: version + 1,
    });
    expect(badZone.status).toBe(422);
  });

  it('changes the password with the current one, ends the other sessions and refuses reuse', async () => {
    const browser = new Browser(test);
    const email = 'pw@example.com';
    await signUp(test, browser, email);
    const other = new Browser(test);
    other.adopt(await other.post('/auth/sign-in-password', { email, password: PASSWORD }));
    const wrongCurrent = await browser.post('/me/change-password', {
      current_password: 'not-it-at-all-1234',
      new_password: 'new-violet-anchor-9981-x',
    });
    expect(errorCode(wrongCurrent)).toBe('INVALID_CREDENTIALS');
    const reuse = await browser.post('/me/change-password', {
      current_password: PASSWORD,
      new_password: PASSWORD,
    });
    expect(errorCode(reuse)).toBe('PASSWORD_POLICY');
    const changed = await browser.post('/me/change-password', {
      current_password: PASSWORD,
      new_password: 'new-violet-anchor-9981-x',
    });
    expect(changed.status).toBe(200);
    expect((await browser.get('/me')).status).toBe(200);
    expect((await other.get('/me')).status).toBe(401);
    expect(test.mailer.last('password_changed')?.to).toBe(email);
  });

  it('removes the password only when another way to sign in remains (BR-F01-20)', async () => {
    const browser = new Browser(test);
    await signUp(test, browser, 'solo@example.com');
    const refused = await browser.post('/me/remove-password');
    expect(errorCode(refused)).toBe('LAST_LOGIN_METHOD');
    const me = await browser.get('/me');
    expect(me.body['has_password']).toBe(true);
  });

  it("lists the user's own security events newest first, with masked addresses", async () => {
    const browser = new Browser(test);
    await signUp(test, browser, 'log@example.com');
    const page = await browser.get('/me/security-events?first=5');
    expect(page.status).toBe(200);
    const items = page.body['items'] as Rec[];
    expect(items.length).toBeGreaterThan(0);
    expect(JSON.stringify(items)).not.toContain('127.0.0.1');
    const times = items.map((i) => String(i['occurred_at']));
    expect([...times].sort().reverse()).toEqual(times);
  });
});

void [HOST, userId];
