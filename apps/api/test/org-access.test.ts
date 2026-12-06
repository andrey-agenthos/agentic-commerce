import 'reflect-metadata';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import type { EnforcedSsoConnection, SsoDirectory } from '@commerce/auth';
import { db, eq, runInScope, schema } from '@commerce/db';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Browser,
  errorCode,
  signUp,
  startAccountApp,
  totpCode,
  userId,
  type AccountApp,
} from './support/account-app.js';

/** A directory the tests control: organization raw id -> enforcing connection. */
class TestSso implements SsoDirectory {
  readonly enforced = new Map<string, EnforcedSsoConnection>();
  enforcedFor(organizationId: string): Promise<EnforcedSsoConnection | null> {
    return Promise.resolve(this.enforced.get(organizationId) ?? null);
  }
  enforcedConnectionsFor(): Promise<[]> {
    return Promise.resolve([]);
  }
}

const sso = new TestSso();
let test: AccountApp;
beforeAll(async () => {
  test = await startAccountApp({ sso });
});
afterAll(async () => {
  await test.close();
});

type Rec = Record<string, unknown>;
let counter = 0;

type Fixture = { browser: Browser; email: string; uid: string; orgPublic: string; orgId: string };

/** A signed-in user who owns a fresh organization. */
async function owner(): Promise<Fixture> {
  counter += 1;
  test.clock.now = new Date();
  const email = `owner${String(counter)}@example.com`;
  const browser = new Browser(test);
  const uid = await signUp(test, browser, email);
  const created = await browser.post('/organization', {
    name: `Org ${String(counter)}`,
    default_region_code: 'eu-central',
  });
  if (created.status !== 201 && created.status !== 200)
    throw new Error(JSON.stringify(created.body));
  const orgPublic = created.body['id'] as string;
  return { browser, email, uid, orgPublic, orgId: decodePublicId('org', orgPublic) as string };
}

async function setPolicy(fx: Fixture, values: Partial<typeof schema.organization.$inferInsert>) {
  await runInScope({ kind: 'organization', organizationId: fx.orgId }, () =>
    db.update(schema.organization).set(values).where(eq(schema.organization.id, fx.orgId)),
  );
  test.access.invalidate(fx.orgId);
}

/** Calls an organization-scoped read as `fx` in its organization. */
async function inOrg(fx: Fixture, browser = fx.browser) {
  browser.organization = fx.orgPublic;
  return browser.get(`/organization/${fx.orgPublic}`);
}

async function enrollTotp(browser: Browser): Promise<string> {
  const start = await browser.post('/me/mfa-totp-enroll-start');
  const secret = start.body['secret_base32'] as string;
  const done = await browser.post('/me/mfa-totp-enroll-verify', {
    factor_id: start.body['factor_id'],
    code: totpCode(test, secret),
  });
  if (done.status !== 200) throw new Error(JSON.stringify(done.body));
  return secret;
}

describe('organization session policy (F01.8, AC-F01-16)', () => {
  it('asks for a fresh sign-in after the organization idle time, and only for that organization', async () => {
    const a = await owner();
    const b = await owner();
    await setPolicy(a, { session_idle_timeout_minutes: 15 });
    // The same person also belongs to organization B, which has no policy.
    const joined = await a.browser.post('/organization', {
      name: 'Second',
      default_region_code: 'eu-central',
    });
    const second = joined.body['id'] as string;
    expect((await inOrg(a)).status).toBe(200);

    test.clock.advance(20 * 60_000);
    test.access.invalidate(a.orgId);
    const stale = await inOrg(a);
    expect(stale.status).toBe(401);
    expect(errorCode(stale)).toBe('SESSION_REAUTH_REQUIRED');

    a.browser.organization = second;
    const other = await a.browser.get(`/organization/${second}`);
    expect(other.status).toBe(200);
    void b;
  });
});

describe('IP allowlist (AC-F01-24)', () => {
  it('refuses an address outside the list and records org_access.denied', async () => {
    const fx = await owner();
    await setPolicy(fx, { ip_allowlist: ['203.0.113.0/24'] });
    fx.browser.ip = '198.51.100.7';
    const denied = await inOrg(fx);
    expect(errorCode(denied)).toBe('IP_NOT_ALLOWED');

    fx.browser.ip = '203.0.113.9';
    test.access.invalidate(fx.orgId);
    expect((await inOrg(fx)).status).toBe(200);

    const events = await runInScope({ kind: 'platform' }, () =>
      db.select().from(schema.securityEvent),
    );
    expect(events.some((e) => e.type === 'org_access.denied' && e.user_account_id === fx.uid)).toBe(
      true,
    );
  });
});

describe('required two-step verification (AC-F01-23, AC-F01-44)', () => {
  it('warns during the grace period and refuses after the deadline', async () => {
    const fx = await owner();
    await setPolicy(fx, {
      mfa_required: true,
      mfa_required_since: new Date(test.clock.now),
      mfa_grace_period_days: 7,
    });

    const switched = await fx.browser.post('/me/switch-organization', {
      organization_id: fx.orgPublic,
    });
    expect(switched.status).toBe(200);
    const access = switched.body['access'] as { ok: boolean; warnings: { code: string }[] };
    expect(access.ok).toBe(true);
    expect(access.warnings[0]?.code).toBe('MFA_ENROLLMENT_DUE');

    const eightDaysAgo = new Date(test.clock.now.getTime() - 8 * 86_400_000);
    await runInScope({ kind: 'organization', organizationId: fx.orgId }, () =>
      db.update(schema.organizationMember).set({ joined_at: eightDaysAgo }),
    );
    await setPolicy(fx, { mfa_required_since: eightDaysAgo });
    const late = await inOrg(fx);
    expect(errorCode(late), JSON.stringify(late.body)).toBe('MFA_ENROLLMENT_REQUIRED');
  });

  it('refuses to remove the last factor while an organization requires it (AC-F01-44)', async () => {
    const fx = await owner();
    await enrollTotp(fx.browser);
    await setPolicy(fx, {
      mfa_required: true,
      mfa_required_since: new Date(test.clock.now),
      mfa_grace_period_days: 0,
    });
    test.clock.advance(1000);

    const list = await fx.browser.get('/me');
    const factors = (list.body['mfa'] as { factors: Rec[] }).factors;
    expect(factors).toHaveLength(1);
    const removed = await fx.browser.call(
      'DELETE',
      `/me/mfa-factors/${String(factors[0]?.['id'])}`,
    );
    expect(removed.status).toBeGreaterThanOrEqual(400);
    const after = await fx.browser.get('/me');
    expect((after.body['mfa'] as { factors: Rec[] }).factors).toHaveLength(1);
  });
});

describe('single sign-on enforcement (BR-F01-58, AC-F02-10)', () => {
  it('refuses a password session with SSO_REQUIRED and lets an owner use the break-glass', async () => {
    const fx = await owner();
    const connectionRaw = randomUUID();
    sso.enforced.set(fx.orgId, {
      id: connectionRaw,
      publicId: encodePublicId('sso', connectionRaw),
      startUrl: 'https://idp.example.test/start',
      allowOwnerBypass: false,
    });
    test.access.invalidate(fx.orgId);
    const denied = await inOrg(fx);
    expect(denied.status).toBe(403);
    expect(errorCode(denied)).toBe('SSO_REQUIRED');

    // The same session counts as SSO once it carries the connection.
    await runInScope({ kind: 'platform' }, () =>
      db
        .update(schema.userSession)
        .set({ sso_connection_id: connectionRaw })
        .where(eq(schema.userSession.user_account_id, fx.uid)),
    );
    test.access.invalidate(fx.orgId);
    expect((await inOrg(fx)).status).toBe(200);
  });

  it('allows an owner with two-step verification past it when the connection permits (break-glass)', async () => {
    const fx = await owner();
    const secret = await enrollTotp(fx.browser);
    const connectionRaw = randomUUID();
    sso.enforced.set(fx.orgId, {
      id: connectionRaw,
      publicId: encodePublicId('sso', connectionRaw),
      startUrl: 'https://idp.example.test/start',
      allowOwnerBypass: true,
    });
    test.access.invalidate(fx.orgId);
    // Sessions that signed in before the factor existed are aal 1; sign in again with the code.
    const again = new Browser(test);
    again.jar.set('cdid', fx.browser.jar.get('cdid') ?? '');
    const pending = await again.post('/auth/sign-in-password', {
      email: fx.email,
      password: 'violet-anchor-mosaic-7142',
    });
    expect(pending.body['mfa_token']).toBeTruthy();
    test.clock.advance(31_000);
    const done = again.adopt(
      await again.post('/auth/mfa-verify', {
        mfa_token: pending.body['mfa_token'],
        method: 'totp',
        code: totpCode(test, secret),
      }),
    );
    expect(done.status).toBe(200);
    expect((await inOrg(fx, again)).status).toBe(200);
    // The password-only session of the same owner is still refused.
    expect(errorCode(await inOrg(fx))).toBe('SSO_REQUIRED');
    const events = await runInScope({ kind: 'platform' }, () =>
      db.select().from(schema.securityEvent),
    );
    expect(
      events.some((e) => e.type === 'org_access.sso_break_glass' && e.user_account_id === fx.uid),
    ).toBe(true);
  });

  it('refuses invitation acceptance without the SSO session, then accepts with it (AC-F02-10)', async () => {
    const fx = await owner();
    const invited = new Browser(test);
    const inviteeEmail = 'invitee@sso.test';
    const inviteeId = await signUp(test, invited, inviteeEmail);
    const memberRole = await runInScope({ kind: 'organization', organizationId: fx.orgId }, () =>
      db.select().from(schema.role).where(eq(schema.role.key, 'member')),
    );
    const roleId = encodePublicId('rol', memberRole[0]?.id as string);
    fx.browser.organization = fx.orgPublic;
    const created = await fx.browser.post('/invitation', {
      emails: [inviteeEmail],
      assignments: [{ role_id: roleId, scope_type: 'organization' }],
    });
    expect(created.body).toMatchObject({});
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const token = new URL(
      String(test.mailer.last('member_invitation')?.params['accept_url']),
    ).searchParams.get('token');

    const connectionRaw = randomUUID();
    sso.enforced.set(fx.orgId, {
      id: connectionRaw,
      publicId: encodePublicId('sso', connectionRaw),
      startUrl: 'https://idp.example.test/start',
      allowOwnerBypass: true,
    });
    const refused = await invited.post('/invitation/accept', { token });
    expect(errorCode(refused)).toBe('SSO_REQUIRED');

    await runInScope({ kind: 'platform' }, () =>
      db
        .update(schema.userSession)
        .set({ sso_connection_id: connectionRaw })
        .where(eq(schema.userSession.user_account_id, inviteeId)),
    );
    const accepted = await invited.post('/invitation/accept', { token });
    expect(accepted.status).toBe(200);
    void userId;
  });
});
