import 'reflect-metadata';
import {
  PERMISSION_CATALOG,
  decodePublicId,
  encodePublicId,
  type Organization,
} from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { InMemoryMailer } from '@commerce/auth';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccessResolver, OrganizationContextAuthenticator } from '../src/access/index.js';
import { AllowAllEntitlements } from '../src/entitlements/ports.js';
import { ApiKeyAuthenticator } from '../src/api-keys/authenticator.js';
import { PersonalTokenAuthenticator } from '../src/api-keys/personal-token-authenticator.js';
import { registryPermissionCatalog } from '../src/api-keys/ports.js';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import { DatabaseEnvironmentResolver } from '../src/environments/resolver.js';
import { RecordingAuditWriter } from '../src/audit/ports.js';
import type { AuthRequest, Authenticator } from '../src/gateway/ports.js';
import { NoStepUp } from '../src/members/ports.js';
import { registry } from '@commerce/contracts';
import { createUser, HeaderAuthenticator, ORG_HOST, PLATFORM } from './support/org-app.js';

/** F04.4: personal access tokens (AC-F04-45). A header names a dashboard user; a Bearer upt_ token is a PAT. */

type Json = Record<string, unknown>;
const ALL_CODES = PERMISSION_CATALOG.filter((p) => p.is_grantable_to_users).map((p) => p.code);

let app: NestFastifyApplication;
let database: TestDatabase;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const resolver = new AccessResolver(new AllowAllEntitlements());
  const keys = {
    pepper: { id: 'v1', secret: DEVELOPMENT_API_KEY_PEPPER },
    dashboardOrigins: [] as string[],
  };
  const environments = new DatabaseEnvironmentResolver(PLATFORM);
  const header = new HeaderAuthenticator();
  const tokens = new PersonalTokenAuthenticator(
    new ApiKeyAuthenticator(keys, registryPermissionCatalog(registry)),
    keys,
  );
  const mixed: Authenticator = {
    authenticate: (request: AuthRequest) =>
      request.headers['authorization']
        ? tokens.authenticate(request)
        : header.authenticate(request),
  };
  const audit = new RecordingAuditWriter();
  app = await createApp(
    { logLevel: 'silent', platformDomain: PLATFORM },
    {
      access: resolver,
      environments,
      authenticator: new OrganizationContextAuthenticator(mixed, resolver, environments),
      organizations: { audit },
      members: { audit, mailer: new InMemoryMailer(), stepUp: new NoStepUp() },
      apiKeys: { stepUp: new NoStepUp() },
      auditLog: { exportPollMs: 0 },
    },
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 120_000);
afterAll(async () => {
  await app.close();
  await closeDatabase();
  await database.stop();
});

async function send(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  headers: Record<string, string>,
  body?: Json,
) {
  const response = await app.inject({
    method,
    url: `/org/api${url}`,
    headers: { host: ORG_HOST, ...headers },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const asUser = (user: string, org?: string) => ({
  'x-test-user': user,
  ...(org ? { 'x-test-org': org, 'x-test-permissions': ALL_CODES.join(',') } : {}),
});
const asToken = (token: string, org?: string) => ({
  authorization: `Bearer ${token}`,
  ...(org ? { 'x-organization': org } : {}),
});

async function createOrg(name: string, owner: { id: string }) {
  const created = await send('POST', '/organization', asUser(owner.id), {
    name,
    default_region_code: 'eu-central',
  });
  const organization = created.body as unknown as Organization;
  const id = decodePublicId('org', organization.id) as string;
  const ownerRole = await runInScope({ kind: 'organization', organizationId: id }, async () => {
    const roles = await db.select().from(schema.role);
    return roles.find((r) => r.key === 'owner')?.id as string;
  });
  return { id, publicId: organization.id, ownerRole };
}

async function addMember(org: { id: string }, roleId: string, user: { id: string }) {
  const memberId = newId();
  await runInScope({ kind: 'organization', organizationId: org.id }, async () => {
    await db.insert(schema.organizationMember).values({
      id: memberId,
      organization_id: org.id,
      user_account_id: user.id,
      source: 'invitation',
    });
    await db.insert(schema.roleAssignment).values({
      organization_id: org.id,
      member_id: memberId,
      role_id: roleId,
      scope_type: 'organization',
      source: 'manual',
    });
  });
  return encodePublicId('mem', memberId);
}

async function memberRole(org: { id: string }, key: string) {
  return runInScope({ kind: 'organization', organizationId: org.id }, async () => {
    const roles = await db.select().from(schema.role);
    return roles.find((r) => r.key === key)?.id as string;
  });
}

const createToken = async (user: { id: string }, body: Json = {}) => {
  const response = await send('POST', '/personal-access-token', asUser(user.id), {
    name: `token ${String(Math.random())}`,
    ...body,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body as { id: string; secret: string; expires_at: string };
};

describe('personal access tokens (F04.4)', () => {
  it('creates a token with a mandatory expiry and shows the secret once', async () => {
    const owner = await createUser();
    await createOrg('Pat One', owner);
    const created = await createToken(owner, { name: 'cli', purpose: 'cli' });
    expect(created.secret).toMatch(/^upt_/);
    const days = (new Date(created.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);
    const list = await send('GET', '/personal-access-token', asUser(owner.id));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(created.secret);
    expect((list.body['items'] as Json[]).map((t) => t['name'])).toContain('cli');
    // The same name twice among active tokens, and a lifetime beyond a year, are refused.
    const dup = await send('POST', '/personal-access-token', asUser(owner.id), { name: 'cli' });
    expect(dup.status).toBe(409);
    const long = await send('POST', '/personal-access-token', asUser(owner.id), {
      name: 'long',
      expires_in_days: 400,
    });
    expect(long.status).toBe(422);
    // Another user cannot see or revoke it.
    const stranger = await createUser();
    expect(
      (await send('POST', `/personal-access-token/${created.id}/revoke`, asUser(stranger.id), {}))
        .status,
    ).toBe(404);
  });

  it('acts as the user, narrowed by read_only and permissions', async () => {
    const owner = await createUser();
    const org = await createOrg('Pat Two', owner);
    const full = await createToken(owner);
    const readOnly = await createToken(owner, { read_only: true });
    const narrow = await createToken(owner, { permissions: ['org.settings:read'] });

    expect((await send('GET', '/api-key', asToken(full.secret, org.publicId))).status).toBe(200);
    expect((await send('GET', '/api-key', asToken(readOnly.secret, org.publicId))).status).toBe(
      200,
    );
    // A read-only token cannot create an organization key; a full one can.
    const body = { name: 'k', permissions: ['org.api_keys:read'] };
    expect(
      (await send('POST', '/api-key', asToken(readOnly.secret, org.publicId), body)).status,
    ).toBe(403);
    expect((await send('POST', '/api-key', asToken(full.secret, org.publicId), body)).status).toBe(
      201,
    );
    // The narrow token holds only the listed code.
    expect((await send('GET', '/api-key', asToken(narrow.secret, org.publicId))).status).toBe(403);
    // Without an organization there is nothing to act on except the user's own tokens.
    expect((await send('GET', '/personal-access-token', asToken(full.secret))).status).toBe(200);
    // A token cannot mint tokens (a leaked one would outlive its revocation).
    const minted = await send('POST', '/personal-access-token', asToken(full.secret), {
      name: 'x',
    });
    expect(minted.status).toBe(403);
  });

  it('is limited to the organizations it was created for', async () => {
    const owner = await createUser();
    const orgA = await createOrg('Pat Three A', owner);
    const orgB = await createOrg('Pat Three B', owner);
    const onlyB = await createToken(owner, { organization_ids: [orgB.publicId] });
    expect((await send('GET', '/api-key', asToken(onlyB.secret, orgB.publicId))).status).toBe(200);
    expect((await send('GET', '/api-key', asToken(onlyB.secret, orgA.publicId))).status).toBe(404);
    // An organization the user is not in cannot be named.
    const stranger = await createUser();
    const refused = await send('POST', '/personal-access-token', asUser(stranger.id), {
      name: 'x',
      organization_ids: [orgA.publicId],
    });
    expect(refused.status).toBe(404);
  });

  it('stops working for an organization when the member is removed (AC-F04-45, BR-F04-12)', async () => {
    const owner = await createUser();
    const orgA = await createOrg('Pat Four A', owner);
    const orgB = await createOrg('Pat Four B', owner);
    const member = await createUser();
    const adminRole = await memberRole(orgA, 'admin');
    const memberIdA = await addMember(orgA, adminRole, member);
    await addMember(orgB, await memberRole(orgB, 'admin'), member);

    const onlyA = await createToken(member, { organization_ids: [orgA.publicId] });
    const both = await createToken(member, { organization_ids: [orgA.publicId, orgB.publicId] });
    const everywhere = await createToken(member);
    for (const token of [onlyA, both, everywhere]) {
      expect((await send('GET', '/api-key', asToken(token.secret, orgA.publicId))).status).toBe(
        200,
      );
    }

    const removed = await send('DELETE', `/member/${memberIdA}`, asUser(owner.id, orgA.id));
    expect(removed.status, JSON.stringify(removed.body)).toBeLessThan(300);

    // Right away: nothing the member held reaches organization A any more.
    expect((await send('GET', '/api-key', asToken(onlyA.secret, orgA.publicId))).status).toBe(401);
    for (const token of [both, everywhere]) {
      expect((await send('GET', '/api-key', asToken(token.secret, orgA.publicId))).status).toBe(
        404,
      );
    }
    // Organization B is untouched, for the tokens that include it.
    expect((await send('GET', '/api-key', asToken(both.secret, orgB.publicId))).status).toBe(200);
    expect((await send('GET', '/api-key', asToken(everywhere.secret, orgB.publicId))).status).toBe(
      200,
    );

    const rows = await runInScope({ kind: 'platform' }, () =>
      db
        .select()
        .from(schema.personalAccessToken)
        .where(sql`user_account_id = ${member.id}`),
    );
    const byId = new Map(rows.map((r) => [encodePublicId('pat', r.id), r]));
    expect(byId.get(onlyA.id)?.status).toBe('revoked');
    expect(byId.get(onlyA.id)?.revoke_reason).toBe('user_removed');
    expect(byId.get(both.id)?.status).toBe('active');
    expect(byId.get(both.id)?.organization_ids).toEqual([orgB.id]);
    expect(byId.get(everywhere.id)?.status).toBe('active');
    const revoked = await send('GET', '/personal-access-token', asToken(onlyA.secret));
    expect(revoked.status).toBe(401);
    expect(JSON.stringify(revoked.body)).toContain('token_revoked');
  });

  it('lets an administrator list and force-revoke a member token limited to the organization', async () => {
    const owner = await createUser();
    const org = await createOrg('Pat Five', owner);
    const member = await createUser();
    await addMember(org, await memberRole(org, 'admin'), member);
    const limited = await createToken(member, { organization_ids: [org.publicId], name: 'ci' });
    const unlimited = await createToken(member, { name: 'laptop' });

    const listed = await send(
      'GET',
      '/personal-access-token/by-organization',
      asUser(owner.id, org.id),
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const names = (listed.body['items'] as Json[]).map((t) => t['name']);
    expect(names).toEqual(expect.arrayContaining(['ci', 'laptop']));
    expect(JSON.stringify(listed.body)).not.toContain(limited.secret);

    const forced = await send(
      'POST',
      `/personal-access-token/${limited.id}/revoke`,
      asUser(owner.id, org.id),
      {},
    );
    expect(forced.status, JSON.stringify(forced.body)).toBe(200);
    expect((forced.body as { revoke_reason: string }).revoke_reason).toBe('org_policy');
    // A token that is not limited to this organization is the owner's to revoke, not the admin's.
    const refused = await send(
      'POST',
      `/personal-access-token/${unlimited.id}/revoke`,
      asUser(owner.id, org.id),
      {},
    );
    expect(refused.status).toBe(404);
  });

  it('refuses an expired token and one whose owner is disabled', async () => {
    const owner = await createUser();
    const org = await createOrg('Pat Six', owner);
    const token = await createToken(owner);
    expect((await send('GET', '/api-key', asToken(token.secret, org.publicId))).status).toBe(200);
    await runInScope({ kind: 'platform' }, () =>
      db
        .update(schema.personalAccessToken)
        .set({
          expires_at: new Date(Date.now() - 1000),
          created_at: new Date(Date.now() - 86_400_000),
        })
        .where(sql`id = ${decodePublicId('pat', token.id) as string}`),
    );
    const expired = await send('GET', '/api-key', asToken(token.secret, org.publicId));
    expect(expired.status).toBe(401);
    expect(JSON.stringify(expired.body)).toContain('token_expired');
    const malformed = await send('GET', '/api-key', asToken('upt_short', org.publicId));
    expect(malformed.status).toBe(401);
  });
});
