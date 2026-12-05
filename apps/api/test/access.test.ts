import 'reflect-metadata';
import {
  PERMISSION_CATALOG,
  SYSTEM_ROLES,
  decodePublicId,
  encodePublicId,
  type Organization,
  type OrganizationMembership,
} from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL,
  AccessResolver,
  OrganizationContextAuthenticator,
  authorize,
  channelPredicate,
  computeGrant,
  type AssignmentRow,
  type ChannelScope,
  type Grant,
} from '../src/access/index.js';
import { AllowAllEntitlements } from '../src/entitlements/ports.js';
import type { Authenticator, Principal } from '../src/gateway/ports.js';
import { NO_ORGANIZATION_ID } from '../src/gateway/ports.js';
import { createUser, ORG_HOST, startOrgApp, type OrgTestApp } from './support/org-app.js';

const NOW = new Date('2026-12-05T12:00:00Z');
const CH1 = '11111111-1111-4111-8111-111111111111';
const CH2 = '22222222-2222-4222-8222-222222222222';
const STORE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ENV_PROD = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  store_id: STORE,
  type: 'production',
};
const ENV_STG = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', store_id: STORE, type: 'staging' };

function assignment(
  overrides: Partial<AssignmentRow> & {
    codes?: string[];
    level?: 'org' | 'store';
    super?: boolean;
  },
): AssignmentRow {
  const { codes = [], level = 'store', super: superAccess = false, ...rest } = overrides;
  return {
    id: newId(),
    scope_type: 'organization',
    store_id: null,
    environment_id: null,
    environment_types: null,
    channel_ids: null,
    expires_at: null,
    role: { id: newId(), key: null, name: 'R', level, has_super_access: superAccess, codes },
    ...rest,
  };
}

describe('effective permissions (F02 §8.1)', () => {
  it('unions assignments, expands implied codes and lets the widest channel scope win', () => {
    const restricted = assignment({
      scope_type: 'environment',
      environment_id: ENV_PROD.id,
      channel_ids: [CH1],
      codes: ['orders:refund'],
    });
    const other = assignment({
      scope_type: 'environment',
      environment_id: ENV_PROD.id,
      channel_ids: [CH2],
      codes: ['orders:read'],
    });
    const grant = computeGrant({
      assignments: [restricted, other],
      context: { environment: ENV_PROD },
      now: NOW,
    });
    expect(grant.get('orders:refund')).toEqual(new Set([CH1]));
    // orders:read comes from both: implied by the refund (CH1) and granted directly (CH2).
    expect(grant.get('orders:read')).toEqual(new Set([CH1, CH2]));
    expect(grant.get('payments:read')).toEqual(new Set([CH1]));

    const everywhere = assignment({ scope_type: 'organization', codes: ['orders:read'] });
    const merged = computeGrant({
      assignments: [restricted, everywhere],
      context: { environment: ENV_PROD },
      now: NOW,
    });
    expect(merged.get('orders:read')).toBe(ALL);
    expect(merged.get('orders:refund')).toEqual(new Set([CH1]));
  });

  it('ignores expired assignments and ones that do not cover the context', () => {
    const expired = assignment({
      codes: ['orders:read'],
      expires_at: new Date('2026-12-01T00:00:00Z'),
    });
    const futureOne = assignment({
      codes: ['products:read'],
      expires_at: new Date('2027-01-01T00:00:00Z'),
    });
    const otherStore = assignment({
      scope_type: 'store',
      store_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      codes: ['tags:read'],
    });
    const otherEnv = assignment({
      scope_type: 'environment',
      environment_id: ENV_STG.id,
      codes: ['brands:read'],
    });
    const grant = computeGrant({
      assignments: [expired, futureOne, otherStore, otherEnv],
      context: { environment: ENV_PROD },
      now: NOW,
    });
    expect([...grant.keys()].sort()).toEqual(['products:read']);
  });

  it('applies environment_types to the environment of the context', () => {
    const nonProd = assignment({
      environment_types: ['staging', 'development', 'sandbox'],
      codes: ['apps:install'],
    });
    expect(
      computeGrant({ assignments: [nonProd], context: { environment: ENV_PROD }, now: NOW }).size,
    ).toBe(0);
    expect(
      computeGrant({ assignments: [nonProd], context: { environment: ENV_STG }, now: NOW }).has(
        'apps:install',
      ),
    ).toBe(true);
    // Without an environment the assignment "may apply to some environment": still listed.
    expect(
      computeGrant({ assignments: [nonProd], context: {}, now: NOW }).has('apps:install'),
    ).toBe(true);
  });

  it('gives super access every environment code, only when a store or environment is asked for', () => {
    const owner = assignment({ level: 'org', super: true, codes: ['org.settings:read'] });
    const inEnv = computeGrant({
      assignments: [owner],
      context: { environment: ENV_PROD },
      now: NOW,
    });
    expect(inEnv.size).toBe(1 + PERMISSION_CATALOG.filter((p) => p.scope === 'environment').length);
    expect(inEnv.get('orders:refund')).toBe(ALL);
    const orgWide = computeGrant({ assignments: [owner], context: {}, now: NOW });
    expect([...orgWide.keys()]).toEqual(['org.settings:read']);
  });

  it('never restricts organization codes by channel, and drops codes without entitlement', () => {
    const mixed = assignment({
      scope_type: 'environment',
      environment_id: ENV_PROD.id,
      channel_ids: [CH1],
      codes: ['org.settings:read', 'loyalty:read'],
    });
    const loyalty = PERMISSION_CATALOG.find((p) => p.requires_entitlement !== null);
    const codes = [...(loyalty ? [loyalty.code] : [])];
    const withEntitlement = assignment({ codes });
    const grant = computeGrant({
      assignments: [mixed, withEntitlement],
      context: { environment: ENV_PROD },
      now: NOW,
    });
    expect(grant.get('org.settings:read')).toBe(ALL);
    if (loyalty) {
      const dropped = computeGrant({
        assignments: [withEntitlement],
        context: { environment: ENV_PROD },
        now: NOW,
        missingEntitlements: new Set([loyalty.requires_entitlement as string]),
      });
      expect(dropped.has(loyalty.code)).toBe(false);
    }
  });

  it('the seeded Owner and Admin roles resolve to the org codes of the spec', () => {
    const owner = SYSTEM_ROLES.find((r) => r.key === 'owner');
    const grant = computeGrant({
      assignments: [
        assignment({ level: 'org', super: true, codes: [...(owner?.permissions ?? [])] }),
      ],
      context: {},
      now: NOW,
    });
    expect(grant.has('org.settings:delete')).toBe(true);
    expect(grant.has('orders:read')).toBe(false);
  });
});

function failure(fn: () => unknown): { code?: string; details?: unknown } {
  try {
    fn();
  } catch (error) {
    return (error as { items: { code: string; details?: unknown }[] }).items[0] ?? {};
  }
  return {};
}

describe('authorize() and channel filters (F02 §8.2, §8.3)', () => {
  const grant: Grant = new Map<string, ChannelScope>([
    ['orders:read', new Set([CH1])],
    ['orders:refund', new Set([CH1])],
    ['settings:read', ALL],
  ]);

  it('denies a missing code with details.missing, or hides the resource for reads by id', () => {
    expect(
      failure(() => {
        authorize(grant, { requiredCodes: ['products:write'] });
      }),
    ).toMatchObject({
      code: 'PERMISSION_DENIED',
      details: { missing: 'products:write' },
    });
    expect(
      failure(() => {
        authorize(grant, { requiredCodes: ['products:read'], isReadById: true });
      }),
    ).toMatchObject({ code: 'NOT_FOUND' });
    expect(() => {
      authorize(grant, { requiredCodes: ['settings:read'] });
    }).not.toThrow();
  });

  it('applies the channel restriction to writes, reads by id and unrestricted-only operations', () => {
    const base = { requiredCodes: ['orders:refund'], channelScopedCodes: ['orders:refund'] };
    expect(() => {
      authorize(grant, { ...base, isWrite: true, channels: [CH1] });
    }).not.toThrow();
    expect(
      failure(() => {
        authorize(grant, { ...base, isWrite: true, channels: [CH1, CH2] });
      }),
    ).toMatchObject({ details: { reason: 'channel_restricted' } });
    expect(
      failure(() => {
        authorize(grant, { ...base, isReadById: true, channels: [CH2] });
      }),
    ).toMatchObject({ code: 'NOT_FOUND' });
    expect(
      failure(() => {
        authorize(grant, { ...base, requiresUnrestrictedChannels: true });
      }),
    ).toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('builds the list predicate from the allowed set, none for unrestricted callers', () => {
    expect(channelPredicate(ALL, sql`o.channel_id`)).toBeUndefined();
    expect(channelPredicate(undefined, sql`o.channel_id`)).toBeUndefined();
    expect(channelPredicate(new Set(), sql`o.channel_id`)).toBeDefined();
    expect(channelPredicate(new Set([CH1]), sql`o.channel_id`)).toBeDefined();
  });
});

let test: OrgTestApp;
beforeAll(async () => {
  test = await startOrgApp({});
});
afterAll(async () => {
  await test.close();
});

type Json = Record<string, unknown>;
async function call(
  url: string,
  headers: Record<string, string>,
  method: 'GET' | 'POST' = 'GET',
  body?: Json,
) {
  const response = await test.app.inject({
    method,
    url: `/org/api${url}`,
    headers: { host: ORG_HOST, ...headers },
    ...(body && { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function newOrganization(name: string) {
  const user = await createUser();
  const created = await call('/organization', { 'x-test-user': user.id }, 'POST', {
    name,
    default_region_code: 'eu-central',
  });
  const org = created.body as unknown as Organization;
  return { user, org, organizationId: decodePublicId('org', org.id) as string };
}

async function addMember(
  organizationId: string,
  userId: string,
  status: 'active' | 'suspended' = 'active',
) {
  const memberId = newId();
  await runInScope({ kind: 'organization', organizationId }, () =>
    db.insert(schema.organizationMember).values({
      id: memberId,
      organization_id: organizationId,
      user_account_id: userId,
      status,
      source: 'invitation',
    }),
  );
  return memberId;
}

async function assignRole(organizationId: string, memberId: string, key: string) {
  await runInScope({ kind: 'organization', organizationId }, async () => {
    const roles = await db.select().from(schema.role);
    const role = roles.find((r) => r.key === key);
    await db.insert(schema.roleAssignment).values({
      organization_id: organizationId,
      member_id: memberId,
      role_id: role?.id as string,
      scope_type: 'organization',
    });
  });
}

describe('role assignments (F02.4)', () => {
  it('makes the creator the Owner and shows the role in the switcher and on the organization', async () => {
    const { user, org, organizationId } = await newOrganization('Owned Co');
    const mine = await call('/organization', { 'x-test-user': user.id });
    const item = (mine.body['items'] as OrganizationMembership[])[0];
    expect(item?.org_role).toMatchObject({ key: 'owner', name: 'Owner' });
    expect(item?.org_role?.id.startsWith('rol_')).toBe(true);

    const got = await call(`/organization/${org.id}`, { 'x-test-user': user.id });
    expect(got.body).toMatchObject({ owner_count: 1 });
    const codes = got.body['my_permissions'] as string[];
    expect(codes).toContain('org.settings:delete');
    expect(codes).not.toContain('orders:read');

    const roles = await runInScope({ kind: 'organization', organizationId }, () =>
      db.select().from(schema.role),
    );
    expect(roles.find((r) => r.key === 'owner')?.assignment_count).toBe(1);
  });

  it('allows one organization-level role per member and only at organization scope', async () => {
    const { organizationId } = await newOrganization('Rules Co');
    const user = await createUser();
    const memberId = await addMember(organizationId, user.id);
    await assignRole(organizationId, memberId, 'member');
    await expect(assignRole(organizationId, memberId, 'billing_manager')).rejects.toThrow();
    // A store-level role at organization scope is fine (invitation template "Viewer").
    await assignRole(organizationId, memberId, 'read_only');
    await runInScope({ kind: 'organization', organizationId }, async () => {
      const roles = await db.select().from(schema.role);
      const member = roles.find((r) => r.key === 'member');
      expect(member?.assignment_count).toBe(1);
      await expect(
        db.transaction((tx) =>
          tx.insert(schema.roleAssignment).values({
            organization_id: organizationId,
            member_id: memberId,
            role_id: roles.find((r) => r.key === 'owner')?.id as string,
            scope_type: 'organization',
            source: 'manual',
          }),
        ),
      ).rejects.toThrow();
    });
  });

  it('counts owned organizations by Owner role (BR-F02-01)', async () => {
    const { user } = await newOrganization('First Co');
    await call('/organization', { 'x-test-user': user.id }, 'POST', {
      name: 'Second Co',
      default_region_code: 'eu-central',
    });
    const count = await runInScope({ kind: 'platform' }, () =>
      db.execute<{ n: number }>(
        sql`select scope_resolution.owned_organization_count(${user.id}::uuid) as n`,
      ),
    );
    expect(count.rows[0]?.n).toBe(2);
  });
});

describe('access.* operations', () => {
  it('reports my permissions with the org role and Owner flag', async () => {
    const { user, organizationId } = await newOrganization('Mine Co');
    const response = await call('/access/my-permissions', {
      'x-test-user': user.id,
      'x-test-org': organizationId,
      'x-test-permissions': 'dashboard:read',
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ is_owner: true, org_role: { key: 'owner' } });
    const codes = (response.body['codes'] as { code: string; channels: unknown }[]).map(
      (c) => c.code,
    );
    expect(codes).toContain('org.members:remove');
  });

  it('checks codes, flags unknown ones and gives nothing to a suspended member', async () => {
    const { organizationId } = await newOrganization('Check Co');
    const member = await createUser();
    const memberId = await addMember(organizationId, member.id);
    await assignRole(organizationId, memberId, 'billing_manager');
    const headers = {
      'x-test-user': member.id,
      'x-test-org': organizationId,
      'x-test-permissions': 'dashboard:read',
    };
    const checked = await call('/access/check', headers, 'POST', {
      checks: [
        { code: 'org.billing:write' },
        { code: 'org.settings:write' },
        { code: 'nope:nope' },
      ],
    });
    expect(checked.body['items']).toEqual([
      { code: 'org.billing:write', allowed: true },
      { code: 'org.settings:write', allowed: false, reason: 'not_granted' },
      { code: 'nope:nope', allowed: false, reason: 'unknown_code' },
    ]);

    const suspended = await createUser();
    const suspendedId = await addMember(organizationId, suspended.id, 'suspended');
    await assignRole(organizationId, suspendedId, 'admin');
    const none = await call('/access/my-permissions', {
      ...headers,
      'x-test-user': suspended.id,
    });
    expect((none.body['codes'] as unknown[]).length).toBe(0);
  });

  it('explains which assignment grants a code (needs the members and roles read codes)', async () => {
    const { user, organizationId } = await newOrganization('Explain Co');
    const store = await runInScope({ kind: 'organization', organizationId }, () =>
      seedEnvironment(organizationId),
    );
    const member = await runInScope({ kind: 'organization', organizationId }, () =>
      db.select().from(schema.organizationMember),
    );
    const owner = member.find((m) => m.user_account_id === user.id);
    const headers = {
      'x-test-user': user.id,
      'x-test-org': organizationId,
    };
    const query = `member_id=${encodePublicId('mem', owner?.id as string)}&environment_id=${encodePublicId('env', store.environmentId)}&code=orders:read`;
    const denied = await call(`/access/explain?${query}`, {
      ...headers,
      'x-test-permissions': 'org.members:read',
    });
    expect(denied.status).toBe(403);
    const ok = await call(`/access/explain?${query}`, {
      ...headers,
      'x-test-permissions': 'org.members:read,org.roles:read',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      allowed: true,
      via: [{ role: { key: 'owner' }, scope: 'organization', channels: 'all' }],
    });
  });
});

async function seedEnvironment(organizationId: string) {
  const storeId = newId();
  const environmentId = newId();
  await db.execute(sql`
    insert into store (id, organization_id, name, slug, default_region_code) values (${storeId}::uuid, ${organizationId}::uuid, 'Test store', 'test-store', 'eu-central')`);
  await db.execute(sql`
    insert into environment (id, organization_id, store_id, name, slug, type, region_code, platform_version)
    values (${environmentId}::uuid, ${organizationId}::uuid, ${storeId}::uuid, 'Production', 'production', 'production', 'eu-central', '1.0.0')`);
  return { storeId, environmentId };
}

describe('organization context of a session (X-Organization)', () => {
  const inner = (userId: string): Authenticator => ({
    authenticate: (): Promise<Principal> =>
      Promise.resolve({
        actor: { type: 'user', id: userId },
        organizationId: NO_ORGANIZATION_ID,
        environmentId: null,
        environmentAccess: [],
        permissions: new Set(),
        session: { id: 's', userId },
        dashboardSession: true,
      }),
  });
  const request = (header?: string) => ({
    method: 'GET',
    ip: '127.0.0.1',
    headers: header === undefined ? {} : { 'x-organization': header },
  });
  const resolver = () => new AccessResolver(new AllowAllEntitlements());

  it('adds the organization and its permissions for a member, by slug or public id', async () => {
    const { user, org } = await newOrganization('Context Co');
    const authenticator = new OrganizationContextAuthenticator(inner(user.id), resolver());
    for (const reference of [org.slug, org.id]) {
      const principal = await authenticator.authenticate(request(reference) as never);
      expect(principal.organizationId).toBe(decodePublicId('org', org.id));
      expect(principal.permissions.has('org.settings:write')).toBe(true);
      expect(principal.permissions.has('dashboard:read')).toBe(false);
    }
  });

  it('keeps the bare session principal without the header and hides organizations of strangers', async () => {
    const { org } = await newOrganization('Hidden Co');
    const stranger = await createUser();
    const authenticator = new OrganizationContextAuthenticator(inner(stranger.id), resolver());
    const bare = await authenticator.authenticate(request() as never);
    expect(bare.organizationId).toBe(NO_ORGANIZATION_ID);
    await expect(authenticator.authenticate(request(org.slug) as never)).rejects.toMatchObject({
      items: [{ code: 'NOT_FOUND' }],
    });
    await expect(authenticator.authenticate(request('no-such-org') as never)).rejects.toMatchObject(
      { items: [{ code: 'NOT_FOUND' }] },
    );
  });

  it('caches for 60 seconds and drops the cache on invalidate (authz_version)', async () => {
    const { organizationId } = await newOrganization('Cache Co');
    const user = await createUser();
    const memberId = await addMember(organizationId, user.id);
    const access = resolver();
    expect((await access.effectivePermissions(user.id, organizationId)).size).toBe(0);
    await assignRole(organizationId, memberId, 'billing_manager');
    expect((await access.effectivePermissions(user.id, organizationId)).size).toBe(0);
    access.invalidate(organizationId);
    expect(
      (await access.effectivePermissions(user.id, organizationId)).has('org.billing:write'),
    ).toBe(true);
  });
});
