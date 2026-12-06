import 'reflect-metadata';
import {
  PERMISSION_CATALOG,
  decodePublicId,
  encodePublicId,
  type Organization,
} from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Entitlements } from '../src/entitlements/ports.js';
import { memberProvisioningFor, memberSweeperFor } from '../src/members/index.js';
import { AccessResolver } from '../src/access/index.js';
import { AllowAllEntitlements } from '../src/entitlements/ports.js';
import { createUser, ORG_HOST, startOrgApp, type OrgTestApp } from './support/org-app.js';

let clock = new Date();
const limits = { staffSeats: null as number | null, customRoles: true };
const entitlements: Entitlements = {
  has: (_org, key) => Promise.resolve(key === 'custom_roles.enabled' ? limits.customRoles : true),
  limit: (_org, key) => Promise.resolve(key === 'staff_seats.max' ? limits.staffSeats : null),
};

let test: OrgTestApp;
beforeAll(async () => {
  test = await startOrgApp({
    members: { entitlements, now: () => clock, dashboardBaseUrl: 'https://dash.test' },
  });
});
afterAll(async () => {
  await test.close();
});

type Json = Record<string, unknown>;
type Caller = { user: string; org?: string; permissions?: string[] };

const ALL_CODES = PERMISSION_CATALOG.filter((p) => p.is_grantable_to_users).map((p) => p.code);
const ADMIN_CODES = [
  'org.members:read',
  'org.members:write',
  'org.members:invite',
  'org.members:remove',
  'org.roles:read',
  'org.roles:write',
  'org.settings:read',
];

async function call(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  caller: Caller,
  body?: Json,
): Promise<{ status: number; body: Json }> {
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

function errorOf(response: { body: Json }) {
  return (response.body['errors'] as { code: string; field?: string; details?: Json }[])[0];
}

type Fixture = {
  organizationId: string;
  orgPublic: string;
  owner: { id: string; email: string };
  ownerMemberId: string;
  caller: (user: string, permissions?: string[]) => Caller;
  roles: Record<string, string>;
};

async function createOrganization(name: string): Promise<Fixture> {
  const owner = await createUser();
  const created = await call(
    'POST',
    '/organization',
    { user: owner.id },
    {
      name,
      default_region_code: 'eu-central',
    },
  );
  const org = created.body as unknown as Organization;
  const organizationId = decodePublicId('org', org.id) as string;
  const { roles, ownerMemberId } = await runInScope(
    { kind: 'organization', organizationId },
    async () => {
      const rows = await db.select().from(schema.role);
      const members = await db.select().from(schema.organizationMember);
      return {
        roles: Object.fromEntries(rows.filter((r) => r.key).map((r) => [r.key as string, r.id])),
        ownerMemberId: members[0]?.id as string,
      };
    },
  );
  return {
    organizationId,
    orgPublic: org.id,
    owner,
    ownerMemberId,
    roles,
    caller: (user, permissions = ALL_CODES) => ({ user, org: organizationId, permissions }),
  };
}

/** A member with one organization role, inserted the way an accepted invitation leaves it. */
async function addMember(fx: Fixture, roleKey: string, fields: { email?: string } = {}) {
  const user = await createUser(fields.email ? { email: fields.email } : {});
  const memberId = newId();
  await runInScope({ kind: 'organization', organizationId: fx.organizationId }, async () => {
    await db.insert(schema.organizationMember).values({
      id: memberId,
      organization_id: fx.organizationId,
      user_account_id: user.id,
      source: 'invitation',
    });
    await db.insert(schema.roleAssignment).values({
      organization_id: fx.organizationId,
      member_id: memberId,
      role_id: fx.roles[roleKey] as string,
      scope_type: 'organization',
      source: 'manual',
    });
  });
  return { user, memberId, publicId: encodePublicId('mem', memberId) };
}

const role = (fx: Fixture, key: string) => encodePublicId('rol', fx.roles[key] as string);
const orgAssignment = (fx: Fixture, key: string) => ({
  role_id: role(fx, key),
  scope_type: 'organization',
});

describe('members (F02.5)', () => {
  it('refuses self-demotion and removing the last Owner (AC-F02-02)', async () => {
    const fx = await createOrganization('Members One');
    const admin = await addMember(fx, 'admin');
    const self = await call(
      'PUT',
      `/member/${encodePublicId('mem', fx.ownerMemberId)}/roles`,
      fx.caller(fx.owner.id),
      { assignments: [orgAssignment(fx, 'admin')] },
    );
    expect(self.status).toBe(409);
    expect(errorOf(self)?.code).toBe('SELF_DEMOTION');

    const removal = await call(
      'DELETE',
      `/member/${encodePublicId('mem', fx.ownerMemberId)}`,
      fx.caller(admin.user.id, ADMIN_CODES.concat('org.members:remove')),
    );
    expect(errorOf(removal)?.code).toMatch(/LAST_OWNER|PRIVILEGE_ESCALATION/);
    const owners = await runInScope(
      { kind: 'organization', organizationId: fx.organizationId },
      () => db.select().from(schema.organizationMember),
    );
    expect(owners).toHaveLength(2);
  });

  it('refuses to grant a role that holds more than the caller (§8.4)', async () => {
    const fx = await createOrganization('Members Two');
    const low = await addMember(fx, 'member');
    const target = await addMember(fx, 'member');
    const response = await call(
      'PUT',
      `/member/${target.publicId}/roles`,
      fx.caller(low.user.id, ADMIN_CODES),
      {
        assignments: [orgAssignment(fx, 'admin')],
      },
    );
    expect(response.status).toBe(403);
    expect(errorOf(response)?.code).toBe('PRIVILEGE_ESCALATION');
    expect((errorOf(response)?.details as Json)['missing_codes']).toBeInstanceOf(Array);
  });

  it('changes roles, emits member.role_changed and writes an audit entry', async () => {
    const fx = await createOrganization('Members Three');
    const target = await addMember(fx, 'member');
    const response = await call('PUT', `/member/${target.publicId}/roles`, fx.caller(fx.owner.id), {
      assignments: [orgAssignment(fx, 'admin')],
    });
    expect(response.status).toBe(200);
    const events = await runInScope(
      { kind: 'organization', organizationId: fx.organizationId },
      () => db.select().from(schema.organizationEvent),
    );
    expect(events.map((e) => e.type)).toContain('member.role_changed');
    expect(test.audit.entries.some((e) => e.operation === 'member.update_roles')).toBe(true);
    expect(test.mailer.last('member_access_changed')?.to).toBe(target.user.email);
  });

  it('suspends and reactivates, but never the last Owner or yourself (BR-F02-25)', async () => {
    const fx = await createOrganization('Members Four');
    const target = await addMember(fx, 'member');
    const suspend = await call(
      'POST',
      `/member/${target.publicId}/suspend`,
      fx.caller(fx.owner.id),
      {},
    );
    expect(suspend.status).toBe(200);
    expect(suspend.body['status']).toBe('suspended');
    const again = await call(
      'POST',
      `/member/${target.publicId}/reactivate`,
      fx.caller(fx.owner.id),
      {},
    );
    expect(again.body['status']).toBe('active');
    const self = await call(
      'POST',
      `/member/${encodePublicId('mem', fx.ownerMemberId)}/suspend`,
      fx.caller(fx.owner.id),
      {},
    );
    expect(errorOf(self)?.code).toBe('SELF_DEMOTION');
  });

  it('lets a member leave unless they are the last Owner (BR-F02-13)', async () => {
    const fx = await createOrganization('Members Five');
    const target = await addMember(fx, 'member');
    const left = await call(
      'POST',
      '/member/leave',
      fx.caller(target.user.id, ['dashboard:read']),
      { organization_id: fx.orgPublic },
    );
    expect(left.status).toBe(200);
    const last = await call('POST', '/member/leave', fx.caller(fx.owner.id, ['dashboard:read']), {
      organization_id: fx.orgPublic,
    });
    expect(errorOf(last)?.code).toBe('LAST_OWNER');
  });

  it('lists members with their assignments', async () => {
    const fx = await createOrganization('Members Six');
    await addMember(fx, 'member');
    const list = await call('GET', '/member', fx.caller(fx.owner.id));
    expect(list.status).toBe(200);
    expect((list.body['items'] as unknown[]).length).toBe(2);
  });
});

describe('invitations (F02.6)', () => {
  const acceptUrl = () => String(test.mailer.last('member_invitation')?.params['accept_url']);
  const tokenOf = () => new URL(acceptUrl()).searchParams.get('token') as string;

  it('invites, mails the link, and accepts for the invited address (AC-F02-09)', async () => {
    const fx = await createOrganization('Invites One');
    const jan = await createUser({ email: 'jan@acme.test' });
    const anna = await createUser({ email: 'anna@acme.test' });
    const created = await call('POST', '/invitation', fx.caller(fx.owner.id), {
      emails: ['Jan@Acme.test'],
      assignments: [orgAssignment(fx, 'member')],
    });
    expect(created.status).toBe(201);
    expect((created.body['items'] as Json[])[0]?.['email']).toBe('jan@acme.test');
    expect(acceptUrl().startsWith('https://dash.test/invitations/accept?token=')).toBe(true);
    const token = tokenOf();

    const preview = await call('POST', '/invitation/preview', { user: jan.id }, { token });
    expect(preview.status).toBe(200);

    const wrong = await call('POST', '/invitation/accept', { user: anna.id }, { token });
    expect(errorOf(wrong)?.code).toBe('INVITATION_EMAIL_MISMATCH');

    const accepted = await call('POST', '/invitation/accept', { user: jan.id }, { token });
    expect(accepted.status).toBe(200);
    const members = await runInScope(
      { kind: 'organization', organizationId: fx.organizationId },
      () => db.select().from(schema.organizationMember),
    );
    expect(members.some((m) => m.user_account_id === jan.id && m.source === 'invitation')).toBe(
      true,
    );

    const replay = await call('POST', '/invitation/accept', { user: jan.id }, { token });
    expect(replay.status).toBeGreaterThanOrEqual(400);
  });

  it('skips addresses outside the allowed domains (AC-F02-11)', async () => {
    const fx = await createOrganization('Invites Two');
    await runInScope({ kind: 'organization', organizationId: fx.organizationId }, () =>
      db.update(schema.organization).set({ allowed_email_domains: ['acme.test'] }),
    );
    const response = await call('POST', '/invitation', fx.caller(fx.owner.id), {
      emails: ['x@gmail.test', 'ok@acme.test'],
      assignments: [orgAssignment(fx, 'member')],
    });
    expect(response.status).toBe(201);
    expect(response.body['skipped']).toEqual([
      { email: 'x@gmail.test', code: 'EMAIL_DOMAIN_NOT_ALLOWED' },
    ]);
    expect((response.body['items'] as unknown[]).length).toBe(1);
  });

  it('refuses a grant the inviter does not hold (AC-F02-04 for organization roles)', async () => {
    const fx = await createOrganization('Invites Three');
    const low = await addMember(fx, 'member');
    const response = await call('POST', '/invitation', fx.caller(low.user.id, [...ADMIN_CODES]), {
      emails: ['new@acme.test'],
      assignments: [orgAssignment(fx, 'admin')],
    });
    expect(errorOf(response)?.code).toBe('PRIVILEGE_ESCALATION');
    const rows = await runInScope({ kind: 'organization', organizationId: fx.organizationId }, () =>
      db.select().from(schema.invitation),
    );
    expect(rows).toHaveLength(0);
  });

  it('refuses a store role on a store the inviter does not administer (AC-F02-04 store-scoped)', async () => {
    const fx = await createOrganization('Invites Store Scope');
    const stores = await runInScope(
      { kind: 'organization', organizationId: fx.organizationId },
      async () => {
        const made: { storeId: string; environmentId: string }[] = [];
        for (const slug of ['s1', 's2']) {
          const storeId = newId();
          const environmentId = newId();
          await db.insert(schema.store).values({
            id: storeId,
            organization_id: fx.organizationId,
            name: slug,
            slug,
            default_region_code: 'eu-central',
          });
          await db.insert(schema.environment).values({
            id: environmentId,
            organization_id: fx.organizationId,
            store_id: storeId,
            name: 'Production',
            slug: `${slug}-${storeId.slice(0, 8)}`,
            type: 'production',
            region_code: 'eu-central',
            platform_version: '1.0.0',
          });
          made.push({ storeId, environmentId });
        }
        return made;
      },
    );
    const [s1, s2] = stores as [(typeof stores)[number], (typeof stores)[number]];
    // An Admin-like inviter: may invite, holds Store admin on S1 only.
    const inviter = await addMember(fx, 'member');
    await runInScope({ kind: 'organization', organizationId: fx.organizationId }, () =>
      db.insert(schema.roleAssignment).values({
        organization_id: fx.organizationId,
        member_id: inviter.memberId,
        role_id: fx.roles['store_admin'] as string,
        scope_type: 'store',
        store_id: s1.storeId,
        source: 'manual',
      }),
    );
    const storeAdmin = (storeId: string) => ({
      role_id: role(fx, 'store_admin'),
      scope_type: 'store',
      store_id: encodePublicId('str', storeId),
    });

    const refused = await call(
      'POST',
      '/invitation',
      fx.caller(inviter.user.id, [...ADMIN_CODES]),
      {
        emails: ['store-two@acme.test'],
        assignments: [orgAssignment(fx, 'member'), storeAdmin(s2.storeId)],
      },
    );
    expect(errorOf(refused)?.code).toBe('PRIVILEGE_ESCALATION');
    const context = (errorOf(refused)?.details as Json)['context'] as Json;
    expect(JSON.stringify(context)).toContain(encodePublicId('env', s2.environmentId));
    expect(JSON.stringify(context)).not.toContain(encodePublicId('env', s1.environmentId));
    const none = await runInScope({ kind: 'organization', organizationId: fx.organizationId }, () =>
      db.select().from(schema.invitation),
    );
    expect(none).toHaveLength(0);

    // The same role on the store the inviter does administer is allowed.
    const allowed = await call(
      'POST',
      '/invitation',
      fx.caller(inviter.user.id, [...ADMIN_CODES]),
      {
        emails: ['store-one@acme.test'],
        assignments: [orgAssignment(fx, 'member'), storeAdmin(s1.storeId)],
      },
    );
    expect(allowed.status).toBe(201);
  });

  it('counts pending invitations against the seat limit (AC-F02-08)', async () => {
    const fx = await createOrganization('Invites Four');
    const member = await addMember(fx, 'member');
    limits.staffSeats = 3;
    try {
      const first = await call('POST', '/invitation', fx.caller(fx.owner.id), {
        emails: ['seat1@acme.test'],
        assignments: [orgAssignment(fx, 'member')],
      });
      expect(first.status).toBe(201);
      const full = await call('POST', '/invitation', fx.caller(fx.owner.id), {
        emails: ['seat2@acme.test'],
        assignments: [orgAssignment(fx, 'member')],
      });
      expect(errorOf(full)?.code).toBe('PLAN_LIMIT_EXCEEDED');
      expect((errorOf(full)?.details as Json)['entitlement_key']).toBe('staff_seats.max');
      await call('POST', `/member/${member.publicId}/suspend`, fx.caller(fx.owner.id), {});
      const again = await call('POST', '/invitation', fx.caller(fx.owner.id), {
        emails: ['seat2@acme.test'],
        assignments: [orgAssignment(fx, 'member')],
      });
      expect(again.status).toBe(201);
    } finally {
      limits.staffSeats = null;
    }
  });

  it('limits resends and invalidates the previous link (AC-F02-12)', async () => {
    const fx = await createOrganization('Invites Five');
    const created = await call('POST', '/invitation', fx.caller(fx.owner.id), {
      emails: ['resend@acme.test'],
      assignments: [orgAssignment(fx, 'member')],
    });
    const id = ((created.body['items'] as Json[])[0] as Json)['id'] as string;
    const firstToken = tokenOf();
    let lastCode: string | undefined;
    let sent = 0;
    for (let i = 0; i < 8; i += 1) {
      clock = new Date(clock.getTime() + 11 * 60 * 1000);
      const response = await call('POST', `/invitation/${id}/resend`, fx.caller(fx.owner.id), {});
      if (response.status >= 400) {
        lastCode = errorOf(response)?.code;
        break;
      }
      sent += 1;
    }
    expect(lastCode).toBe('LIMIT_REACHED');
    expect(sent).toBe(4);
    expect(tokenOf()).not.toBe(firstToken);
    const old = await call(
      'POST',
      '/invitation/preview',
      { user: fx.owner.id },
      { token: firstToken },
    );
    expect(old.status).toBeGreaterThanOrEqual(400);
  });

  it('limits invitation previews to 30 a minute per IP', async () => {
    const send = (ip: string) =>
      test.app.inject({
        method: 'POST',
        url: '/org/api/invitation/preview',
        remoteAddress: ip,
        headers: { host: ORG_HOST },
        payload: { token: 'not-a-real-token' },
      });
    for (let i = 0; i < 30; i += 1) {
      expect((await send('203.0.113.7')).statusCode).not.toBe(429);
    }
    const refused = await send('203.0.113.7');
    expect(refused.statusCode).toBe(429);
    expect(refused.json<Json>()['errors']).toMatchObject([
      { code: 'RATE_LIMITED', details: { bucket: 'ip' } },
    ]);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    // Another address has its own bucket.
    expect((await send('203.0.113.8')).statusCode).not.toBe(429);
  });

  it('revokes a pending invitation', async () => {
    const fx = await createOrganization('Invites Six');
    const created = await call('POST', '/invitation', fx.caller(fx.owner.id), {
      emails: ['revoke@acme.test'],
      assignments: [orgAssignment(fx, 'member')],
    });
    const id = ((created.body['items'] as Json[])[0] as Json)['id'] as string;
    const revoked = await call('POST', `/invitation/${id}/revoke`, fx.caller(fx.owner.id), {});
    expect(revoked.status).toBe(200);
    const list = await call('GET', '/invitation?status=pending', fx.caller(fx.owner.id));
    expect((list.body['items'] as unknown[]).length).toBe(0);
  });
});

describe('custom roles (F02.7)', () => {
  it('creates, updates, duplicates and deletes a custom role', async () => {
    const fx = await createOrganization('Roles One');
    const created = await call('POST', '/role', fx.caller(fx.owner.id), {
      level: 'org',
      name: 'Support lead',
      permission_codes: ['org.members:read'],
    });
    expect(created.status).toBe(201);
    const id = created.body['id'] as string;
    const updated = await call('PATCH', `/role/${id}`, fx.caller(fx.owner.id), {
      permission_codes: ['org.members:read', 'org.roles:read'],
      expected_version: created.body['version'],
    });
    expect(updated.status).toBe(200);
    expect(updated.body['affected_members']).toBe(0);
    const copy = await call('POST', `/role/${id}/duplicate`, fx.caller(fx.owner.id), {
      name: 'Support lead 2',
    });
    expect(copy.status).toBe(200);
    const dup = await call('POST', '/role', fx.caller(fx.owner.id), {
      level: 'org',
      name: 'support LEAD',
      permission_codes: ['org.members:read'],
    });
    expect(errorOf(dup)?.code).toBe('UNIQUE');
    const gone = await call('DELETE', `/role/${id}`, fx.caller(fx.owner.id), {});
    expect(gone.status).toBe(200);
  });

  it('refuses codes the caller does not hold (AC-F02-34) and system roles', async () => {
    const fx = await createOrganization('Roles Two');
    const low = await addMember(fx, 'member');
    const escalate = await call('POST', '/role', fx.caller(low.user.id, ['org.roles:write']), {
      level: 'org',
      name: 'Sneaky',
      permission_codes: ['org.settings:manage_security'],
    });
    expect(errorOf(escalate)?.code).toBe('PRIVILEGE_ESCALATION');
    const system = await call('PATCH', `/role/${role(fx, 'admin')}`, fx.caller(fx.owner.id), {
      name: 'Boss',
    });
    expect(errorOf(system)?.code).toBe('STATE_TRANSITION');
  });

  it('blocks deleting a role that is in use unless the members move (BR-F02-35)', async () => {
    const fx = await createOrganization('Roles Three');
    const created = await call('POST', '/role', fx.caller(fx.owner.id), {
      level: 'org',
      name: 'Temp',
      permission_codes: ['org.members:read'],
    });
    const id = created.body['id'] as string;
    const target = await addMember(fx, 'member');
    await call('PUT', `/member/${target.publicId}/roles`, fx.caller(fx.owner.id), {
      assignments: [{ role_id: id, scope_type: 'organization' }],
    });
    const blocked = await call('DELETE', `/role/${id}`, fx.caller(fx.owner.id));
    expect(errorOf(blocked)?.code).toBe('DEPENDENCY');
    expect((errorOf(blocked)?.details as Json)['assignment_count']).toBe(1);
    const moved = await call('DELETE', `/role/${id}`, fx.caller(fx.owner.id), {
      reassign_to_role_id: role(fx, 'member'),
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  });

  it('keeps custom roles but refuses new ones after a downgrade (AC-F02-37)', async () => {
    const fx = await createOrganization('Roles Four');
    const created = await call('POST', '/role', fx.caller(fx.owner.id), {
      level: 'org',
      name: 'Before downgrade',
      permission_codes: ['org.members:read'],
    });
    expect(created.status).toBe(201);
    limits.customRoles = false;
    try {
      const refused = await call('POST', '/role', fx.caller(fx.owner.id), {
        level: 'org',
        name: 'After downgrade',
        permission_codes: ['org.members:read'],
      });
      expect(errorOf(refused)?.code).toBe('FEATURE_NOT_IN_PLAN');
      const still = await call(
        'GET',
        `/role/${created.body['id'] as string}`,
        fx.caller(fx.owner.id),
      );
      expect(still.status).toBe(200);
    } finally {
      limits.customRoles = true;
    }
  });
});

describe('security policy and ownership (F02.9)', () => {
  it('refuses an allowlist that excludes the caller (AC-F02-13) and previews the impact', async () => {
    const fx = await createOrganization('Security One');
    await addMember(fx, 'member');
    const locked = await call(
      'PUT',
      `/organization/${fx.orgPublic}/security-policy`,
      fx.caller(fx.owner.id),
      {
        ip_allowlist: ['10.0.0.0/8'],
      },
    );
    expect(errorOf(locked)?.code).toBe('INVALID');
    expect(errorOf(locked)?.field).toBe('ip_allowlist');
    const preview = await call(
      'POST',
      `/organization/${fx.orgPublic}/security-policy/preview`,
      fx.caller(fx.owner.id),
      { mfa_required: true },
    );
    expect((preview.body['impact'] as Json)['members_without_mfa']).toBe(2);
    const saved = await call(
      'PUT',
      `/organization/${fx.orgPublic}/security-policy`,
      fx.caller(fx.owner.id),
      {
        mfa_required: true,
        ip_allowlist: ['127.0.0.1'],
      },
    );
    expect(saved.status).toBe(200);
    expect((saved.body['security'] as Json)['mfa_required']).toBe(true);
    expect(test.mailer.sent.filter((m) => m.template === 'organization_mfa_required').length).toBe(
      2,
    );
  });

  it('requires an Owner to transfer, then moves ownership on acceptance (AC-F02-03)', async () => {
    const fx = await createOrganization('Ownership One');
    const target = await addMember(fx, 'admin');
    const notOwner = await call(
      'POST',
      `/organization/${fx.orgPublic}/transfer-ownership`,
      fx.caller(target.user.id, ['org.ownership:transfer']),
      { target_member_id: target.publicId },
    );
    expect(notOwner.status).toBe(403);

    const requested = await call(
      'POST',
      `/organization/${fx.orgPublic}/transfer-ownership`,
      fx.caller(fx.owner.id),
      { target_member_id: target.publicId, demote_self_to_role_id: role(fx, 'admin') },
    );
    expect(requested.status).toBe(200);
    const mail = test.mailer.last('ownership_transfer_requested');
    expect(mail?.to).toBe(target.user.email);
    const token = new URL(String(mail?.params['accept_url'])).searchParams.get('token') as string;

    const accepted = await call(
      'POST',
      '/organization/accept-ownership',
      { user: target.user.id },
      { token },
    );
    expect(accepted.status).toBe(200);
    const roles = await runInScope(
      { kind: 'organization', organizationId: fx.organizationId },
      async () => {
        const rows = await db
          .select({ member: schema.roleAssignment.member_id, key: schema.role.key })
          .from(schema.roleAssignment)
          .innerJoin(schema.role, sql`${schema.role.id} = ${schema.roleAssignment.role_id}`);
        return rows;
      },
    );
    expect(roles.find((r) => r.member === target.memberId)?.key).toBe('owner');
    expect(roles.find((r) => r.member === fx.ownerMemberId)?.key).toBe('admin');
    expect(test.mailer.sent.filter((m) => m.template === 'ownership_transferred').length).toBe(2);
    const events = await runInScope(
      { kind: 'organization', organizationId: fx.organizationId },
      () => db.select().from(schema.organizationEvent),
    );
    expect(events.map((e) => e.type)).toContain('organization.ownership_transferred');
  });

  it('lets an unaccepted transfer expire after 72 hours and can be cancelled', async () => {
    const fx = await createOrganization('Ownership Two');
    const target = await addMember(fx, 'admin');
    await call('POST', `/organization/${fx.orgPublic}/transfer-ownership`, fx.caller(fx.owner.id), {
      target_member_id: target.publicId,
    });
    const token = new URL(
      String(test.mailer.last('ownership_transfer_requested')?.params['accept_url']),
    ).searchParams.get('token') as string;
    const pending = await call(
      'GET',
      `/organization/${fx.orgPublic}/ownership-transfer`,
      fx.caller(fx.owner.id),
    );
    expect((pending.body['transfer'] as Json | null)?.['target_member_id']).toBe(target.publicId);
    const before = clock;
    clock = new Date(clock.getTime() + 73 * 3600 * 1000);
    try {
      const late = await call(
        'POST',
        '/organization/accept-ownership',
        { user: target.user.id },
        { token },
      );
      expect(errorOf(late)?.code).toBe('TOKEN_EXPIRED');
      const none = await call(
        'GET',
        `/organization/${fx.orgPublic}/ownership-transfer`,
        fx.caller(fx.owner.id),
      );
      expect(none.body['transfer']).toBeNull();
    } finally {
      clock = before;
    }
    await call('POST', `/organization/${fx.orgPublic}/transfer-ownership`, fx.caller(fx.owner.id), {
      target_member_id: target.publicId,
    }).then((r) => {
      expect(r.status).toBe(409);
    });
    const cancelled = await call(
      'POST',
      `/organization/${fx.orgPublic}/cancel-ownership-transfer`,
      fx.caller(fx.owner.id),
      {},
    );
    expect(cancelled.status).toBe(200);
  });
});

describe('MFA reset and internal provisioning (F02.8)', () => {
  it('lets an Owner reset the MFA of another member (BR-F02-28)', async () => {
    const fx = await createOrganization('Reset One');
    const target = await addMember(fx, 'member');
    await runInScope({ kind: 'platform' }, () =>
      db
        .update(schema.userAccount)
        .set({ mfa_enabled: true })
        .where(sql`id = ${target.user.id}::uuid`),
    );
    const response = await call(
      'POST',
      `/member/${target.publicId}/reset-mfa`,
      fx.caller(fx.owner.id),
      {},
    );
    expect(response.status).toBe(200);
    const [row] = await runInScope({ kind: 'platform' }, () =>
      db
        .select()
        .from(schema.userAccount)
        .where(sql`id = ${target.user.id}::uuid`),
    );
    expect(row?.mfa_enabled).toBe(false);
    expect(test.mailer.last('member_mfa_reset')?.to).toBe(target.user.email);
    const self = await call(
      'POST',
      `/member/${encodePublicId('mem', fx.ownerMemberId)}/reset-mfa`,
      fx.caller(fx.owner.id),
      {},
    );
    expect(self.status).toBeGreaterThanOrEqual(400);
  });
});

describe('sweeper (BR-F02-37, AC-F02-35)', () => {
  it('ends expired assignments with a Member fallback and expires invitations', async () => {
    const fx = await createOrganization('Sweep One');
    const target = await addMember(fx, 'admin');
    const past = new Date(Date.now() - 1000);
    await runInScope({ kind: 'organization', organizationId: fx.organizationId }, async () => {
      await db
        .update(schema.roleAssignment)
        .set({ expires_at: past })
        .where(sql`member_id = ${target.memberId}::uuid`);
    });
    await call('POST', '/invitation', fx.caller(fx.owner.id), {
      emails: ['late@acme.test'],
      assignments: [orgAssignment(fx, 'member')],
    });
    await runInScope({ kind: 'organization', organizationId: fx.organizationId }, () =>
      db.update(schema.invitation).set({ expires_at: past }),
    );
    clock = new Date();
    const sweeper = memberSweeperFor({
      access: new AccessResolver(new AllowAllEntitlements()),
      audit: test.audit,
      mailer: test.mailer,
      now: () => clock,
    });
    const changed = await sweeper.tick();
    expect(changed).toBeGreaterThanOrEqual(2);
    const state = await runInScope(
      { kind: 'organization', organizationId: fx.organizationId },
      async () => ({
        assignments: await db
          .select({ key: schema.role.key })
          .from(schema.roleAssignment)
          .innerJoin(schema.role, sql`${schema.role.id} = ${schema.roleAssignment.role_id}`)
          .where(sql`member_id = ${target.memberId}::uuid`),
        invitations: await db.select().from(schema.invitation),
        events: await db.select().from(schema.organizationEvent),
      }),
    );
    expect(state.assignments.map((a) => a.key)).toEqual(['member']);
    expect(state.invitations[0]?.status).toBe('expired');
    expect(state.events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['member.role_changed', 'invitation.expired']),
    );
  });
});

describe('internal provisioning (F02.8)', () => {
  it('provisions a JIT member with the Member role, never as Owner', async () => {
    const fx = await createOrganization('Provision One');
    const user = await createUser();
    const provisioning = memberProvisioningFor({
      access: new AccessResolver(new AllowAllEntitlements()),
      audit: test.audit,
      mailer: test.mailer,
      now: () => clock,
    });
    const first = await provisioning.provision({
      organizationId: fx.organizationId,
      userId: user.id,
      source: 'jit',
    });
    expect(first.created).toBe(true);
    const again = await provisioning.provision({
      organizationId: fx.organizationId,
      userId: user.id,
      source: 'jit',
    });
    expect(again).toEqual({ memberId: first.memberId, created: false });
    const keys = await runInScope({ kind: 'organization', organizationId: fx.organizationId }, () =>
      db
        .select({ key: schema.role.key })
        .from(schema.roleAssignment)
        .innerJoin(schema.role, sql`${schema.role.id} = ${schema.roleAssignment.role_id}`)
        .where(sql`member_id = ${first.memberId}::uuid`),
    );
    expect(keys.map((k) => k.key)).toEqual(['member']);
    await expect(
      provisioning.provision({
        organizationId: fx.organizationId,
        userId: (await createUser()).id,
        source: 'scim',
        roleId: fx.roles['owner'] as string,
      }),
    ).rejects.toMatchObject({ items: [{ code: 'INVALID', field: 'role_id' }] });
    expect(await provisioning.ownerCount(fx.organizationId)).toBe(1);
  });
});
