import { revokePersonalTokensForMember } from '../api-keys/personal-tokens.js';
import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ListSpec,
  type memberAddAssignment,
  type memberGet,
  type memberLeave,
  type memberList,
  type memberReactivate,
  type memberRemove,
  type memberRemoveAssignment,
  type memberSuspend,
  type memberUpdateProfile,
  type memberUpdateRoles,
} from '@commerce/contracts';
import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { organizationError } from '../organizations/errors.js';
import { normalizeAssignments, type NormalizedAssignment } from './assignments.js';
import { checkGrant, isOwner, type Escalation, type RoleInfo } from './escalation.js';
import { OWNERS_PER_ORG_MAX } from './ports.js';
import {
  activeOwnerIds,
  loadAssignments,
  loadEnvironments,
  loadMember,
  lockOrganization,
  memberOfUser,
  presentAssignment,
  presentMember,
  presentMemberDetail,
  snapshotAssignment,
  toAssignmentRow,
  type LoadedAssignment,
  type MemberRow,
} from './queries.js';
import { checkSeats } from './seats.js';
import {
  actingUserId,
  assertOrganizationWritable,
  emit,
  holds,
  mailUser,
  requireCode,
  writeAudit,
  type MemberDeps,
} from './support.js';

const LIST_SPEC: ListSpec = {
  sortable: ['name', 'email', 'joined_at', 'last_active_at'],
  defaultSort: [{ field: 'name' }],
};
const COLUMNS: SortColumns = {
  id: sql`m.id`,
  name: sql`coalesce(u.full_name, u.email::text)`,
  email: sql`u.email::text`,
  joined_at: sql`m.joined_at`,
  last_active_at: sql`m.last_active_at`,
};
const AUDIT_SCHEMA = { types: { assignments: 'array' as const } };

export function escalationError(escalation: Escalation): ApiError {
  return organizationError('PRIVILEGE_ESCALATION', {
    details: {
      reason: escalation.reason,
      missing_codes: escalation.missing_codes,
      context: escalation.context,
    },
  });
}

function memberId(value: string): string {
  const id = decodePublicId('mem', value);
  if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
  return id;
}

const SENSITIVE_WRITE = /^org\..+:write$/;

/** BR-F02-39: Owner/Admin or any `org.*:write` code needs step-up. */
export function isSensitiveRole(role: Pick<RoleInfo, 'key' | 'codes'>): boolean {
  return (
    role.key === 'owner' || role.key === 'admin' || role.codes.some((c) => SENSITIVE_WRITE.test(c))
  );
}

function labelOf(a: {
  role: { name: string };
  scope_type: string;
  store_id: string | null;
  environment_id: string | null;
}): string {
  return `${a.role.name}@${a.scope_type}${a.store_id ? `:${a.store_id}` : ''}${a.environment_id ? `:${a.environment_id}` : ''}`;
}

function keyOfRow(a: {
  role_id: string;
  scope_type: string;
  store_id: string | null;
  environment_id: string | null;
}): string {
  return [a.role_id, a.scope_type, a.store_id, a.environment_id].join('|');
}

/** Who is acting: their member row and effective assignments (for §8.4). */
export async function actorAccess(context: OperationContext) {
  const userId = actingUserId(context);
  const member = await memberOfUser(userId);
  const loaded = member ? await loadAssignments([member.id]) : [];
  return { userId, memberId: member?.id ?? null, assignments: loaded.map(toAssignmentRow) };
}

export async function assertNotLastOwner(targetMemberId: string): Promise<void> {
  const owners = await activeOwnerIds();
  if (owners.includes(targetMemberId) && owners.length <= 1) throw organizationError('LAST_OWNER');
}

export function insertAssignmentValues(
  organizationId: string,
  memberIdValue: string,
  a: NormalizedAssignment,
  grantedBy: string | null,
  source: 'manual' | 'invitation' | 'system' | 'jit' | 'scim' = 'manual',
  sourceRef: string | null = null,
) {
  return {
    organization_id: organizationId,
    member_id: memberIdValue,
    role_id: a.role.id,
    scope_type: a.scope_type,
    store_id: a.store_id,
    environment_id: a.environment_id,
    environment_types: a.environment_types === null ? null : [...a.environment_types],
    channel_ids: a.channel_ids === null ? null : [...a.channel_ids],
    expires_at: a.expires_at,
    source,
    source_ref: sourceRef,
    granted_by_user_id: grantedBy,
    created_by_type: 'user' as const,
    created_by_id: grantedBy,
  };
}

async function bumpMember(
  member: MemberRow,
  context: OperationContext,
  set: Partial<MemberRow> = {},
) {
  const rows = await db
    .update(schema.organizationMember)
    .set({
      ...set,
      version: member.version + 1,
      updated_at: new Date(),
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    })
    .where(eq(schema.organizationMember.id, member.id))
    .returning();
  return rows[0] as MemberRow;
}

export type AssignmentChange = {
  added: LoadedAssignment[];
  removed: LoadedAssignment[];
};

/** Re-reads the member's rows after a change and emits `member.role_changed` + mails them. */
async function announceRoleChange(
  deps: MemberDeps,
  context: OperationContext,
  member: MemberRow,
  userEmail: { email: string; dashboard_language: string },
  organization: { id: string; name: string },
  change: AssignmentChange,
  reason: 'manual' | 'expired' | 'scim' | 'jit' | 'channel_deleted' | 'role_deleted',
  options: { notify: boolean },
): Promise<void> {
  await emit(
    context,
    'member.role_changed',
    { id: member.id },
    {
      member_id: encodePublicId('mem', member.id),
      user_id: encodePublicId('usr', member.user_account_id),
      added: change.added.map(snapshotAssignment),
      removed: change.removed.map(snapshotAssignment),
      reason,
    },
  );
  deps.access.invalidate(organization.id);
  if (options.notify) {
    const roles = await loadAssignments([member.id]);
    const orgRole = roles.find((r) => r.role.level === 'org');
    await mailUser(deps, 'member_access_changed', userEmail, {
      organization_name: organization.name,
      org_role: orgRole?.role.name ?? '',
      access_url: deps.dashboardUrl('/account'),
    });
  }
}

export function memberHandlers(deps: MemberDeps) {
  const { now } = deps;

  async function assertCanGrantAll(
    context: OperationContext,
    assignments: readonly NormalizedAssignment[],
  ): Promise<{
    actor: Awaited<ReturnType<typeof actorAccess>>;
    environments: Awaited<ReturnType<typeof loadEnvironments>>;
  }> {
    const actor = await actorAccess(context);
    const environments = await loadEnvironments();
    for (const target of assignments) {
      const problem = checkGrant({ actor: actor.assignments, target, environments, now: now() });
      if (problem) throw escalationError(problem);
    }
    return { actor, environments };
  }

  async function orgOf(context: OperationContext) {
    return lockOrganization(context.principal.organizationId);
  }

  const handlers = {
    // F02 §9.2. Members without `org.members:read` see only themselves.
    list: async (input, context) => {
      const list = resolveList(input, LIST_SPEC);
      const userId = actingUserId(context);
      const canRead = holds(context, 'org.members:read');
      const org = (
        await db
          .select()
          .from(schema.organization)
          .where(eq(schema.organization.id, context.principal.organizationId))
          .limit(1)
      )[0];
      const domains = org?.allowed_email_domains ?? [];
      const cursorQuery = {
        op: 'member.list',
        filter: {
          status: input.status ?? null,
          role_id: input.role_id ?? null,
          store_id: input.store_id ?? null,
          environment_id: input.environment_id ?? null,
          source: input.source ?? null,
          has_mfa: input.has_mfa ?? null,
          outside: input.outside_allowed_domains ?? null,
          before: input.last_active_before ?? null,
        },
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const roleId = input.role_id === undefined ? undefined : decodePublicId('rol', input.role_id);
      const storeId =
        input.store_id === undefined ? undefined : decodePublicId('str', input.store_id);
      const envId =
        input.environment_id === undefined
          ? undefined
          : decodePublicId('env', input.environment_id);
      if (
        (input.role_id !== undefined && roleId === undefined) ||
        (input.store_id !== undefined && storeId === undefined) ||
        (input.environment_id !== undefined && envId === undefined)
      ) {
        throw new ApiError({ code: 'INVALID', field: 'filter' });
      }
      const search = list.search ? `%${list.search.replaceAll(/[%_\\]/g, '\\$&')}%` : undefined;
      const outside = input.outside_allowed_domains;
      const found = await db.execute<{ id: string }>(sql`
        select m.id, ${COLUMNS['name']} as name, ${COLUMNS['email']} as email, m.joined_at, m.last_active_at
          from organization_member m
          join user_account u on u.id = m.user_account_id
         where ${canRead ? sql`true` : sql`m.user_account_id = ${userId}::uuid`}
           and ${input.status ? sql`m.status = ${input.status}` : sql`true`}
           and ${input.source ? sql`m.source = ${input.source}` : sql`true`}
           and ${input.has_mfa === undefined ? sql`true` : sql`u.mfa_enabled = ${input.has_mfa}`}
           and ${input.last_active_before ? sql`(m.last_active_at is null or m.last_active_at < ${new Date(input.last_active_before)})` : sql`true`}
           and ${roleId ? sql`exists (select 1 from role_assignment a where a.member_id = m.id and a.role_id = ${roleId}::uuid)` : sql`true`}
           and ${storeId ? sql`exists (select 1 from role_assignment a where a.member_id = m.id and a.store_id = ${storeId}::uuid)` : sql`true`}
           and ${envId ? sql`exists (select 1 from role_assignment a where a.member_id = m.id and a.environment_id = ${envId}::uuid)` : sql`true`}
           and ${
             outside === undefined || domains.length === 0
               ? sql`true`
               : outside
                 ? sql`lower(split_part(u.email::text, '@', 2)) <> all (${sql.raw(`ARRAY[${domains.map((d) => `'${d.replaceAll("'", "''")}'`).join(',')}]::text[]`)})`
                 : sql`lower(split_part(u.email::text, '@', 2)) = any (${sql.raw(`ARRAY[${domains.map((d) => `'${d.replaceAll("'", "''")}'`).join(',')}]::text[]`)})`
           }
           and ${search ? sql`(coalesce(u.full_name, '') ilike ${search} or u.email::text ilike ${search})` : sql`true`}
           and ${after ? keysetWhere(list.sort, after, COLUMNS) : sql`true`}
         order by ${orderBy(list.sort, COLUMNS)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((r) => r.id);
      const assignments = await loadAssignments(ids);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select({ member: schema.organizationMember, user: schema.userAccount })
              .from(schema.organizationMember)
              .innerJoin(
                schema.userAccount,
                eq(schema.userAccount.id, schema.organizationMember.user_account_id),
              )
              .where(inArray(schema.organizationMember.id, ids));
      const byId = new Map(rows.map((r) => [r.member.id, r]));
      const showNote = holds(context, 'org.members:write');
      const items = ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [presentMember(row.member, row.user, assignments, domains, { showNote })] : [];
      });
      return { items, page_info: page.page_info };
    },

    get: async (input, context) => {
      const id = memberId(input.id);
      const userId = actingUserId(context);
      const { member, user } = await loadMember(id);
      if (member.user_account_id !== userId && !holds(context, 'org.members:read')) {
        throw new ApiError({ code: 'NOT_FOUND' });
      }
      const assignments = await loadAssignments([id]);
      const org = (
        await db
          .select()
          .from(schema.organization)
          .where(eq(schema.organization.id, context.principal.organizationId))
          .limit(1)
      )[0];
      return presentMemberDetail(member, user, assignments, org?.allowed_email_domains ?? [], {
        showNote: holds(context, 'org.members:write'),
      });
    },

    // F02 §9.2 `member.update_roles`.
    updateRoles: async (input, context) => {
      const org = await orgOf(context);
      assertOrganizationWritable(org.status);
      const id = memberId(input.id);
      const { member, user } = await loadMember(id);
      assertExpectedVersion(member.version, input.expected_version);
      const existing = await loadAssignments([id]);
      const managed = existing.filter((e) =>
        ['manual', 'invitation', 'system'].includes(e.assignment.source),
      );
      const locked = existing.filter(
        (e) => !['manual', 'invitation', 'system'].includes(e.assignment.source),
      );
      const restrictions = new Map(
        existing.map((e) => [keyOfRow(e.assignment), e.assignment.channel_ids]),
      );
      const desired = await normalizeAssignments(input.assignments, {
        now: now(),
        entitlements: deps.entitlements,
        organizationId: org.id,
        requireOneOrgRole: true,
        existingChannelRestrictions: restrictions,
      });
      const actor = await actorAccess(context);
      const isSelf = actor.memberId === id;
      const environments = await loadEnvironments();

      const desiredOrg = desired.find((d) => d.role.level === 'org') as NormalizedAssignment;
      const lockedOrg = locked.find((l) => l.role.level === 'org');
      if (lockedOrg && lockedOrg.role.id !== desiredOrg.role.id) {
        throw new ApiError({
          code: 'INVALID',
          field: 'assignments',
          details: { reason: 'org_role_managed_by_identity_provider' },
        });
      }
      const currentOrg = existing.find((e) => e.role.level === 'org');
      const desiredKeys = new Map(desired.map((d) => [keyOfRow({ ...d, role_id: d.role.id }), d]));
      const lockedKeys = new Set(locked.map((l) => keyOfRow(l.assignment)));

      const removed: LoadedAssignment[] = [];
      const kept: LoadedAssignment[] = [];
      for (const e of managed) {
        const want = desiredKeys.get(keyOfRow(e.assignment));
        if (!want || !sameShape(want, e)) removed.push(e);
        else kept.push(e);
      }
      const keptKeys = new Set(kept.map((k) => keyOfRow(k.assignment)));
      const toAdd = desired.filter((d) => {
        const key = keyOfRow({ ...d, role_id: d.role.id });
        return !keptKeys.has(key) && !lockedKeys.has(key);
      });
      if (removed.length === 0 && toAdd.length === 0) {
        return presentMemberDetail(member, user, existing, org.allowed_email_domains, {
          showNote: holds(context, 'org.members:write'),
        });
      }

      if (isSelf) {
        const onlyStoreRemovals =
          toAdd.length === 0 && removed.every((r) => r.role.level === 'store');
        if (!onlyStoreRemovals) throw organizationError('SELF_DEMOTION');
      }
      const losesOwner = currentOrg?.role.key === 'owner' && desiredOrg.role.key !== 'owner';
      if (losesOwner) {
        if (!isOwner(actor.assignments)) {
          throw escalationError({
            reason: 'codes',
            missing_codes: ['owner'],
            context: { organization: true },
          });
        }
        await assertNotLastOwner(id);
      }
      if (desiredOrg.role.key === 'owner' && currentOrg?.role.key !== 'owner') {
        const owners = await activeOwnerIds();
        if (owners.length >= OWNERS_PER_ORG_MAX) {
          throw new ApiError({
            code: 'INVALID',
            field: 'assignments',
            details: { reason: 'owners_limit', limit: OWNERS_PER_ORG_MAX },
          });
        }
      }
      for (const target of toAdd) {
        const problem = checkGrant({ actor: actor.assignments, target, environments, now: now() });
        if (problem) throw escalationError(problem);
      }
      const sensitive =
        toAdd.some((a) => isSensitiveRole(a.role)) ||
        removed.some((r) => isSensitiveRole({ key: r.role.key, codes: r.codes }));
      if (sensitive) await deps.stepUp.require(context);

      // Apply: removals first, because a member holds one organization-level role at a time.
      if (removed.length > 0) {
        await db.delete(schema.roleAssignment).where(
          inArray(
            schema.roleAssignment.id,
            removed.map((r) => r.assignment.id),
          ),
        );
      }
      const actorUser = actor.userId;
      if (toAdd.length > 0) {
        await db.insert(schema.roleAssignment).values(
          toAdd.map((a) => ({
            id: newId(),
            ...insertAssignmentValues(org.id, id, a, actorUser),
          })),
        );
      }
      const after = await loadAssignments([id]);
      const addedLoaded = after.filter(
        (a) => !existing.some((e) => e.assignment.id === a.assignment.id),
      );
      const updated = await bumpMember(member, context);
      await announceRoleChange(
        deps,
        context,
        updated,
        user,
        org,
        { added: addedLoaded, removed },
        'manual',
        { notify: !isSelf },
      );
      await writeAudit(deps, context, {
        operation: 'member.update_roles',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'organization_member', id, display: user.email },
        before: { assignments: existing.map((e) => labelOf(presentFlat(e))) },
        after: { assignments: after.map((e) => labelOf(presentFlat(e))) },
        schema: AUDIT_SCHEMA,
      });
      return presentMemberDetail(updated, user, after, org.allowed_email_domains, {
        showNote: holds(context, 'org.members:write'),
      });
    },

    addAssignment: async (input, context) => {
      const org = await orgOf(context);
      assertOrganizationWritable(org.status);
      const id = memberId(input.member_id);
      const { member, user } = await loadMember(id);
      const [normalized] = await normalizeAssignments([input.assignment], {
        now: now(),
        entitlements: deps.entitlements,
        organizationId: org.id,
        requireOneOrgRole: false,
      });
      const target = normalized as NormalizedAssignment;
      if (target.role.level === 'org') {
        throw new ApiError({
          code: 'INVALID',
          field: 'assignment.role_id',
          details: { reason: 'use_update_roles_for_org_role' },
        });
      }
      const { actor } = await assertCanGrantAll(context, [target]);
      if (actor.memberId === id) throw organizationError('SELF_DEMOTION');
      if (isSensitiveRole(target.role)) await deps.stepUp.require(context);
      const dup = await db
        .select({ id: schema.roleAssignment.id })
        .from(schema.roleAssignment)
        .where(
          and(
            eq(schema.roleAssignment.member_id, id),
            eq(schema.roleAssignment.role_id, target.role.id),
            eq(schema.roleAssignment.scope_type, target.scope_type),
            eq(schema.roleAssignment.source, 'manual'),
            target.store_id
              ? eq(schema.roleAssignment.store_id, target.store_id)
              : sql`store_id is null`,
            target.environment_id
              ? eq(schema.roleAssignment.environment_id, target.environment_id)
              : sql`environment_id is null`,
          ),
        )
        .limit(1);
      if (dup.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'assignment' });
      const assignmentId = newId();
      await db
        .insert(schema.roleAssignment)
        .values({ id: assignmentId, ...insertAssignmentValues(org.id, id, target, actor.userId) });
      const after = await loadAssignments([id]);
      const added = after.filter((a) => a.assignment.id === assignmentId);
      const updated = await bumpMember(member, context);
      await announceRoleChange(
        deps,
        context,
        updated,
        user,
        org,
        { added, removed: [] },
        'manual',
        {
          notify: true,
        },
      );
      await writeAudit(deps, context, {
        operation: 'member.add_assignment',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'organization_member', id, display: user.email },
        before: { assignments: [] },
        after: { assignments: added.map((a) => labelOf(presentFlat(a))) },
      });
      return presentAssignment(added[0] as LoadedAssignment);
    },

    removeAssignment: async (input, context) => {
      const org = await orgOf(context);
      assertOrganizationWritable(org.status, { allowReadOnly: true });
      const assignmentId = decodePublicId('ras', input.assignment_id);
      if (assignmentId === undefined) throw new ApiError({ code: 'NOT_FOUND' });
      const rows = await db
        .select()
        .from(schema.roleAssignment)
        .where(eq(schema.roleAssignment.id, assignmentId))
        .limit(1);
      const row = rows[0];
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      const { member, user } = await loadMember(row.member_id);
      const userId = actingUserId(context);
      const isSelf = member.user_account_id === userId;
      const loaded = (await loadAssignments([member.id])).find(
        (a) => a.assignment.id === assignmentId,
      );
      if (!loaded) throw new ApiError({ code: 'NOT_FOUND' });
      if (!isSelf) requireCode(context, 'org.members:write');
      if (loaded.role.level === 'org') {
        throw new ApiError({
          code: 'INVALID',
          field: 'assignment_id',
          details: { reason: 'org_role' },
        });
      }
      if (['scim', 'jit'].includes(row.source)) {
        throw new ApiError({
          code: 'INVALID',
          field: 'assignment_id',
          details: { reason: 'managed_by_identity_provider' },
        });
      }
      if (!isSelf && isSensitiveRole({ key: loaded.role.key, codes: loaded.codes })) {
        await deps.stepUp.require(context);
      }
      await db.delete(schema.roleAssignment).where(eq(schema.roleAssignment.id, assignmentId));
      const updated = await bumpMember(member, context);
      await announceRoleChange(
        deps,
        context,
        updated,
        user,
        org,
        { added: [], removed: [loaded] },
        'manual',
        {
          notify: !isSelf,
        },
      );
      await writeAudit(deps, context, {
        operation: 'member.remove_assignment',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'organization_member', id: member.id, display: user.email },
        before: { assignments: [labelOf(presentFlat(loaded))] },
        after: { assignments: [] },
      });
      return { ok: true as const };
    },

    suspend: async (input, context) => {
      const org = await orgOf(context);
      assertOrganizationWritable(org.status, { allowReadOnly: true });
      const id = memberId(input.id);
      const { member, user } = await loadMember(id);
      const actor = await actorAccess(context);
      if (actor.memberId === id) throw organizationError('SELF_DEMOTION');
      if (member.status === 'suspended') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: member.status } });
      }
      await assertNotLastOwner(id);
      const target = await loadAssignments([id]);
      if (target.some((a) => a.role.key === 'owner') && !isOwner(actor.assignments)) {
        throw escalationError({
          reason: 'codes',
          missing_codes: ['owner'],
          context: { organization: true },
        });
      }
      const updated = await bumpMember(member, context, {
        status: 'suspended',
        suspended_at: now(),
        suspended_by_type: context.principal.actor.type,
        suspended_by_id: context.principal.actor.id,
        suspended_reason: input.reason ?? null,
      });
      await emit(
        context,
        'member.suspended',
        { id },
        {
          member_id: encodePublicId('mem', id),
          user_id: encodePublicId('usr', member.user_account_id),
          reason: input.reason ?? null,
        },
      );
      deps.access.invalidate(org.id);
      await writeAudit(deps, context, {
        operation: 'member.suspend',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'organization_member', id, display: user.email },
        before: { status: member.status },
        after: { status: 'suspended', suspended_reason: input.reason ?? null },
      });
      return presentMember(updated, user, target, org.allowed_email_domains, { showNote: true });
    },

    reactivate: async (input, context) => {
      const org = await orgOf(context);
      assertOrganizationWritable(org.status);
      const id = memberId(input.id);
      const { member, user } = await loadMember(id);
      if (member.status !== 'suspended') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { status: member.status } });
      }
      await checkSeats(deps, org.id, 1);
      const updated = await bumpMember(member, context, {
        status: 'active',
        suspended_at: null,
        suspended_by_type: null,
        suspended_by_id: null,
        suspended_reason: null,
      });
      await emit(
        context,
        'member.reactivated',
        { id },
        {
          member_id: encodePublicId('mem', id),
          user_id: encodePublicId('usr', member.user_account_id),
          reason: null,
        },
      );
      deps.access.invalidate(org.id);
      await writeAudit(deps, context, {
        operation: 'member.reactivate',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'organization_member', id, display: user.email },
        before: { status: 'suspended' },
        after: { status: 'active' },
      });
      return presentMember(updated, user, await loadAssignments([id]), org.allowed_email_domains, {
        showNote: true,
      });
    },

    remove: async (input, context) => {
      const org = await orgOf(context);
      assertOrganizationWritable(org.status, { allowReadOnly: true });
      const id = memberId(input.id);
      const { member, user } = await loadMember(id);
      const actor = await actorAccess(context);
      if (actor.memberId === id) throw organizationError('SELF_DEMOTION');
      const target = await loadAssignments([id]);
      const targetOwner = target.some((a) => a.role.key === 'owner');
      if (targetOwner && !isOwner(actor.assignments)) {
        throw escalationError({
          reason: 'codes',
          missing_codes: ['owner'],
          context: { organization: true },
        });
      }
      if (targetOwner || target.some((a) => a.role.key === 'admin' || a.role.has_super_access)) {
        await deps.stepUp.require(context);
      }
      await assertNotLastOwner(id);
      await removeMember(deps, context, org, member, user, 'removed', target);
      return { ok: true as const };
    },

    leave: async (input, context) => {
      const org = await orgOf(context);
      const ref = decodePublicId('org', input.organization_id);
      if (ref !== undefined && ref !== org.id) throw new ApiError({ code: 'NOT_FOUND' });
      const userId = actingUserId(context);
      const member = await memberOfUser(userId);
      if (!member) throw new ApiError({ code: 'NOT_FOUND' });
      await assertNotLastOwner(member.id);
      const { user } = await loadMember(member.id);
      await removeMember(
        deps,
        context,
        org,
        member,
        user,
        'left',
        await loadAssignments([member.id]),
      );
      return { ok: true as const };
    },

    updateProfile: async (input, context) => {
      const org = await orgOf(context);
      assertOrganizationWritable(org.status);
      const id = memberId(input.id);
      const { member, user } = await loadMember(id);
      assertExpectedVersion(member.version, input.expected_version);
      const userId = actingUserId(context);
      const isSelf = member.user_account_id === userId;
      const canWrite = holds(context, 'org.members:write');
      if (input.note !== undefined && !canWrite) requireCode(context, 'org.members:write');
      if (input.title !== undefined && !isSelf && !canWrite)
        requireCode(context, 'org.members:write');
      const set: Partial<MemberRow> = {};
      if (input.title !== undefined) set.title = input.title;
      if (input.note !== undefined) set.note = input.note;
      const updated = await bumpMember(member, context, set);
      await writeAudit(deps, context, {
        operation: 'member.update_profile',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'organization_member', id, display: user.email },
        before: { title: member.title, note: member.note },
        after: { title: updated.title, note: updated.note },
      });
      return presentMember(updated, user, await loadAssignments([id]), org.allowed_email_domains, {
        showNote: canWrite,
      });
    },
  } satisfies {
    list: OperationHandler<typeof memberList>;
    get: OperationHandler<typeof memberGet>;
    updateRoles: OperationHandler<typeof memberUpdateRoles>;
    addAssignment: OperationHandler<typeof memberAddAssignment>;
    removeAssignment: OperationHandler<typeof memberRemoveAssignment>;
    suspend: OperationHandler<typeof memberSuspend>;
    reactivate: OperationHandler<typeof memberReactivate>;
    remove: OperationHandler<typeof memberRemove>;
    leave: OperationHandler<typeof memberLeave>;
    updateProfile: OperationHandler<typeof memberUpdateProfile>;
  };
  return handlers;
}

function presentFlat(loaded: LoadedAssignment) {
  return {
    role: { name: loaded.role.name },
    scope_type: loaded.assignment.scope_type,
    store_id: loaded.assignment.store_id,
    environment_id: loaded.assignment.environment_id,
  };
}

function sameShape(want: NormalizedAssignment, have: LoadedAssignment): boolean {
  const a = have.assignment;
  const types = (v: readonly string[] | null) => (v === null ? '' : [...v].sort().join(','));
  return (
    types(want.environment_types) === types(a.environment_types) &&
    types(want.channel_ids) === types(a.channel_ids) &&
    (want.expires_at?.getTime() ?? null) === (a.expires_at?.getTime() ?? null)
  );
}

/** The shared tail of `member.remove` and `member.leave`: events, audit, then the row (BR-F02-26, 13). */
export async function removeMember(
  deps: MemberDeps,
  context: OperationContext,
  org: { id: string; name: string },
  member: MemberRow,
  user: { id: string; email: string },
  reason: 'removed' | 'left' | 'account_deleted' | 'scim',
  assignments: readonly LoadedAssignment[],
): Promise<void> {
  await emit(
    context,
    'member.removed',
    { id: member.id },
    {
      member_id: encodePublicId('mem', member.id),
      user_id: encodePublicId('usr', member.user_account_id),
      reason,
    },
  );
  await writeAudit(deps, context, {
    operation: reason === 'left' ? 'member.leave' : 'member.remove',
    action: 'delete',
    organizationId: org.id,
    resource: { type: 'organization_member', id: member.id, display: user.email },
    before: {
      status: member.status,
      assignments: assignments.map((e) => labelOf(presentFlat(e))),
    },
    after: null,
  });
  await db.delete(schema.organizationMember).where(eq(schema.organizationMember.id, member.id));
  // BR-F04-12: the member's personal access tokens for this organization end with the membership.
  await revokePersonalTokensForMember(user.id, org.id, deps.now());
  deps.access.invalidate(org.id);
}
