import {
  ApiError,
  encodePublicId,
  type Member,
  type MemberDetail,
  type RoleAssignment,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { AssignmentRow } from '../access/grant.js';
import type { EnvironmentRow } from './escalation.js';

/** Loading and presenting members, assignments and the counts the rules need (organization scope). */

export type MemberRow = typeof schema.organizationMember.$inferSelect;
export type UserRow = typeof schema.userAccount.$inferSelect;
export type AssignmentDbRow = typeof schema.roleAssignment.$inferSelect;
export type RoleRow = typeof schema.role.$inferSelect;

export function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export async function lockOrganization(organizationId: string) {
  const rows = await db
    .select()
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .for('update')
    .limit(1);
  const row = rows[0];
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return row;
}

export async function loadMember(id: string): Promise<{ member: MemberRow; user: UserRow }> {
  const rows = await db
    .select({ member: schema.organizationMember, user: schema.userAccount })
    .from(schema.organizationMember)
    .innerJoin(
      schema.userAccount,
      eq(schema.userAccount.id, schema.organizationMember.user_account_id),
    )
    .where(eq(schema.organizationMember.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return row;
}

export async function memberOfUser(userId: string): Promise<MemberRow | undefined> {
  const rows = await db
    .select()
    .from(schema.organizationMember)
    .where(eq(schema.organizationMember.user_account_id, userId))
    .limit(1);
  return rows[0];
}

export type LoadedAssignment = { assignment: AssignmentDbRow; role: RoleRow; codes: string[] };

export async function loadAssignments(memberIds: readonly string[]): Promise<LoadedAssignment[]> {
  if (memberIds.length === 0) return [];
  const rows = await db
    .select({ assignment: schema.roleAssignment, role: schema.role })
    .from(schema.roleAssignment)
    .innerJoin(schema.role, eq(schema.role.id, schema.roleAssignment.role_id))
    .where(inArray(schema.roleAssignment.member_id, [...memberIds]));
  const roleIds = [...new Set(rows.map((r) => r.role.id))];
  const codes =
    roleIds.length === 0
      ? []
      : await db
          .select({
            role_id: schema.rolePermission.role_id,
            code: schema.rolePermission.permission_code,
          })
          .from(schema.rolePermission)
          .where(inArray(schema.rolePermission.role_id, roleIds));
  const byRole = new Map<string, string[]>();
  for (const { role_id, code } of codes)
    byRole.set(role_id, [...(byRole.get(role_id) ?? []), code]);
  return rows.map((r) => ({ ...r, codes: byRole.get(r.role.id) ?? [] }));
}

export function toAssignmentRow(loaded: LoadedAssignment): AssignmentRow {
  const { assignment, role, codes } = loaded;
  return {
    id: assignment.id,
    scope_type: assignment.scope_type,
    store_id: assignment.store_id,
    environment_id: assignment.environment_id,
    environment_types: assignment.environment_types,
    channel_ids: assignment.channel_ids,
    expires_at: assignment.expires_at,
    role: {
      id: role.id,
      key: role.key,
      name: role.name,
      level: role.level,
      has_super_access: role.has_super_access,
      codes,
    },
  };
}

export async function loadEnvironments(): Promise<EnvironmentRow[]> {
  const rows = await db
    .select({
      id: schema.environment.id,
      store_id: schema.environment.store_id,
      type: schema.environment.type,
      status: schema.environment.status,
    })
    .from(schema.environment);
  return rows
    .filter((r) => r.status !== 'deleted')
    .map(({ id, store_id, type }) => ({ id, store_id, type }));
}

export function presentAssignment(loaded: LoadedAssignment): RoleAssignment {
  const { assignment: a, role } = loaded;
  return {
    id: encodePublicId('ras', a.id),
    role: {
      id: encodePublicId('rol', role.id),
      key: role.key,
      name: role.name,
      level: role.level,
    },
    scope_type: a.scope_type,
    store_id: a.store_id ? encodePublicId('str', a.store_id) : null,
    environment_id: a.environment_id ? encodePublicId('env', a.environment_id) : null,
    environment_types: a.environment_types,
    channel_ids: a.channel_ids?.map((id) => encodePublicId('chn', id)) ?? null,
    expires_at: iso(a.expires_at),
    source: a.source,
    source_ref: a.source_ref,
    granted_by_user_id: a.granted_by_user_id ? encodePublicId('usr', a.granted_by_user_id) : null,
  };
}

/** Event/audit snapshot of an assignment (F02 §10 `member.role_changed`). */
export function snapshotAssignment(loaded: LoadedAssignment) {
  const a = presentAssignment(loaded);
  return {
    id: a.id,
    role: { id: a.role.id, key: a.role.key, name: a.role.name },
    scope_type: a.scope_type,
    store_id: a.store_id,
    environment_id: a.environment_id,
    environment_types: a.environment_types,
    channel_ids: a.channel_ids,
    expires_at: a.expires_at,
  };
}

export function outsideAllowedDomains(email: string, domains: readonly string[]): boolean {
  if (domains.length === 0) return false;
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  return !domains.includes(domain);
}

export function presentMember(
  member: MemberRow,
  user: UserRow,
  assignments: readonly LoadedAssignment[],
  allowedDomains: readonly string[],
  options: { showNote: boolean },
): Member {
  const mine = assignments.filter((a) => a.assignment.member_id === member.id);
  const orgRole = mine.find((a) => a.role.level === 'org');
  return {
    id: encodePublicId('mem', member.id),
    user: {
      id: encodePublicId('usr', user.id),
      email: user.email,
      full_name: user.full_name,
      avatar_url: user.avatar_url,
      has_mfa: user.mfa_enabled,
      sso_linked: false,
    },
    status: member.status,
    source: member.source,
    org_role: orgRole
      ? {
          id: encodePublicId('rol', orgRole.role.id),
          key: orgRole.role.key,
          name: orgRole.role.name,
        }
      : null,
    store_access: mine
      .filter((a) => a.role.level === 'store' || a.assignment.scope_type !== 'organization')
      .map((a) => ({
        assignment_id: encodePublicId('ras', a.assignment.id),
        store_id: a.assignment.store_id ? encodePublicId('str', a.assignment.store_id) : null,
        environment_id: a.assignment.environment_id
          ? encodePublicId('env', a.assignment.environment_id)
          : null,
        role_name: a.role.name,
      })),
    title: member.title,
    note: options.showNote ? member.note : null,
    outside_allowed_domains: outsideAllowedDomains(user.email, allowedDomains),
    suspended_at: iso(member.suspended_at),
    suspended_reason: member.suspended_reason,
    last_active_at: iso(member.last_active_at),
    joined_at: iso(member.joined_at) as string,
    version: member.version,
  };
}

export function presentMemberDetail(
  member: MemberRow,
  user: UserRow,
  assignments: readonly LoadedAssignment[],
  allowedDomains: readonly string[],
  options: { showNote: boolean },
): MemberDetail {
  const mine = assignments.filter((a) => a.assignment.member_id === member.id);
  const orgCodes = new Set<string>();
  for (const a of mine) {
    if (a.assignment.scope_type === 'organization') {
      for (const code of a.codes) if (code.startsWith('org.')) orgCodes.add(code);
    }
  }
  return {
    ...presentMember(member, user, assignments, allowedDomains, options),
    assignments: mine.map(presentAssignment),
    effective_summary: {
      is_owner: mine.some((a) => a.role.key === 'owner'),
      super_access: mine.some((a) => a.role.has_super_access),
      org_codes: [...orgCodes].sort(),
    },
  };
}

/** Seats in use: active members plus pending unexpired invitations (BR-F02-24). */
export async function seatCount(now: Date): Promise<{ members: number; invitations: number }> {
  const members = await db.execute<{ count: number }>(
    sql`select count(*)::int as count from organization_member where status = 'active'`,
  );
  const invitations = await db.execute<{ count: number }>(
    sql`select count(*)::int as count from invitation where status = 'pending' and expires_at > ${now}`,
  );
  return { members: members.rows[0]?.count ?? 0, invitations: invitations.rows[0]?.count ?? 0 };
}

/** Active members holding the Owner role. Call under the organization row lock (E1). */
export async function activeOwnerIds(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ member_id: schema.roleAssignment.member_id })
    .from(schema.roleAssignment)
    .innerJoin(schema.role, eq(schema.role.id, schema.roleAssignment.role_id))
    .innerJoin(
      schema.organizationMember,
      eq(schema.organizationMember.id, schema.roleAssignment.member_id),
    )
    .where(and(eq(schema.role.key, 'owner'), eq(schema.organizationMember.status, 'active')));
  return rows.map((r) => r.member_id);
}
