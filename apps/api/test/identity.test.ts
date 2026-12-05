import 'reflect-metadata';
import { createAuthRuntime, InMemoryDomainEvents, InMemoryMailer } from '@commerce/auth';
import { closeDatabase, configureDatabase, runInScope, db, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const PLATFORM = 'example.test';
const HOST = `api.${PLATFORM}`;
const ORIGIN = 'https://app.example.test';
const PASSWORD = 'violet-anchor-mosaic-7142';

let database: TestDatabase;
let app: NestFastifyApplication;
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
  });
  app = await createApp({ logLevel: 'silent', platformDomain: PLATFORM }, { authRuntime });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app.close();
  await closeDatabase();
  await database.stop();
});

type Jar = Map<string, string>;

function remember(jar: Jar, setCookie: string | string[] | undefined): void {
  for (const line of [setCookie ?? []].flat()) {
    const [pair = ''] = line.split(';');
    const [name = '', ...value] = pair.split('=');
    if (/max-age=0/i.test(line)) jar.delete(name);
    else jar.set(name, value.join('='));
  }
}

async function post(
  operation: string,
  payload: object,
  jar: Jar = new Map(),
  headers: Record<string, string> = {},
) {
  const response = await app.inject({
    method: 'POST',
    url: `/org/api/auth/${operation}`,
    headers: {
      host: HOST,
      cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      ...headers,
    },
    payload,
  });
  remember(jar, response.headers['set-cookie']);
  return response;
}

const signUpBody = (email: string, password = PASSWORD) => ({
  email,
  password,
  full_name: 'Ana Petrović',
  accept_terms: true,
  terms_version: '2026-01',
  marketing_opt_in: false,
});

function verificationToken(): string {
  const link = mailer.last('email_verification')?.params['verify_url'];
  const token = link === undefined ? null : new URL(link).searchParams.get('token');
  if (token === null) throw new Error('No verification email was sent.');
  return token;
}

async function events_(type: string, email?: string) {
  return runInScope({ kind: 'platform' }, async () => {
    const rows = await db.select().from(schema.securityEvent);
    return rows.filter(
      (row) => row.type === type && (email === undefined || row.email_attempted === email),
    );
  });
}

describe('sign up, verify, sign in, sign out', () => {
  const jar: Jar = new Map();
  const email = 'ana@example.com';

  it('creates a pending user and emails one link; the answer hides whether the email exists', async () => {
    const first = await post('sign-up', signUpBody(email), jar);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ status: 'verification_sent' });
    expect(jar.has('cdid')).toBe(true);

    const user = await runInScope({ kind: 'platform' }, async () => {
      const rows = await db.select().from(schema.userAccount);
      return rows.find((row) => row.email === email);
    });
    expect(user?.status).toBe('pending_verification');
    expect(events.published.map((e) => e.type)).toContain('user.signed_up');

    const second = await post('sign-up', signUpBody(email));
    expect(second.json()).toEqual({ status: 'verification_sent' });
    expect(mailer.last('signup_existing_account')?.to).toBe(email);
  });

  it('refuses a wrong password and an unknown email with the same error', async () => {
    const wrong = await post('sign-in-password', { email, password: 'not the password 123' });
    expect(wrong.statusCode).toBe(401);
    const unknown = await post('sign-in-password', {
      email: 'nobody@example.com',
      password: PASSWORD,
    });
    expect(unknown.statusCode).toBe(401);
    // Same body for both (BR-F01-16), and the failures were recorded despite the error.
    expect(wrong.json()).toMatchObject({ errors: [{ code: 'INVALID_CREDENTIALS' }] });
    expect(unknown.json()).toMatchObject({ errors: [{ code: 'INVALID_CREDENTIALS' }] });
    expect((await events_('login.failed')).length).toBeGreaterThanOrEqual(2);
  });

  it('rejects a weak password with the reasons', async () => {
    const weak = await post('sign-up', signUpBody('weak@example.com', 'password1234'));
    expect(weak.statusCode).toBe(422);
    expect(weak.json()).toMatchObject({ errors: [{ code: 'PASSWORD_POLICY' }] });
  });

  it('verifies once, signs in on the same browser, and the token cannot be replayed', async () => {
    const token = verificationToken();
    const verified = await post('verify-email', { token }, jar);
    expect(verified.statusCode).toBe(200);
    const body = verified.json<{ signed_in: boolean; csrf_token: string; session_id: string }>();
    expect(body.signed_in).toBe(true);
    expect(body.session_id).toMatch(/^ses_/);
    expect(jar.has('session')).toBe(true);

    const replay = await post('verify-email', { token });
    expect(replay.statusCode).toBe(400);
    expect(replay.json()).toMatchObject({ errors: [{ code: 'TOKEN_INVALID' }] });
  });

  it('does not sign in when the link opens in another browser', async () => {
    await post('sign-up', signUpBody('bo@example.com'));
    const verified = await post('verify-email', { token: verificationToken() });
    expect(verified.json()).toMatchObject({ status: 'verified', signed_in: false });
  });

  it('signs out only with the CSRF token and an allowed origin, then the session is dead', async () => {
    const signedIn = new Map<string, string>([['cdid', jar.get('cdid') ?? '']]);
    const login = await post('sign-in-password', { email, password: PASSWORD }, signedIn);
    expect(login.statusCode).toBe(200);
    const { csrf_token: csrf } = login.json<{ csrf_token: string }>();

    const noCsrf = await post('sign-out', {}, signedIn, { origin: ORIGIN });
    expect(noCsrf.statusCode).toBe(403);
    const badOrigin = await post('sign-out', {}, signedIn, {
      origin: 'https://evil.example',
      'x-csrf-token': csrf,
    });
    expect(badOrigin.statusCode).toBe(403);

    const out = await post('sign-out', {}, signedIn, { origin: ORIGIN, 'x-csrf-token': csrf });
    expect(out.statusCode).toBe(200);
    expect(signedIn.has('session')).toBe(false);

    const again = await post('sign-out', {}, new Map(), { origin: ORIGIN });
    expect(again.statusCode).toBe(401);
    expect(events.published.map((e) => e.type)).toContain('user.session_revoked');
  });
});

describe('resend verification', () => {
  it('invalidates nothing silently: a new link is mailed only for unverified accounts', async () => {
    await post('sign-up', signUpBody('cy@example.com'));
    const before = mailer.sent.length;
    expect((await post('resend-verification', { email: 'cy@example.com' })).statusCode).toBe(200);
    expect(mailer.sent.length).toBe(before + 1);
    expect((await post('resend-verification', { email: 'ghost@example.com' })).statusCode).toBe(
      200,
    );
    expect(mailer.sent.length).toBe(before + 1);
  });
});
