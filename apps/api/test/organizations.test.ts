import 'reflect-metadata';
import { decodePublicId, type Organization } from '@commerce/contracts';
import { db, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrganizationRoles } from '../src/organizations/ports.js';
import { createUser, ORG_HOST, startOrgApp, type OrgTestApp } from './support/org-app.js';

const seeded: { organizationId: string; ownerMemberId: string }[] = [];
let failSeeding = false;
const roles: OrganizationRoles = {
  seedForNewOrganization(input) {
    if (failSeeding) return Promise.reject(new Error('seeding failed'));
    seeded.push({ organizationId: input.organizationId, ownerMemberId: input.ownerMemberId });
    return Promise.resolve();
  },
};

let test: OrgTestApp;
beforeAll(async () => {
  test = await startOrgApp({ roles, maxOwnedOrganizations: 3, brandNames: ['commerce'] });
});
afterAll(async () => {
  await test.close();
});

type Caller = { user: string; org?: string; permissions?: string[] };
type Json = Record<string, unknown>;

async function call(
  method: 'GET' | 'POST' | 'PATCH',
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

const create = (user: string, body: Json) =>
  call('POST', '/organization', { user }, { default_region_code: 'eu-central', ...body });

function errorOf(response: { body: Json }) {
  return (response.body['errors'] as { code: string; field?: string; details?: Json }[])[0];
}

describe('organization.create (BR-F02-01, BR-F02-02)', () => {
  it('creates the organization, its Owner member, the event and the audit entry in one go', async () => {
    const user = await createUser();
    const response = await create(user.id, { name: 'Acme', website_url: 'https://acme.test' });
    expect(response.status).toBe(201);
    const org = response.body as unknown as Organization;
    expect(org).toMatchObject({
      name: 'Acme',
      slug: 'acme',
      status: 'active',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
      primary_email: user.email,
      primary_email_verified: true,
      website_url: 'https://acme.test',
      version: 1,
    });
    const organizationId = decodePublicId('org', org.id) as string;

    const members = await runInScope({ kind: 'organization', organizationId }, () =>
      db.select().from(schema.organizationMember),
    );
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      user_account_id: user.id,
      source: 'owner_bootstrap',
      status: 'active',
    });
    expect(seeded).toContainEqual({ organizationId, ownerMemberId: members[0]?.id });

    const events = await runInScope({ kind: 'organization', organizationId }, () =>
      db.select().from(schema.organizationEvent),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'organization.created',
      subject_id: organizationId,
      subject_sequence: 1,
      actor_type: 'user',
      actor_id: user.id,
    });
    expect(events[0]?.data).toMatchObject({ slug: 'acme', home_region_code: 'eu-central' });

    expect(
      test.audit.entries.find((entry) => entry.organizationId === organizationId),
    ).toMatchObject({
      operation: 'organization.create',
      action: 'create',
      resource: { type: 'organization', id: organizationId },
      actor: { type: 'user', id: user.id },
    });
  });

  it('gives US users the us-east home region', async () => {
    const user = await createUser();
    const response = await create(user.id, { name: 'Stars Inc', default_region_code: 'us-east' });
    expect(response.body).toMatchObject({
      default_region_code: 'us-east',
      home_region_code: 'us-east',
    });
  });

  it('refuses a user whose email is not verified', async () => {
    const user = await createUser({ verified: false, status: 'pending_verification' });
    const response = await create(user.id, { name: 'Nope' });
    expect(response.status).toBe(403);
    expect(errorOf(response)).toMatchObject({
      code: 'PERMISSION_DENIED',
      details: { reason: 'email_not_verified' },
    });
  });

  it('numbers colliding slugs and keeps explicit ones unique (BR-F02-03)', async () => {
    const a = await createUser();
    const b = await createUser();
    expect((await create(a.id, { name: 'Shop' })).body).toMatchObject({ slug: 'shop' });
    expect((await create(b.id, { name: 'Shop' })).body).toMatchObject({ slug: 'shop-2' });
    const taken = await create(b.id, { name: 'Other', slug: 'shop' });
    expect(taken.status).toBe(409);
    expect(errorOf(taken)).toMatchObject({ code: 'UNIQUE', field: 'slug' });
  });

  it('rejects reserved, malformed and brand slugs', async () => {
    const user = await createUser();
    for (const [slug, reason] of [
      ['admin', 'reserved'],
      ['commerce-shop', 'reserved'],
      ['Bad Slug', 'format'],
      ['ab', 'length'],
    ] as const) {
      const response = await create(user.id, { name: 'Valid name', slug });
      expect(response.status, slug).toBe(422);
      expect(errorOf(response), slug).toMatchObject({
        code: 'INVALID',
        field: 'slug',
        details: { reason },
      });
    }
  });

  it('rejects unknown and non-standard regions', async () => {
    const user = await createUser();
    const unknown = await create(user.id, { name: 'Valid name', default_region_code: 'mars-1' });
    expect(errorOf(unknown)).toMatchObject({ code: 'INVALID_REFERENCE' });
    const premium = await create(user.id, { name: 'Valid name', default_region_code: 'eu-west' });
    expect(premium.status).toBe(422);
    expect(errorOf(premium)).toMatchObject({
      code: 'REGION_NOT_AVAILABLE',
      field: 'default_region_code',
    });
  });

  it('stops at the number of organizations a user may own', async () => {
    const user = await createUser();
    for (const name of ['One org', 'Two org', 'Three org']) {
      expect((await create(user.id, { name })).status).toBe(201);
    }
    const fourth = await create(user.id, { name: 'Four org' });
    expect(fourth.status).toBe(409);
    expect(errorOf(fourth)).toMatchObject({ code: 'ORG_LIMIT_REACHED', details: { limit: 3 } });
  });

  it('rolls everything back when a step fails', async () => {
    const user = await createUser();
    failSeeding = true;
    try {
      const response = await create(user.id, { name: 'Rolled back' });
      expect(response.status).toBe(500);
    } finally {
      failSeeding = false;
    }
    const found = await runInScope({ kind: 'platform' }, async () => ({
      memberships: await db.execute(
        sql`select * from scope_resolution.memberships_of_user(${user.id}::uuid)`,
      ),
      organizations: await db
        .select()
        .from(schema.organization)
        .where(sql`slug = 'rolled-back'`),
    }));
    expect(found.memberships.rows).toHaveLength(0);
    expect(found.organizations).toHaveLength(0);
  });
});

describe('organization.list_mine and organization.get (BR-F02-12)', () => {
  it('lists the caller’s organizations only, ordered by name, with paging', async () => {
    const owner = await createUser();
    const other = await createUser();
    for (const name of ['Bravo list', 'Alpha list', 'Charlie list'])
      await create(owner.id, { name });
    await create(other.id, { name: 'Delta list' });

    const first = await call('GET', '/organization?first=2', { user: owner.id });
    const page = first.body as unknown as {
      items: {
        organization: Organization;
        membership_status: string;
        org_role: null;
        stores_count: number;
      }[];
      page_info: { has_next_page: boolean; end_cursor: string };
    };
    expect(page.items.map((item) => item.organization.name)).toEqual(['Alpha list', 'Bravo list']);
    expect(page.items[0]).toMatchObject({ membership_status: 'active', stores_count: 0 });
    expect(page.page_info.has_next_page).toBe(true);

    const next = await call(
      'GET',
      `/organization?first=2&after=${encodeURIComponent(page.page_info.end_cursor)}`,
      { user: owner.id },
    );
    const names = (next.body as unknown as { items: { organization: Organization }[] }).items.map(
      (item) => item.organization.name,
    );
    expect(names).toEqual(['Charlie list']);

    const theirs = await call('GET', '/organization', { user: other.id });
    expect((theirs.body as unknown as { items: unknown[] }).items).toHaveLength(1);
  });

  it('shows a suspended membership as such', async () => {
    const user = await createUser();
    const org = (await create(user.id, { name: 'Suspended me' })).body as unknown as Organization;
    const organizationId = decodePublicId('org', org.id) as string;
    await runInScope({ kind: 'organization', organizationId }, () =>
      db.update(schema.organizationMember).set({ status: 'suspended' }),
    );
    const list = await call('GET', '/organization', { user: user.id });
    expect(
      (list.body as unknown as { items: { membership_status: string }[] }).items[0]
        ?.membership_status,
    ).toBe('suspended');
    expect((await call('GET', `/organization/${org.id}`, { user: user.id })).status).toBe(200);
  });

  it('returns an organization to its members by id or slug and hides it from everybody else', async () => {
    const member = await createUser();
    const stranger = await createUser();
    const org = (await create(member.id, { name: 'Private org' })).body as unknown as Organization;
    expect((await call('GET', `/organization/${org.id}`, { user: member.id })).body).toMatchObject({
      slug: 'private-org',
    });
    expect((await call('GET', '/organization/private-org', { user: member.id })).status).toBe(200);
    expect((await call('GET', `/organization/${org.id}`, { user: stranger.id })).status).toBe(404);
    expect((await call('GET', '/organization/private-org', { user: stranger.id })).status).toBe(
      404,
    );
    expect((await call('GET', '/organization/no-such-org', { user: member.id })).status).toBe(404);
  });
});

describe('organization.update (BR-F02-03, BR-F02-04)', () => {
  async function makeOrg(name: string) {
    const user = await createUser();
    const org = (await create(user.id, { name })).body as unknown as Organization;
    const organizationId = decodePublicId('org', org.id) as string;
    const caller: Caller = {
      user: user.id,
      org: organizationId,
      permissions: ['org.settings:write'],
    };
    return { user, org, organizationId, caller };
  }

  it('needs org.settings:write', async () => {
    const { org, user, organizationId } = await makeOrg('Needs perm');
    const response = await call(
      'PATCH',
      `/organization/${org.id}`,
      { user: user.id, org: organizationId, permissions: [] },
      { name: 'X Y' },
    );
    expect(response.status).toBe(403);
    expect(errorOf(response)).toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('changes the profile, bumps the version and writes the event and audit entry with the diff', async () => {
    const { org, caller, organizationId } = await makeOrg('Profile org');
    const response = await call('PATCH', `/organization/${org.id}`, caller, {
      name: 'Profile org 2',
      industry: 'Fashion',
      company_size: '2_10',
      expected_version: 1,
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      name: 'Profile org 2',
      industry: 'Fashion',
      company_size: '2_10',
      version: 2,
    });

    const events = await runInScope({ kind: 'organization', organizationId }, () =>
      db
        .select()
        .from(schema.organizationEvent)
        .where(sql`type = 'organization.updated'`),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.changes).toEqual({
      name: ['Profile org', 'Profile org 2'],
      industry: [null, 'Fashion'],
      company_size: [null, '2_10'],
    });
    expect(
      test.audit.entries.filter(
        (e) => e.operation === 'organization.update' && e.organizationId === organizationId,
      ),
    ).toHaveLength(1);

    const stale = await call('PATCH', `/organization/${org.id}`, caller, {
      name: 'Stale one',
      expected_version: 1,
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale)).toMatchObject({ code: 'CONFLICT' });
  });

  it('allows one slug change per 30 days and keeps the old slug resolving for that long', async () => {
    const { org, caller, user } = await makeOrg('Slug org');
    const changed = await call('PATCH', `/organization/${org.id}`, caller, { slug: 'slug-new' });
    expect(changed.body).toMatchObject({ slug: 'slug-new' });
    const again = await call('PATCH', `/organization/${org.id}`, caller, { slug: 'slug-newer' });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toMatchObject({ code: 'SLUG_CHANGE_TOO_SOON' });
    expect(typeof errorOf(again)?.details?.['next_allowed_at']).toBe('string');
    // The old address still opens the organization (the dashboard redirects).
    expect((await call('GET', '/organization/slug-org', { user: user.id })).body).toMatchObject({
      slug: 'slug-new',
    });
    const taken = await call('PATCH', `/organization/${org.id}`, caller, { slug: 'admin' });
    expect(errorOf(taken)).toMatchObject({ code: 'INVALID' });
  });

  it('keeps the old primary email until the new one is verified', async () => {
    const { org, caller, user } = await makeOrg('Email org');
    const response = await call('PATCH', `/organization/${org.id}`, caller, {
      primary_email: 'Billing@Email-Org.test',
    });
    expect(response.body).toMatchObject({
      primary_email: user.email,
      pending_primary_email: 'billing@email-org.test',
    });
  });

  it('refuses writes to an organization that is not active', async () => {
    const { org, caller, organizationId } = await makeOrg('Frozen org');
    for (const [status, code] of [
      ['read_only', 'ORG_READ_ONLY'],
      ['suspended', 'ORG_SUSPENDED'],
      ['pending_deletion', 'ORG_PENDING_DELETION'],
    ] as const) {
      await runInScope({ kind: 'platform' }, () =>
        db
          .update(schema.organization)
          .set({ status })
          .where(sql`id = ${organizationId}`),
      );
      const response = await call('PATCH', `/organization/${org.id}`, caller, {
        name: 'Frozen two',
      });
      expect(response.status, status).toBe(403);
      expect(errorOf(response), status).toMatchObject({ code });
    }
  });

  it('cannot reach another organization through the id', async () => {
    const a = await makeOrg('Org Aaa');
    const b = await makeOrg('Org Bbb');
    const response = await call('PATCH', `/organization/${b.org.id}`, a.caller, { name: 'Hijack' });
    expect(response.status).toBe(404);
  });
});
