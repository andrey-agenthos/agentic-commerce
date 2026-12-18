import { MemoryAbuseStore, StaticBreachChecker } from '@commerce/auth';
import { db, eq, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F14.3 storefront authentication over HTTP with a publishable key and `X-Customer-Token`:
 * register, confirm, sign in, lockout, sessions, password reset/set/change, email change, rate
 * limits, no account enumeration, and the staff actions. AC-F14-01, 03, 04, 05, 07.
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
/** The clock of the customer module and its abuse counters; tests move it forward. */
let offsetMs = 0;
const now = () => new Date(Date.now() + offsetMs);
const advance = (ms: number) => {
  offsetMs += ms;
};

const BREACHED = 'correct horse battery staple';
const PASSWORD = 'Plavi konj 2026!';

let ipSequence = 10;
/** A fresh client address, so per-IP buckets of one test never touch another. */
const nextIp = () => `198.51.100.${String((ipSequence += 1))}`;

type Result = { status: number; body: Json };

async function sf(
  path: string,
  body: Json,
  options: {
    token?: string;
    ip?: string;
    method?: 'POST' | 'GET';
    key?: string;
    shopperIp?: string;
  } = {},
): Promise<Result> {
  const response = await app.app.inject({
    method: options.method ?? 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: options.ip ?? '203.0.113.50',
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${options.key ?? pk}`,
      'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605.1.15',
      ...(options.token ? { 'x-customer-token': options.token } : {}),
      ...(options.shopperIp === undefined ? {} : { 'x-shopper-ip': options.shopperIp }),
    },
    payload: body,
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

const adminCall = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: Json) =>
  app.call(admin, method, url, body);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) => errorOf(result)?.code;

let sequence = 0;
const newEmail = (prefix = 'shopper') =>
  `${prefix}.${String((sequence += 1))}.${String(Date.now())}@example.com`;

type SignedIn = {
  token: string;
  session_id: string;
  expires_at: string;
  absolute_expires_at: string;
  customer: { id: string; email: string; is_email_confirmed: boolean; is_guest_profile: boolean };
};
type Registered = {
  customer: SignedIn['customer'];
  requires_confirmation: boolean;
  tokens: Omit<SignedIn, 'customer'> | null;
};

/** The data of the events of `type` about `customerId`, oldest first. */
async function eventData(type: string, customerId: string): Promise<Json[]> {
  const rows = await app.eventsOf(type);
  return rows
    .map((row) => row.data as Json)
    .filter((data) => data['customer_id'] === customerId || data['id'] === customerId);
}

async function register(extra: Json = {}, ip = nextIp()): Promise<Registered> {
  return ok<Registered>(
    await sf(
      '/customer/register',
      { email: newEmail(), password: PASSWORD, channel: channel.id, ...extra },
      { ip },
    ),
  );
}

async function signIn(email: string, password = PASSWORD, ip = nextIp()): Promise<Result> {
  return sf('/customer/token-create', { email, password }, { ip });
}

/** A registered, confirmed customer with a session. */
async function confirmedShopper(): Promise<SignedIn & { email: string }> {
  const email = newEmail('confirmed');
  const made = await register({ email });
  const [requested] = await eventData('customer.confirmation_requested', made.customer.id);
  const confirmed = ok<{ customer: SignedIn['customer']; tokens: Omit<SignedIn, 'customer'> }>(
    await sf('/customer/confirm-account', { token: requested?.['token'] }),
  );
  return { ...confirmed.tokens, customer: confirmed.customer, email };
}

async function publishable(): Promise<string> {
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  return generated.token;
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'customer-auth',
    customers: {
      abuse: new MemoryAbuseStore(() => now().getTime()),
      breach: new StaticBreachChecker(new Map([[BREACHED, 3_000_000]])),
      now,
    },
  });
  channel = await app.seedChannel('BA', 'BAM');
  admin = await app.seedKey([
    'customers:read',
    'customers:write',
    'customers:configure',
    'settings:read',
  ]);
  pk = await publishable();
  ok(
    await adminCall('PATCH', '/customer-account-settings', {
      allowed_redirect_urls: ['https://shop.example.com/account'],
    }),
  );
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('registration and confirmation', () => {
  it('AC-F14-01: without sign-in before confirmation, registration returns no tokens and emits the confirmation token', async () => {
    ok(
      await adminCall('PATCH', '/customer-account-settings', {
        allow_login_without_confirmation: false,
      }),
    );
    try {
      const email = newEmail('ac01');
      const made = await register({ email, first_name: 'Anna' });
      expect(made.tokens).toBeNull();
      expect(made.requires_confirmation).toBe(true);
      expect(made.customer.is_guest_profile).toBe(false);
      expect(made.customer.is_email_confirmed).toBe(false);
      expect(await eventData('customer.created', made.customer.id)).toHaveLength(1);
      const [requested] = await eventData('customer.confirmation_requested', made.customer.id);
      expect(typeof requested?.['token']).toBe('string');
      expect(String(requested?.['token']).length).toBeGreaterThanOrEqual(40);

      // Signing in before confirmation is refused, and the right password is required to learn it.
      expect(code(await signIn(email, 'wrong password!!'))).toBe('INVALID_CREDENTIALS');
      expect(code(await signIn(email))).toBe('EMAIL_NOT_CONFIRMED');

      // The refused sign-in sent a new link (F14 §8.6), which voids the first one (BR-F14-20).
      const resent = await eventData('customer.confirmation_requested', made.customer.id);
      expect(resent).toHaveLength(2);
      expect(code(await sf('/customer/confirm-account', { token: requested?.['token'] }))).toBe(
        'INVALID_TOKEN',
      );
      const latest = resent[1]?.['token'];
      const confirmed = ok<{ customer: SignedIn['customer']; tokens: { token: string } }>(
        await sf('/customer/confirm-account', { token: latest }),
      );
      expect(confirmed.customer.is_email_confirmed).toBe(true);
      expect(confirmed.tokens.token.length).toBeGreaterThan(20);
      expect(await eventData('customer.account_confirmed', made.customer.id)).toHaveLength(1);
      // BR-F14-20: single use.
      expect(code(await sf('/customer/confirm-account', { token: latest }))).toBe('INVALID_TOKEN');
      ok(await signIn(email));
    } finally {
      ok(
        await adminCall('PATCH', '/customer-account-settings', {
          allow_login_without_confirmation: true,
        }),
      );
    }
  });

  it('signs in at once when the store allows it, and hashes with argon2id m=19456,t=2,p=1 (BR-F14-16)', async () => {
    const made = await register();
    expect(made.requires_confirmation).toBe(true);
    expect(made.tokens?.token).toBeTruthy();
    const hashes = await app.inEnvironment(() =>
      db
        .select({
          hash: schema.customerIdentity.password_hash,
          algo: schema.customerIdentity.password_algo,
        })
        .from(schema.customerIdentity)
        .innerJoin(
          schema.customerLogin,
          eq(schema.customerLogin.id, schema.customerIdentity.customer_login_id),
        )
        .where(sql`${schema.customerLogin.email} = ${made.customer.email}`),
    );
    expect(hashes).toHaveLength(1);
    expect(hashes[0]?.algo).toBe('argon2id');
    expect(hashes[0]?.hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(hashes[0]?.hash).not.toContain(PASSWORD);
  });

  it('applies the password policy (BR-F14-17) and refuses a registered email', async () => {
    const email = newEmail('policy');
    const attempt = (password: string) =>
      sf('/customer/register', { email, password, channel: channel.id }, { ip: nextIp() });
    expect(code(await attempt('short1!'))).toBe('PASSWORD_TOO_SHORT');
    expect(code(await attempt('x'.repeat(129)))).toBe('PASSWORD_TOO_LONG');
    expect(code(await attempt(`${email.split('@')[0] ?? ''}-2026`))).toBe(
      'PASSWORD_SIMILAR_TO_EMAIL',
    );
    expect(code(await attempt(BREACHED))).toBe('PASSWORD_BREACHED');
    // No composition rules: a long lowercase passphrase is fine.
    ok(await attempt('ovo je sasvim dobra lozinka'));
    expect(code(await attempt(PASSWORD))).toBe('EMAIL_ALREADY_REGISTERED');
  });

  it('checks redirect URLs against the allow-list by parsed prefix (BR-F14-22)', async () => {
    const attempt = (redirect: string) => register({ redirect_url: redirect }).catch(() => null);
    expect(await attempt('https://shop.example.com/account/confirm')).not.toBeNull();
    for (const bad of [
      'https://shop.example.com.evil.test/account',
      'https://evil.test/?https://shop.example.com/account',
      'http://shop.example.com/account',
      'https://shop.example.com/accounting',
    ]) {
      const result = await sf(
        '/customer/register',
        { email: newEmail('redirect'), password: PASSWORD, channel: channel.id, redirect_url: bad },
        { ip: nextIp() },
      );
      expect(code(result), bad).toBe('INVALID_REDIRECT_URL');
    }
  });

  it('claims a guest profile only after the email is proven (F14 §8.9)', async () => {
    const email = newEmail('guest');
    const guestId = newId();
    await app.inEnvironment(() =>
      db.insert(schema.customer).values({
        id: guestId,
        environment_id: app.env.id,
        email,
        is_guest_profile: true,
        source: 'checkout_guest',
      }),
    );
    const made = await register({ email, first_name: 'Gost' });
    expect(made.customer.is_guest_profile).toBe(true);
    expect(made.tokens).toBeNull();
    expect(made.requires_confirmation).toBe(true);
    expect(code(await signIn(email))).toBe('EMAIL_NOT_CONFIRMED');
    const [requested] = (
      await eventData('customer.confirmation_requested', made.customer.id)
    ).slice(-1);
    const confirmed = ok<{ customer: SignedIn['customer'] }>(
      await sf('/customer/confirm-account', { token: requested?.['token'] }),
    );
    expect(confirmed.customer.is_guest_profile).toBe(false);
    expect(confirmed.customer.id).toBe(made.customer.id);
    const claimed = await eventData('customer.account_claimed', made.customer.id);
    expect(claimed).toEqual([{ customer_id: made.customer.id, orders_linked: 0 }]);
  });
});

describe('sign-in, lockout and enumeration', () => {
  it('answers an unknown email exactly like a wrong password (BR-F14-18)', async () => {
    const shopper = await confirmedShopper();
    const unknown = await signIn(newEmail('nobody'));
    const wrong = await signIn(shopper.email, 'not the password!');
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(errorOf(unknown)).toEqual(errorOf(wrong));
  });

  it('AC-F14-03: locks after the threshold and refuses even the right password while locked', async () => {
    const shopper = await confirmedShopper();
    const ip = nextIp();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // Spread over time so the per-email rate limit (10/min) is not what refuses.
      advance(7_000);
      expect(code(await signIn(shopper.email, `wrong ${String(attempt)} password`, ip))).toBe(
        'INVALID_CREDENTIALS',
      );
    }
    advance(7_000);
    expect(code(await signIn(shopper.email, PASSWORD, ip))).toBe('INVALID_CREDENTIALS');
    const timeline = ok<{ items: { type: string }[] }>(
      await adminCall('GET', `/customer/${shopper.customer.id}/timeline`),
    );
    expect(timeline.items.map((item) => item.type)).toContain('login_locked');

    // The lock ends after lockout_minutes (15).
    advance(16 * 60_000);
    ok(await signIn(shopper.email, PASSWORD, ip));
  });

  it('lets staff unlock a locked account', async () => {
    const shopper = await confirmedShopper();
    const ip = nextIp();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      advance(7_000);
      await signIn(shopper.email, `nope ${String(attempt)} nope`, ip);
    }
    advance(7_000);
    expect(code(await signIn(shopper.email, PASSWORD, ip))).toBe('INVALID_CREDENTIALS');
    ok(await adminCall('POST', `/customer/${shopper.customer.id}/unlock`, {}));
    ok(await signIn(shopper.email, PASSWORD, ip));
  });

  it('rate-limits sign-in per email (10/min) and registration per IP (10/h)', async () => {
    const email = newEmail('limited');
    const results: (string | undefined)[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      results.push(code(await signIn(email, 'whatever password', nextIp())));
    }
    expect(results.slice(0, 10).every((c) => c === 'INVALID_CREDENTIALS')).toBe(true);
    expect(results[10]).toBe('RATE_LIMITED');

    const ip = nextIp();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await sf(
        '/customer/register',
        { email: newEmail('r'), password: 'x', channel: channel.id },
        { ip },
      );
    }
    const refused = await sf(
      '/customer/register',
      { email: newEmail('r'), password: PASSWORD, channel: channel.id },
      { ip },
    );
    expect(code(refused)).toBe('RATE_LIMITED');
    advance(3_600_000);
  });
});

describe('the shopper address from a storefront server (BR-F04-10a)', () => {
  const SERVER = '192.0.2.10';
  const registerAs = (key: string, shopperIp: string) =>
    sf(
      '/customer/register',
      { email: newEmail('srv'), password: PASSWORD, channel: channel.id },
      { ip: SERVER, key, shopperIp },
    );

  it('counts each shopper of a server key in its own per-IP bucket', async () => {
    const server = await app.seedKey([]);
    const first = nextIp();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      ok(await registerAs(server, first));
    }
    expect(code(await registerAs(server, first))).toBe('RATE_LIMITED');
    // Another shopper behind the same server is not refused.
    ok(await registerAs(server, nextIp()));
    ok(await registerAs(server, '2001:db8::7'));
    advance(3_600_000);
  });

  it('ignores the header from a publishable key, which a browser holds', async () => {
    const browser = nextIp();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      ok(
        await sf(
          '/customer/register',
          { email: newEmail('pk'), password: PASSWORD, channel: channel.id },
          { ip: browser, shopperIp: nextIp() },
        ),
      );
    }
    const refused = await sf(
      '/customer/register',
      { email: newEmail('pk'), password: PASSWORD, channel: channel.id },
      { ip: browser, shopperIp: nextIp() },
    );
    expect(code(refused)).toBe('RATE_LIMITED');
    advance(3_600_000);
  });

  it('refuses an address that is not an IP', async () => {
    const refused = await registerAs(await app.seedKey([]), 'shop, 10.0.0.1');
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({ code: 'INVALID', field: 'X-Shopper-IP' });
  });
});

describe('sessions', () => {
  it('AC-F14-04: a revoked token fails with CUSTOMER_TOKEN_INVALID and never works again', async () => {
    const shopper = await confirmedShopper();
    const verified = ok(await sf('/customer/token-verify', { token: shopper.token }));
    expect(verified['valid']).toBe(true);
    expect(verified['customer_id']).toBe(shopper.customer.id);

    expect(ok(await sf('/customer/token-revoke', {}, { token: shopper.token }))['revoked']).toBe(1);
    const next = await sf('/customer/token-revoke', {}, { token: shopper.token });
    expect(next.status).toBe(401);
    expect(code(next)).toBe('CUSTOMER_TOKEN_INVALID');
    expect(code(await sf('/customer/token-revoke', {}, { token: shopper.token }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
    expect(ok(await sf('/customer/token-verify', { token: shopper.token }))['valid']).toBe(false);
  });

  it('AC-F14-05: disabling a customer fails the next request with ACCOUNT_DISABLED', async () => {
    const shopper = await confirmedShopper();
    const second = ok<SignedIn>(await signIn(shopper.email));
    ok(await adminCall('POST', `/customer/${shopper.customer.id}/disable`, { reason: 'fraud' }));
    expect(code(await sf('/customer/token-revoke', {}, { token: shopper.token }))).toBe(
      'ACCOUNT_DISABLED',
    );
    expect(code(await sf('/customer/token-revoke', {}, { token: second.token }))).toBe(
      'ACCOUNT_DISABLED',
    );
    const live = await app.inEnvironment(() =>
      db
        .select({ reason: schema.customerSession.revoked_reason })
        .from(schema.customerSession)
        .innerJoin(schema.customer, eq(schema.customer.id, schema.customerSession.customer_id))
        .where(sql`${schema.customer.email} = ${shopper.email}`),
    );
    expect(live.every((row) => row.reason === 'disabled')).toBe(true);
    // The right password now says the account is disabled.
    expect(code(await signIn(shopper.email))).toBe('ACCOUNT_DISABLED');
    // Enabling it again does not bring the ended sessions back.
    ok(await adminCall('POST', `/customer/${shopper.customer.id}/enable`, {}));
    expect(code(await sf('/customer/token-revoke', {}, { token: second.token }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
  });

  it('expires a session after its lifetime and slides the expiry on use (BR-F14-24)', async () => {
    const shopper = await confirmedShopper();
    expect(code(await sf('/customer/token-revoke', {}, { token: 'x'.repeat(43) }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
    // A request a minute later moves expires_at forward.
    const fresh = ok<SignedIn>(await signIn(shopper.email));
    advance(61_000);
    await sf(
      '/customer/password-change',
      { old_password: 'wrong wrong wrong', new_password: PASSWORD },
      { token: fresh.token },
    );
    const [row] = await app.inEnvironment(() =>
      db
        .select({ expires: schema.customerSession.expires_at })
        .from(schema.customerSession)
        .where(eq(schema.customerSession.token, fresh.token)),
    );
    expect(row && row.expires.toISOString() > fresh.expires_at).toBe(true);
    // 31 days later (beyond session_ttl_days) the token is dead.
    advance(31 * 86_400_000);
    expect(code(await sf('/customer/token-revoke', {}, { token: fresh.token }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
  });

  it('lists and ends sessions from the dashboard', async () => {
    const shopper = await confirmedShopper();
    ok(await signIn(shopper.email));
    const listed = ok<{ items: { id: string; auth_method: string }[] }>(
      await adminCall('GET', `/customer/${shopper.customer.id}/sessions-list`),
    );
    // Registration, confirmation and the sign-in each started one.
    expect(listed.items.length).toBe(3);
    const one = ok(
      await adminCall('POST', `/customer/${shopper.customer.id}/sessions-revoke`, {
        session_id: shopper.session_id,
      }),
    );
    expect(one['revoked']).toBe(1);
    expect(code(await sf('/customer/token-revoke', {}, { token: shopper.token }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
    const rest = ok(
      await adminCall('POST', `/customer/${shopper.customer.id}/sessions-revoke`, {}),
    );
    expect(rest['revoked']).toBe(2);
  });
});

describe('passwords and email', () => {
  it('AC-F14-07: a reset request for an unknown email is accepted and emits nothing', async () => {
    const before = (await app.eventsOf('customer.password_reset_requested')).length;
    const result = ok(
      await sf(
        '/customer/password-reset-request',
        { email: newEmail('ghost'), channel: channel.id },
        { ip: nextIp() },
      ),
    );
    expect(result).toEqual({ accepted: true });
    expect((await app.eventsOf('customer.password_reset_requested')).length).toBe(before);
  });

  it('resets the password with a single-use link; a newer link voids the older; every session ends', async () => {
    const shopper = await confirmedShopper();
    const request = () =>
      sf(
        '/customer/password-reset-request',
        {
          email: shopper.email,
          channel: channel.id,
          redirect_url: 'https://shop.example.com/account/reset',
        },
        { ip: nextIp() },
      );
    ok(await request());
    ok(await request());
    const sent = await eventData('customer.password_reset_requested', shopper.customer.id);
    expect(sent).toHaveLength(2);
    const [older, newer] = sent;
    expect(String(newer?.['reset_url'])).toContain('https://shop.example.com/account/reset?token=');
    expect(newer?.['requested_by']).toBe('customer');

    expect(
      code(
        await sf('/customer/password-reset-confirm', {
          token: older?.['token'],
          new_password: 'Nova lozinka 2027',
        }),
      ),
    ).toBe('INVALID_TOKEN');
    const reset = ok<SignedIn>(
      await sf('/customer/password-reset-confirm', {
        token: newer?.['token'],
        new_password: 'Nova lozinka 2027',
      }),
    );
    expect(code(await sf('/customer/token-revoke', {}, { token: shopper.token }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
    ok(await sf('/customer/token-revoke', {}, { token: reset.token }));
    expect(code(await signIn(shopper.email))).toBe('INVALID_CREDENTIALS');
    ok(await signIn(shopper.email, 'Nova lozinka 2027'));
    expect(
      code(
        await sf('/customer/password-reset-confirm', {
          token: newer?.['token'],
          new_password: 'Treca lozinka 2028',
        }),
      ),
    ).toBe('INVALID_TOKEN');
  });

  it('expires a reset link after 60 minutes', async () => {
    const shopper = await confirmedShopper();
    ok(
      await sf(
        '/customer/password-reset-request',
        { email: shopper.email, channel: channel.id },
        { ip: nextIp() },
      ),
    );
    const [sent] = await eventData('customer.password_reset_requested', shopper.customer.id);
    advance(61 * 60_000);
    expect(
      code(
        await sf('/customer/password-reset-confirm', {
          token: sent?.['token'],
          new_password: 'Nova lozinka 2027',
        }),
      ),
    ).toBe('TOKEN_EXPIRED');
  });

  it('changes the password with the old one, ending the other sessions', async () => {
    const shopper = await confirmedShopper();
    const other = ok<SignedIn>(await signIn(shopper.email));
    expect(
      code(
        await sf(
          '/customer/password-change',
          { old_password: 'not it at all', new_password: 'Nova lozinka 2027' },
          { token: shopper.token },
        ),
      ),
    ).toBe('INVALID_CREDENTIALS');
    const changed = ok<SignedIn>(
      await sf(
        '/customer/password-change',
        { old_password: PASSWORD, new_password: 'Nova lozinka 2027' },
        { token: shopper.token },
      ),
    );
    expect(code(await sf('/customer/token-revoke', {}, { token: other.token }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
    ok(await sf('/customer/token-revoke', {}, { token: changed.token }));
    expect(await eventData('customer.password_changed', shopper.customer.id)).toHaveLength(1);
  });

  it('moves the account to a new email only after the new address confirms', async () => {
    const shopper = await confirmedShopper();
    const taken = await confirmedShopper();
    expect(
      code(
        await sf(
          '/customer/email-change-request',
          { new_email: taken.email, password: PASSWORD, channel: channel.id },
          { token: shopper.token, ip: nextIp() },
        ),
      ),
    ).toBe('EMAIL_ALREADY_REGISTERED');
    const target = newEmail('moved');
    ok(
      await sf(
        '/customer/email-change-request',
        { new_email: target, password: PASSWORD, channel: channel.id },
        { token: shopper.token, ip: nextIp() },
      ),
    );
    const [requested] = await eventData('customer.email_change_requested', shopper.customer.id);
    expect(requested?.['new_email']).toBe(target);
    ok(await signIn(shopper.email));
    const moved = ok<SignedIn>(
      await sf('/customer/email-change-confirm', { token: requested?.['token'] }),
    );
    expect(moved.customer.email).toBe(target);
    expect(code(await sf('/customer/token-revoke', {}, { token: shopper.token }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
    expect(code(await signIn(shopper.email))).toBe('INVALID_CREDENTIALS');
    ok(await signIn(target));
  });

  it('invites a customer created by staff to set a password', async () => {
    const created = ok<{ id: string; email: string }>(
      await adminCall('POST', '/customer', { email: newEmail('invited') }),
      201,
    );
    ok(
      await adminCall('POST', `/customer/${created.id}/send-set-password`, {
        channel_id: channel.id,
      }),
    );
    const [sent] = await eventData('customer.set_password_requested', created.id);
    const set = ok<SignedIn>(
      await sf('/customer/password-set', { token: sent?.['token'], password: 'Moja nova lozinka' }),
    );
    expect(set.customer.is_email_confirmed).toBe(true);
    ok(await signIn(created.email, 'Moja nova lozinka'));
  });
});

describe('account settings', () => {
  it('validates the settings and keeps a version', async () => {
    const current = ok<{ version: number; session_ttl_days: number }>(
      await adminCall('GET', '/customer-account-settings'),
    );
    expect(current.session_ttl_days).toBe(30);
    const bad = await adminCall('PATCH', '/customer-account-settings', {
      allowed_redirect_urls: ['http://shop.example.com/'],
    });
    expect(code(bad)).toBe('INVALID');
    expect(
      code(
        await adminCall('PATCH', '/customer-account-settings', {
          session_ttl_days: 60,
          session_absolute_days: 30,
        }),
      ),
    ).toBe('INVALID');
    const stale = await adminCall('PATCH', '/customer-account-settings', {
      lockout_minutes: 20,
      expected_version: current.version - 1,
    });
    expect(code(stale)).toBe('CONFLICT');
    const updated = ok<{ version: number; lockout_minutes: number }>(
      await adminCall('PATCH', '/customer-account-settings', { lockout_minutes: 15 }),
    );
    expect(updated.version).toBe(current.version + 1);
  });
});
