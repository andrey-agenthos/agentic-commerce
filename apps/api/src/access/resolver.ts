import { PERMISSION_CATALOG } from '@commerce/contracts';
import { currentScope, db, eq, runInScope, schema, sql, type Scope } from '@commerce/db';
import type { Entitlements } from '../entitlements/ports.js';
import {
  EMPTY_GRANT,
  computeGrant,
  type AssignmentRow,
  type Grant,
  type GrantContext,
} from './grant.js';

const CACHE_TTL_MS = 60_000;

export type MemberAccess = {
  memberId: string;
  assignments: readonly AssignmentRow[];
};

/**
 * Loads what §8.1 needs and caches the result for 60 s per (user, organization, context).
 * `invalidate(organizationId)` is the authz_version bump: member, role and assignment changes
 * call it (this process only; other instances see the change when their entries expire).
 */
export class AccessResolver {
  private readonly cache = new Map<string, { grant: Grant; expiresAt: number }>();
  private readonly versions = new Map<string, number>();

  constructor(
    private readonly entitlements: Entitlements,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Runs `fn` in the scope already open (a handler's), or opens `scope` (the authenticator's
   * case, before the request has one). Callers inside a platform scope must `narrowToOrganization`
   * first: organization tables answer nothing there.
   */
  private run<T>(scope: Scope, fn: () => Promise<T>): Promise<T> {
    return currentScope() === undefined ? runInScope(scope, fn) : fn();
  }

  private readonly listeners: Array<(organizationId: string) => void> = [];

  /** Other caches that depend on the same changes (F01's organization access check) bust with this one. */
  onInvalidate(listener: (organizationId: string) => void): void {
    this.listeners.push(listener);
  }

  invalidate(organizationId: string): void {
    this.versions.set(organizationId, (this.versions.get(organizationId) ?? 0) + 1);
    for (const listener of this.listeners) listener(organizationId);
  }

  /** The member row of a user in an organization, whatever its status; undefined for a stranger. */
  async membership(
    userId: string,
    organizationId: string,
  ): Promise<{ memberId: string; status: string } | undefined> {
    const found = await this.run({ kind: 'platform' }, () =>
      db.execute<{ member_id: string; status: string }>(
        sql`select * from scope_resolution.membership_of_user(${userId}::uuid, ${organizationId}::uuid)`,
      ),
    );
    const row = found.rows[0];
    return row ? { memberId: row.member_id, status: row.status } : undefined;
  }

  /** Assignments of one member, with their roles and role codes. Runs in the organization scope. */
  async loadAssignments(organizationId: string, memberId: string): Promise<AssignmentRow[]> {
    return this.run({ kind: 'organization', organizationId }, async () => {
      const rows = await db
        .select({ assignment: schema.roleAssignment, role: schema.role })
        .from(schema.roleAssignment)
        .innerJoin(schema.role, eq(schema.role.id, schema.roleAssignment.role_id))
        .where(eq(schema.roleAssignment.member_id, memberId));
      if (rows.length === 0) return [];
      const codes = await db
        .select({
          role_id: schema.rolePermission.role_id,
          code: schema.rolePermission.permission_code,
        })
        .from(schema.rolePermission);
      const byRole = new Map<string, string[]>();
      for (const { role_id, code } of codes)
        byRole.set(role_id, [...(byRole.get(role_id) ?? []), code]);
      return rows.map(({ assignment, role }) => ({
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
          codes: byRole.get(role.id) ?? [],
        },
      }));
    });
  }

  /** Members holding the Owner role (an organization keeps at least one, BR-F02-33). */
  async ownerCount(organizationId: string): Promise<number> {
    return this.run({ kind: 'organization', organizationId }, async () => {
      const result = await db.execute<{ count: number }>(sql`
        select count(distinct a.member_id)::int as count
          from role_assignment a join role r on r.id = a.role_id
         where r.key = 'owner'`);
      return result.rows[0]?.count ?? 0;
    });
  }

  async environment(organizationId: string, environmentId: string) {
    return this.run({ kind: 'organization', organizationId }, async () => {
      const rows = await db
        .select({
          id: schema.environment.id,
          store_id: schema.environment.store_id,
          type: schema.environment.type,
        })
        .from(schema.environment)
        .where(eq(schema.environment.id, environmentId))
        .limit(1);
      return rows[0];
    });
  }

  private async missingEntitlements(organizationId: string): Promise<Set<string>> {
    const keys = new Set(
      PERMISSION_CATALOG.flatMap((p) => (p.requires_entitlement ? [p.requires_entitlement] : [])),
    );
    const missing = new Set<string>();
    for (const key of keys) {
      if (!(await this.entitlements.has(organizationId, key))) missing.add(key);
    }
    return missing;
  }

  /** §8.1 `effective_permissions`. An unknown or suspended member holds nothing. */
  async effectivePermissions(
    userId: string,
    organizationId: string,
    context: GrantContext = {},
  ): Promise<Grant> {
    const target = context.environment?.id ?? context.storeId ?? 'org';
    const key = `${userId}|${organizationId}|${target}|${String(this.versions.get(organizationId) ?? 0)}`;
    const hit = this.cache.get(key);
    const now = this.now();
    if (hit && hit.expiresAt > now.getTime()) return hit.grant;

    const member = await this.membership(userId, organizationId);
    if (member?.status !== 'active') return EMPTY_GRANT;
    const assignments = await this.loadAssignments(organizationId, member.memberId);
    const grant = computeGrant({
      assignments,
      context,
      now,
      missingEntitlements: await this.missingEntitlements(organizationId),
    });
    this.cache.set(key, { grant, expiresAt: now.getTime() + CACHE_TTL_MS });
    return grant;
  }
}
