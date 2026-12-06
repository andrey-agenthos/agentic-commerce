import {
  base32Decode,
  createAuthRuntime,
  hotp,
  InMemoryDomainEvents,
  InMemoryMailer,
  totpStep,
  type AuthRuntime,
  type SsoDirectory,
} from '@commerce/auth';
import { closeDatabase, configureDatabase, db, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../../src/app.js';
import { AccessResolver } from '../../src/access/index.js';
import { AllowAllEntitlements } from '../../src/entitlements/ports.js';

export const PLATFORM = 'example.test';
export const HOST = `api.${PLATFORM}`;
export const ORIGIN = 'https://app.example.test';
export const PASSWORD = 'violet-anchor-mosaic-7142';

export type AccountApp = {
  app: NestFastifyApplication;
  database: TestDatabase;
  runtime: AuthRuntime;
  mailer: InMemoryMailer;
  events: InMemoryDomainEvents;
  access: AccessResolver;
  /** The clock of the auth runtime; move it with `clock.set`. */
  clock: { now: Date; advance(ms: number): void };
  close(): Promise<void>;
};

/** The real API with the real session authenticator, a mail and event recorder and a movable clock. */
export async function startAccountApp(
  options: { sso?: SsoDirectory; allowOwnerOnly?: boolean } = {},
): Promise<AccountApp> {
  const database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const mailer = new InMemoryMailer();
  const events = new InMemoryDomainEvents();
  const clock = {
    now: new Date(),
    advance(ms: number) {
      this.now = new Date(this.now.getTime() + ms);
    },
  };
  const runtime = createAuthRuntime({
    secret: 's'.repeat(40),
    apiBaseUrl: `https://${HOST}`,
    dashboardBaseUrl: ORIGIN,
    secureCookies: false,
    allowedOrigins: [ORIGIN],
    mailer,
    events,
    now: () => new Date(clock.now),
    ...(options.sso && { sso: options.sso }),
  });
  const access = new AccessResolver(new AllowAllEntitlements(), () => new Date(clock.now));
  const app = await createApp(
    { logLevel: 'silent', platformDomain: PLATFORM },
    { authRuntime: runtime, access },
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return {
    app,
    database,
    runtime,
    mailer,
    events,
    access,
    clock,
    close: async () => {
      await app.close();
      await closeDatabase();
      await database.stop();
    },
  };
}

export type Json = Record<string, unknown>;
export type Reply = { status: number; body: Json; headers: Record<string, unknown> };

/** One browser: a cookie jar, the CSRF token of its session and the organization it works in. */
export class Browser {
  readonly jar = new Map<string, string>();
  csrf: string | undefined;
  organization: string | undefined;
  ip = '127.0.0.1';
  userAgent =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';

  constructor(private readonly test: AccountApp) {}

  private remember(setCookie: string | string[] | undefined): void {
    for (const line of [setCookie ?? []].flat()) {
      const [pair = ''] = line.split(';');
      const [name = '', ...value] = pair.split('=');
      if (/max-age=0/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value.join('='));
    }
  }

  async call(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const mutating = method !== 'GET';
    const response = await this.test.app.inject({
      method,
      url: `/org/api${path}`,
      remoteAddress: this.ip,
      headers: {
        host: HOST,
        'user-agent': this.userAgent,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(mutating ? { origin: ORIGIN } : {}),
        ...(mutating && this.csrf ? { 'x-csrf-token': this.csrf } : {}),
        ...(this.organization ? { 'x-organization': this.organization } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { payload: body }),
    });
    this.remember(response.headers['set-cookie']);
    return {
      status: response.statusCode,
      body: response.body ? response.json<Json>() : {},
      headers: response.headers,
    };
  }

  get = (path: string, headers?: Record<string, string>) =>
    this.call('GET', path, undefined, headers);
  post = (path: string, body: object = {}, headers?: Record<string, string>) =>
    this.call('POST', path, body, headers);

  /** Takes over the CSRF token of a successful sign-in answer. */
  adopt(reply: Reply): Reply {
    const csrf = reply.body['csrf_token'];
    if (typeof csrf === 'string') this.csrf = csrf;
    return reply;
  }

  signedIn(): boolean {
    return this.jar.has('session');
  }
}

export const errorCode = (reply: Reply): string | undefined =>
  (reply.body['errors'] as { code: string }[] | undefined)?.[0]?.code;

/** Signs up, follows the verification link in the same browser (which signs in) and returns the user id. */
export async function signUp(
  test: AccountApp,
  browser: Browser,
  email: string,
  options: { fullName?: string } = {},
): Promise<string> {
  const reply = await browser.post('/auth/sign-up', {
    email,
    password: PASSWORD,
    full_name: options.fullName ?? 'Ana Petrović',
    accept_terms: true,
    terms_version: '2026-01',
    marketing_opt_in: false,
  });
  if (reply.status !== 200) throw new Error(`sign-up failed: ${JSON.stringify(reply.body)}`);
  const link = test.mailer.last('email_verification')?.params['verify_url'];
  const token = link === undefined ? null : new URL(link).searchParams.get('token');
  if (token === null) throw new Error('No verification email was sent.');
  const verified = browser.adopt(await browser.post('/auth/verify-email', { token }));
  if (verified.body['signed_in'] !== true) throw new Error('verification did not sign in');
  return userId(email);
}

export function userId(email: string): Promise<string> {
  return runInScope({ kind: 'platform' }, async () => {
    const rows = await db.select().from(schema.userAccount);
    const row = rows.find((r) => r.email === email);
    if (!row) throw new Error(`no user ${email}`);
    return row.id;
  });
}

/** The TOTP code for a base32 secret at the app's clock plus `steps` 30-second steps. */
export function totpCode(test: AccountApp, secretBase32: string, steps = 0): string {
  return hotp(base32Decode(secretBase32), totpStep(test.clock.now) + steps);
}

export async function securityEvents(type: string, userIdFilter?: string) {
  return runInScope({ kind: 'platform' }, async () => {
    const rows = await db.select().from(schema.securityEvent);
    return rows.filter(
      (r) => r.type === type && (userIdFilter === undefined || r.user_account_id === userIdFilter),
    );
  });
}
