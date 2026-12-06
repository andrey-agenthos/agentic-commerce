import { randomUUID } from 'node:crypto';
import { ApiError, decodePublicId, encodePublicId, type memberResetMfa } from '@commerce/contracts';
import { and, currentScope, db, eq, inArray, newId, runInScope, schema, sql } from '@commerce/db';
import { emitOrganizationEvent } from '@commerce/events';
import type { OperationHandler } from '../gateway/handlers.js';
import { organizationError } from '../organizations/errors.js';
import {
  activeOwnerIds,
  loadAssignments,
  loadMember,
  lockOrganization,
  snapshotAssignment,
} from './queries.js';
import { actorAccess } from './members.handlers.js';
import { dateLabel, emit, mailUser, writeAudit, type MemberDeps } from './support.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** BR-F02-28: an Owner removes the MFA factors of a member. */
export function resetMfaHandler(deps: MemberDeps) {
  return (async (input, context) => {
    const org = await lockOrganization(context.principal.organizationId);
    const id = decodePublicId('mem', input.id);
    if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
    await deps.stepUp.require(context);
    const actor = await actorAccess(context);
    const owners = await activeOwnerIds();
    if (actor.memberId === null || !owners.includes(actor.memberId)) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'owner_required' } });
    }
    const { member, user } = await loadMember(id);
    if (member.id === actor.memberId) throw organizationError('SELF_DEMOTION');
    const elsewhere = await deps.mfa.isRequiredElsewhere({
      userId: user.id,
      exceptOrganizationId: org.id,
      actorUserId: actor.userId,
    });
    if (elsewhere)
      throw new ApiError({ code: 'CONFLICT', details: { reason: 'mfa_required_elsewhere' } });
    await deps.mfa.resetFactors(user.id);
    await emit(
      context,
      'member.mfa_reset',
      { id: member.id },
      {
        member_id: encodePublicId('mem', member.id),
        user_id: encodePublicId('usr', user.id),
        by: encodePublicId('usr', actor.userId),
      },
    );
    await mailUser(deps, 'member_mfa_reset', user, { organization_name: org.name });
    await writeAudit(deps, context, {
      operation: 'member.reset_mfa',
      action: 'execute',
      category: 'support',
      organizationId: org.id,
      resource: { type: 'organization_member', id: member.id, display: user.email },
      before: { mfa_enabled: user.mfa_enabled },
      after: { mfa_enabled: false },
    });
    return { ok: true as const };
  }) satisfies OperationHandler<typeof memberResetMfa>;
}

async function inOrganization<T>(organizationId: string, work: () => Promise<T>): Promise<T> {
  const active = currentScope();
  if (active) return work();
  return runInScope({ kind: 'organization', organizationId }, work);
}

type Actor = { type: 'system'; id: null };
const SYSTEM: Actor = { type: 'system', id: null };

/**
 * F02 §9.9 internal operations for F01 (JIT, SCIM) and the support console. They are TypeScript
 * services, not registry operations: no escalation check, never Owner, no step-up.
 */
export function memberProvisioning(deps: MemberDeps) {
  async function audit(
    organizationId: string,
    operation: string,
    memberId: string,
    email: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    await deps.audit.write({
      operation,
      action: before === null ? 'create' : 'update',
      organizationId,
      resource: { type: 'organization_member', id: memberId, display: email },
      actor: SYSTEM,
      before,
      after,
      requestId: randomUUID(),
    });
  }

  async function memberRole(organizationId: string) {
    const rows = await db
      .select()
      .from(schema.role)
      .where(and(eq(schema.role.key, 'member'), eq(schema.role.is_system, true)))
      .limit(1);
    const role = rows[0];
    if (!role) throw new ApiError({ code: 'INTERNAL', details: { organization: organizationId } });
    return role;
  }

  return {
    /**
     * Creates or returns the member of a user (JIT sign-in, SCIM create). Without `roleId` the
     * system Member role is assigned. `owner` is refused.
     */
    provision(input: {
      organizationId: string;
      userId: string;
      source: 'jit' | 'scim' | 'platform';
      roleId?: string;
    }): Promise<{ memberId: string; created: boolean }> {
      return inOrganization(input.organizationId, async () => {
        const org = await lockOrganization(input.organizationId);
        const existing = await db
          .select()
          .from(schema.organizationMember)
          .where(eq(schema.organizationMember.user_account_id, input.userId))
          .limit(1);
        if (existing[0]) return { memberId: existing[0].id, created: false };
        const role = input.roleId
          ? (
              await db.select().from(schema.role).where(eq(schema.role.id, input.roleId)).limit(1)
            )[0]
          : await memberRole(org.id);
        if (!role) throw new ApiError({ code: 'NOT_FOUND' });
        if (role.key === 'owner' || role.level !== 'org') {
          throw new ApiError({
            code: 'INVALID',
            field: 'role_id',
            details: { reason: 'not_assignable' },
          });
        }
        const user = (
          await db
            .select()
            .from(schema.userAccount)
            .where(eq(schema.userAccount.id, input.userId))
            .limit(1)
        )[0];
        if (!user) throw new ApiError({ code: 'NOT_FOUND' });
        const memberId = newId();
        await db.insert(schema.organizationMember).values({
          id: memberId,
          organization_id: org.id,
          user_account_id: user.id,
          source: input.source === 'jit' ? 'jit' : input.source === 'scim' ? 'scim' : 'platform',
          created_by_type: 'system',
          created_by_id: null,
        });
        await db.insert(schema.roleAssignment).values({
          organization_id: org.id,
          member_id: memberId,
          role_id: role.id,
          scope_type: 'organization',
          source: input.source === 'platform' ? 'system' : input.source,
          created_by_type: 'system',
          created_by_id: null,
        });
        await emitOrganizationEvent({
          type: 'member.joined',
          subject: { id: memberId },
          data: {
            member_id: encodePublicId('mem', memberId),
            user_id: encodePublicId('usr', user.id),
            source: input.source,
            org_role: { id: encodePublicId('rol', role.id), key: role.key, name: role.name },
          },
          actor: SYSTEM,
          correlationId: randomUUID(),
        });
        await audit(org.id, 'member.provision', memberId, user.email, null, {
          source: input.source,
          role: role.name,
        });
        deps.access.invalidate(org.id);
        return { memberId, created: true };
      });
    },

    /** Replaces the assignments of one `source` (SCIM group sync, JIT role mapping). Never grants Owner. */
    syncAssignments(input: {
      organizationId: string;
      memberId: string;
      source: 'scim' | 'jit';
      roleIds: readonly string[];
    }): Promise<void> {
      return inOrganization(input.organizationId, async () => {
        const org = await lockOrganization(input.organizationId);
        const { member, user } = await loadMember(input.memberId);
        const roles = input.roleIds.length
          ? await db
              .select()
              .from(schema.role)
              .where(inArray(schema.role.id, [...input.roleIds]))
          : [];
        if (roles.some((r) => r.key === 'owner')) {
          throw new ApiError({ code: 'INVALID', field: 'role_ids', details: { reason: 'owner' } });
        }
        const before = await loadAssignments([member.id]);
        const mine = before.filter((l) => l.assignment.source === input.source);
        const wanted = new Set(roles.map((r) => r.id));
        const removed = mine.filter((l) => !wanted.has(l.role.id));
        const have = new Set(mine.map((l) => l.role.id));
        const added = roles.filter((r) => !have.has(r.id));
        for (const l of removed) {
          await db
            .delete(schema.roleAssignment)
            .where(eq(schema.roleAssignment.id, l.assignment.id));
        }
        for (const role of added) {
          await db.insert(schema.roleAssignment).values({
            organization_id: org.id,
            member_id: member.id,
            role_id: role.id,
            scope_type: role.level === 'org' ? 'organization' : 'store',
            source: input.source,
            created_by_type: 'system',
            created_by_id: null,
          });
        }
        if (added.length === 0 && removed.length === 0) return;
        await emitOrganizationEvent({
          type: 'member.role_changed',
          subject: { id: member.id },
          data: {
            member_id: encodePublicId('mem', member.id),
            user_id: encodePublicId('usr', user.id),
            added: [],
            removed: removed.map(snapshotAssignment),
            reason: input.source,
          },
          actor: SYSTEM,
          correlationId: randomUUID(),
        });
        await audit(
          org.id,
          'role_assignment.sync',
          member.id,
          user.email,
          { roles: removed.map((l) => l.role.name) },
          { roles: added.map((r) => r.name) },
        );
        deps.access.invalidate(org.id);
      });
    },

    /** `organization.owner_count` for F01 (SOLE_OWNER, BR-F01-24). */
    ownerCount(organizationId: string): Promise<number> {
      return inOrganization(organizationId, async () => (await activeOwnerIds()).length);
    },
  };
}

/**
 * The sweeper of F02 §7.3 and BR-F02-37: expired role assignments and invitations. The worker
 * calls `tick()` every hour.
 */
export function memberSweeper(deps: MemberDeps) {
  const system = { type: 'system' as const, id: null };

  async function sweepOrganization(organizationId: string): Promise<number> {
    return runInScope({ kind: 'organization', organizationId }, async () => {
      const at = deps.now();
      const org = await lockOrganization(organizationId);
      let changed = 0;

      // Assignments that are about to end.
      const soon = await db.execute<{ id: string }>(sql`
        select id from role_assignment
         where expires_at > ${at} and expires_at <= ${new Date(at.getTime() + 3 * DAY_MS)}
           and expires_at > ${new Date(at.getTime() + 3 * DAY_MS - 60 * 60 * 1000)}`);
      if (soon.rows.length > 0) {
        const loaded = await db
          .select({ assignment: schema.roleAssignment, role: schema.role })
          .from(schema.roleAssignment)
          .innerJoin(schema.role, eq(schema.role.id, schema.roleAssignment.role_id))
          .where(
            inArray(
              schema.roleAssignment.id,
              soon.rows.map((r) => r.id),
            ),
          );
        for (const { assignment, role } of loaded) {
          const { user } = await loadMember(assignment.member_id);
          await mailUser(deps, 'member_access_expiring', user, {
            role_name: role.name,
            organization_name: org.name,
            expires_on: dateLabel(assignment.expires_at as Date),
          });
        }
      }

      // Assignments that ended.
      const due = await db
        .select({ assignment: schema.roleAssignment, role: schema.role })
        .from(schema.roleAssignment)
        .innerJoin(schema.role, eq(schema.role.id, schema.roleAssignment.role_id))
        .where(sql`${schema.roleAssignment.expires_at} <= ${at}`);
      const byMember = new Map<string, typeof due>();
      for (const row of due) {
        byMember.set(row.assignment.member_id, [
          ...(byMember.get(row.assignment.member_id) ?? []),
          row,
        ]);
      }
      for (const [memberId, rows] of byMember) {
        const { member, user } = await loadMember(memberId);
        await db.delete(schema.roleAssignment).where(
          inArray(
            schema.roleAssignment.id,
            rows.map((r) => r.assignment.id),
          ),
        );
        const left = await loadAssignments([memberId]);
        if (!left.some((l) => l.role.level === 'org')) {
          const fallback = (
            await db
              .select()
              .from(schema.role)
              .where(and(eq(schema.role.key, 'member'), eq(schema.role.is_system, true)))
              .limit(1)
          )[0];
          if (fallback) {
            await db.insert(schema.roleAssignment).values({
              organization_id: organizationId,
              member_id: memberId,
              role_id: fallback.id,
              scope_type: 'organization',
              source: 'system',
              created_by_type: 'system',
              created_by_id: null,
            });
          }
        }
        await emitOrganizationEvent({
          type: 'member.role_changed',
          subject: { id: memberId },
          data: {
            member_id: encodePublicId('mem', memberId),
            user_id: encodePublicId('usr', member.user_account_id),
            added: [],
            removed: rows.map((r) =>
              snapshotAssignment({ assignment: r.assignment, role: r.role, codes: [] }),
            ),
            reason: 'expired',
          },
          actor: system,
          correlationId: randomUUID(),
        });
        await deps.audit.write({
          operation: 'member.assignment_expired',
          action: 'update',
          organizationId,
          resource: { type: 'organization_member', id: memberId, display: user.email },
          actor: system,
          before: { roles: rows.map((r) => r.role.name) },
          after: null,
          requestId: randomUUID(),
        });
        for (const { role } of rows) {
          await mailUser(deps, 'member_access_expired', user, {
            role_name: role.name,
            organization_name: org.name,
          });
        }
        changed += rows.length;
      }

      // Invitations that were not accepted in time.
      const stale = await db
        .update(schema.invitation)
        .set({ status: 'expired', updated_at: at })
        .where(
          and(
            eq(schema.invitation.status, 'pending'),
            sql`${schema.invitation.expires_at} <= ${at}`,
          ),
        )
        .returning();
      for (const row of stale) {
        await emitOrganizationEvent({
          type: 'invitation.expired',
          subject: { id: row.id },
          data: {
            invitation_id: encodePublicId('inv', row.id),
            email: row.email,
            assignments: row.assignments,
            invited_by: encodePublicId('usr', row.invited_by_user_id),
          },
          actor: system,
          correlationId: randomUUID(),
        });
        changed += 1;
      }
      if (changed > 0) deps.access.invalidate(organizationId);
      return changed;
    });
  }

  return {
    async tick(limit = 200): Promise<number> {
      const found = await runInScope({ kind: 'platform' }, async () => {
        const result = await db.execute<{ organization_id: string }>(sql`
          select organization_id from scope_resolution.organizations_with_expired_assignments(${limit})
          union
          select organization_id from scope_resolution.organizations_with_expired_invitations(${limit})`);
        return result.rows.map((r) => r.organization_id);
      });
      let total = 0;
      for (const organizationId of found) total += await sweepOrganization(organizationId);
      return total;
    },
    sweepOrganization,
  };
}
