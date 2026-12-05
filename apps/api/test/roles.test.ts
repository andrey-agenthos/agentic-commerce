import 'reflect-metadata';
import {
  PERMISSION_CATALOG,
  SYSTEM_ROLES,
  decodePublicId,
  expandImplied,
  type Organization,
  type Permission,
  type Role,
} from '@commerce/contracts';
import { db, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUser, ORG_HOST, startOrgApp, type OrgTestApp } from './support/org-app.js';

let test: OrgTestApp;
beforeAll(async () => {
  test = await startOrgApp({});
});
afterAll(async () => {
  await test.close();
});

type Json = Record<string, unknown>;
type Caller = { user: string; org?: string; permissions?: string[] };

async function call(url: string, caller: Caller, method: 'GET' | 'POST' = 'GET', body?: Json) {
  const response = await test.app.inject({
    method,
    url: `/org/api${url}`,
    headers: {
      host: ORG_HOST,
      'x-test-user': caller.user,
      ...(caller.org && { 'x-test-org': caller.org }),
      ...(caller.permissions && { 'x-test-permissions': caller.permissions.join(',') }),
    },
    ...(body && { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function createOrganization(name: string) {
  const user = await createUser();
  const response = await call('/organization', { user: user.id }, 'POST', {
    name,
    default_region_code: 'eu-central',
  });
  const org = response.body as unknown as Organization;
  return { user, org, organizationId: decodePublicId('org', org.id) as string };
}

describe('permission catalog seed (F02 §11.2)', () => {
  it('seeds every code of the spec tables with valid implications', async () => {
    const rows = await runInScope({ kind: 'platform' }, () => db.select().from(schema.permission));
    expect(rows.map((row) => row.code).sort()).toEqual(
      PERMISSION_CATALOG.map((p) => p.code).sort(),
    );
    const codes = new Set(rows.map((row) => row.code));
    for (const row of rows) {
      for (const implied of row.implies)
        expect(codes.has(implied), `${row.code} → ${implied}`).toBe(true);
      expect(row.scope).toBe(row.code.startsWith('org.') ? 'org' : 'environment');
    }
  });

  it('implies <resource>:read for writes and applies the listed exceptions', () => {
    const implies = (code: string) => PERMISSION_CATALOG.find((p) => p.code === code)?.implies;
    expect(implies('products:write')).toEqual(['products:read']);
    expect(implies('orders:refund')).toEqual(['orders:read', 'payments:read']);
    expect(implies('products:read')).toEqual([]);
    expect([...expandImplied(['layouts:structure'])].sort()).toEqual([
      'layouts:read',
      'layouts:structure',
      'layouts:write',
    ]);
    expect(PERMISSION_CATALOG.find((p) => p.code === 'inventory:sync')?.is_grantable_to_users).toBe(
      false,
    );
  });

  it('defines the 11 system roles; every code they hold exists and suits their level', () => {
    expect(SYSTEM_ROLES.map((role) => role.key)).toEqual([
      'owner',
      'admin',
      'billing_manager',
      'developer',
      'member',
      'store_admin',
      'catalog_manager',
      'order_manager',
      'marketing_manager',
      'customer_support',
      'read_only',
    ]);
    const byCode = new Map(PERMISSION_CATALOG.map((p) => [p.code, p]));
    for (const role of SYSTEM_ROLES) {
      for (const code of role.permissions) {
        const permission = byCode.get(code);
        expect(permission, `${role.key} → ${code}`).toBeDefined();
        if (role.level === 'store') expect(permission?.scope).toBe('environment');
        expect(permission?.is_grantable_to_users).toBe(true);
      }
    }
    const held = (key: string) => new Set(SYSTEM_ROLES.find((r) => r.key === key)?.permissions);
    expect(held('owner').has('org.settings:delete')).toBe(true);
    expect(held('admin').has('org.settings:delete')).toBe(false);
    expect(held('admin').has('org.ownership:transfer')).toBe(false);
    expect(held('billing_manager').has('org.billing:write')).toBe(true);
    expect(held('member').has('dashboard:read')).toBe(true);
    expect(held('read_only').has('products:read_cost')).toBe(false);
    for (const role of SYSTEM_ROLES.filter((r) => !r.has_super_access))
      expect(role.permissions).toContain('dashboard:read');
  });
});

describe('system role seeding (BR-F02-31)', () => {
  it('gives a new organization its 11 system roles with their permission sets', async () => {
    const { organizationId } = await createOrganization('Seeded Co');
    const roles = await runInScope({ kind: 'organization', organizationId }, () =>
      db.select().from(schema.role),
    );
    expect(roles).toHaveLength(11);
    expect(roles.every((role) => role.is_system && role.system_version === 1)).toBe(true);
    expect(
      roles
        .filter((role) => role.has_super_access)
        .map((role) => role.key)
        .sort(),
    ).toEqual(['admin', 'owner']);
    const permissions = await runInScope({ kind: 'organization', organizationId }, () =>
      db.select().from(schema.rolePermission),
    );
    const total = SYSTEM_ROLES.reduce((sum, role) => sum + role.permissions.length, 0);
    expect(permissions).toHaveLength(total);
  });

  it('rejects an organization code on a store-level role and app-only codes on any role', async () => {
    const { organizationId } = await createOrganization('Trigger Co');
    await runInScope({ kind: 'organization', organizationId }, async () => {
      const roles = await db.select().from(schema.role);
      const store = roles.find((role) => role.key === 'catalog_manager');
      const org = roles.find((role) => role.key === 'member');
      const attempt = (roleId: string | undefined, code: string) =>
        db.transaction((tx) =>
          tx.insert(schema.rolePermission).values({
            organization_id: organizationId,
            role_id: roleId as string,
            permission_code: code,
          }),
        );
      await expect(attempt(store?.id, 'org.members:read')).rejects.toThrow();
      await expect(attempt(org?.id, 'inventory:sync')).rejects.toThrow();
    });
  });

  it('refuses a duplicate role name in one organization, whatever the case', async () => {
    const { organizationId } = await createOrganization('Names Co');
    await runInScope({ kind: 'organization', organizationId }, async () => {
      await expect(
        db.transaction((tx) =>
          tx.insert(schema.role).values({
            id: newId(),
            organization_id: organizationId,
            level: 'store',
            name: 'STORE ADMIN',
          }),
        ),
      ).rejects.toThrow();
    });
  });
});

describe('role.list, role.get, permission.list (§9.3)', () => {
  it('needs org.roles:read', async () => {
    const { user, organizationId } = await createOrganization('Guarded Co');
    const denied = await call('/role', { user: user.id, org: organizationId, permissions: [] });
    expect(denied.status).toBe(403);
  });

  it('lists system roles with permission codes, filtered and paged', async () => {
    const { user, organizationId } = await createOrganization('Lister Co');
    const caller = { user: user.id, org: organizationId, permissions: ['org.roles:read'] };
    const all = await call('/role?first=100', caller);
    expect(all.status).toBe(200);
    const items = all.body['items'] as Role[];
    expect(items.map((role) => role.name)).toEqual([
      'Admin',
      'Billing manager',
      'Catalog manager',
      'Customer support',
      'Developer',
      'Marketing manager',
      'Member',
      'Order manager',
      'Owner',
      'Read-only',
      'Store admin',
    ]);
    const owner = items.find((role) => role.key === 'owner');
    expect(owner).toMatchObject({ level: 'org', is_system: true, has_super_access: true });
    expect(owner?.id.startsWith('rol_')).toBe(true);
    expect(owner?.permission_codes).toContain('org.settings:delete');

    const stores = await call('/role?level=store&first=100', caller);
    expect((stores.body['items'] as Role[]).map((role) => role.key).sort()).toEqual(
      SYSTEM_ROLES.filter((role) => role.level === 'store')
        .map((role) => role.key)
        .sort(),
    );

    const first = await call('/role?first=4', caller);
    const page = first.body as {
      items: Role[];
      page_info: { has_next_page: boolean; end_cursor: string };
    };
    expect(page.items).toHaveLength(4);
    expect(page.page_info.has_next_page).toBe(true);
    const second = await call(
      `/role?first=100&after=${encodeURIComponent(page.page_info.end_cursor)}`,
      caller,
    );
    expect((second.body['items'] as Role[]).map((role) => role.name)).toEqual(
      items.slice(4).map((role) => role.name),
    );
  });

  it('gets one role and keeps organizations apart', async () => {
    const a = await createOrganization('Alpha Co');
    const b = await createOrganization('Beta Co');
    const callerA = { user: a.user.id, org: a.organizationId, permissions: ['org.roles:read'] };
    const callerB = { user: b.user.id, org: b.organizationId, permissions: ['org.roles:read'] };
    const listA = (await call('/role?first=100', callerA)).body['items'] as Role[];
    const admin = listA.find((role) => role.key === 'admin') as Role;
    const found = await call(`/role/${admin.id}`, callerA);
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ id: admin.id, key: 'admin' });
    expect((await call(`/role/${admin.id}`, callerB)).status).toBe(404);
    expect((await call('/role/not-an-id', callerA)).status).toBe(404);
  });

  it('lists the catalog for any signed-in user, filtered by scope', async () => {
    const user = await createUser();
    const response = await call('/permission?scope=org', { user: user.id });
    expect(response.status).toBe(200);
    const items = response.body['items'] as Permission[];
    expect(items.length).toBe(PERMISSION_CATALOG.filter((p) => p.scope === 'org').length);
    expect(items.every((p) => p.scope === 'org' && p.available)).toBe(true);
    const dashboard = (
      (await call('/permission?module=F25', { user: user.id })).body['items'] as Permission[]
    ).map((p) => p.code);
    expect(dashboard).toContain('dashboard:read');
  });
});
