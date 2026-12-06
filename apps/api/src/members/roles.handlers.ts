import {
  ApiError,
  PERMISSION_CATALOG,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  permissionDefinition,
  type Role,
  type roleCreate,
  type roleDelete,
  type roleDuplicate,
  type roleUpdate,
} from '@commerce/contracts';
import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import { computeGrant } from '../access/grant.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { organizationError } from '../organizations/errors.js';
import { presentRole, ROLE_SELECT } from '../roles/roles.handlers.js';
import { checkSaveRole } from './escalation.js';
import { actorAccess, escalationError } from './members.handlers.js';
import { loadAssignments, lockOrganization } from './queries.js';
import { assertOrganizationWritable, emit, writeAudit, type MemberDeps } from './support.js';

type RoleRowFull = Parameters<typeof presentRole>[0];

const planError = (feature: string): ApiError =>
  new ApiError(
    {
      code: 'FEATURE_NOT_IN_PLAN',
      message: 'The plan does not include this feature.',
      details: { feature },
    },
    { status: 402 },
  );

function roleId(value: string): string {
  const id = decodePublicId('rol', value);
  if (id === undefined) throw new ApiError({ code: 'NOT_FOUND' });
  return id;
}

async function loadRole(id: string): Promise<RoleRowFull> {
  const found = await db.execute<RoleRowFull>(sql`${ROLE_SELECT} where r.id = ${id}::uuid`);
  const row = found.rows[0];
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return row;
}

function roleSnapshot(row: RoleRowFull) {
  return {
    id: encodePublicId('rol', row.id),
    name: row.name,
    level: row.level,
    key: row.key,
    permission_codes: [...row.permission_codes].sort(),
  };
}

function roleAudit(row: RoleRowFull) {
  return {
    name: row.name,
    description: row.description,
    color: row.color,
    level: row.level,
    permission_codes: [...row.permission_codes].sort(),
  };
}

const ROLE_AUDIT_SCHEMA = { types: { permission_codes: 'array' as const } };

export function roleMutationHandlers(deps: MemberDeps) {
  const { now } = deps;

  /** BR-F02-32: contents of a custom role. */
  async function validateCodes(
    organizationId: string,
    level: 'org' | 'store',
    codes: readonly string[],
  ): Promise<string[]> {
    const unique = [...new Set(codes)];
    for (const code of unique) {
      const definition = permissionDefinition(code);
      if (!definition || !definition.is_grantable_to_users) {
        throw new ApiError({
          code: 'INVALID',
          field: 'permission_codes',
          details: { reason: 'unknown_or_not_grantable', code },
        });
      }
      if (level === 'store' && definition.scope === 'org') {
        throw new ApiError({
          code: 'INVALID',
          field: 'permission_codes',
          details: { reason: 'org_code_on_store_role', code },
        });
      }
      if (
        definition.requires_entitlement !== null &&
        !(await deps.entitlements.has(organizationId, definition.requires_entitlement))
      ) {
        throw planError(definition.requires_entitlement);
      }
    }
    return unique;
  }

  async function assertCustomRolesAllowed(organizationId: string): Promise<void> {
    if (!(await deps.entitlements.has(organizationId, 'custom_roles.enabled'))) {
      throw planError('custom_roles.enabled');
    }
    const limit = await deps.entitlements.limit(organizationId, 'custom_roles.max');
    if (limit === null) return;
    const count = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from role where not is_system`,
    );
    const current = count.rows[0]?.count ?? 0;
    if (current + 1 > limit) {
      throw new ApiError(
        {
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { entitlement_key: 'custom_roles.max', limit, current },
        },
        { status: 402 },
      );
    }
  }

  async function assertNameFree(name: string, exceptId?: string): Promise<void> {
    const taken = await db
      .select({ id: schema.role.id })
      .from(schema.role)
      .where(sql`lower(${schema.role.name}) = lower(${name})`)
      .limit(2);
    if (taken.some((r) => r.id !== exceptId)) throw new ApiError({ code: 'UNIQUE', field: 'name' });
  }

  async function createRole(
    context: Parameters<OperationHandler<typeof roleCreate>>[1],
    org: { id: string },
    input: {
      level: 'org' | 'store';
      name: string;
      description?: string | null | undefined;
      color?: string | null | undefined;
      codes: readonly string[];
    },
    operation: string,
  ): Promise<Role> {
    const actor = await actorAccess(context);
    const escalation = checkSaveRole({ actor: actor.assignments, codes: input.codes, now: now() });
    if (escalation) throw escalationError(escalation);
    const id = newId();
    await db.insert(schema.role).values({
      id,
      organization_id: org.id,
      level: input.level,
      name: input.name,
      description: input.description ?? null,
      color: input.color ?? null,
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
    });
    await db
      .insert(schema.rolePermission)
      .values(
        input.codes.map((code) => ({
          organization_id: org.id,
          role_id: id,
          permission_code: code,
        })),
      );
    const created = await loadRole(id);
    await emit(context, 'role.created', { id }, roleSnapshot(created));
    await writeAudit(deps, context, {
      operation,
      action: 'create',
      organizationId: org.id,
      resource: { type: 'role', id, display: created.name },
      before: null,
      after: roleAudit(created),
      schema: ROLE_AUDIT_SCHEMA,
    });
    return presentRole(created);
  }

  return {
    create: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertOrganizationWritable(org.status);
      await assertCustomRolesAllowed(org.id);
      await assertNameFree(input.name);
      const codes = await validateCodes(org.id, input.level, input.permission_codes);
      return createRole(context, org, { ...input, codes }, 'role.create');
    },

    duplicate: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertOrganizationWritable(org.status);
      await assertCustomRolesAllowed(org.id);
      const source = await loadRole(roleId(input.id));
      await assertNameFree(input.name);
      let codes = [...source.permission_codes];
      // A super-access system role holds every environment code implicitly; the copy lists them.
      if (source.has_super_access) {
        codes = [
          ...new Set([
            ...codes,
            ...PERMISSION_CATALOG.filter(
              (p) => p.scope === 'environment' && p.is_grantable_to_users,
            ).map((p) => p.code),
          ]),
        ];
      }
      const valid = await validateCodes(org.id, source.level, codes);
      return createRole(
        context,
        org,
        {
          level: source.level,
          name: input.name,
          description: source.description,
          color: source.color,
          codes: valid,
        },
        'role.duplicate',
      );
    },

    update: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertOrganizationWritable(org.status);
      const id = roleId(input.id);
      const before = await loadRole(id);
      if (before.is_system) {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'system_role' } });
      }
      assertExpectedVersion(before.version, input.expected_version);
      if (input.name !== undefined && input.name.toLowerCase() !== before.name.toLowerCase()) {
        await assertNameFree(input.name, id);
      }
      const actor = await actorAccess(context);
      let newCodes: string[] | undefined;
      if (input.permission_codes !== undefined) {
        newCodes = await validateCodes(org.id, before.level, input.permission_codes);
        const escalation = checkSaveRole({ actor: actor.assignments, codes: newCodes, now: now() });
        if (escalation) throw escalationError(escalation);

        // BR-F02-34: cannot take `org.roles:write` or `org.members:write` from yourself.
        const holds = actor.assignments.some((a) => a.role.id === id);
        if (holds) {
          const protectedCodes = ['org.roles:write', 'org.members:write'];
          const after = actor.assignments.map((a) =>
            a.role.id === id ? { ...a, role: { ...a.role, codes: newCodes as string[] } } : a,
          );
          const grantBefore = computeGrant({
            assignments: actor.assignments,
            context: {},
            now: now(),
          });
          const grantAfter = computeGrant({ assignments: after, context: {}, now: now() });
          if (protectedCodes.some((c) => grantBefore.has(c) && !grantAfter.has(c))) {
            throw organizationError('SELF_DEMOTION');
          }
        }
        const addedSensitive = newCodes.some(
          (c) => !before.permission_codes.includes(c) && permissionDefinition(c)?.is_sensitive,
        );
        if (addedSensitive) await deps.stepUp.require(context);
      }
      await db
        .update(schema.role)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.color === undefined ? {} : { color: input.color }),
          version: before.version + 1,
          updated_at: now(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.role.id, id));
      if (newCodes !== undefined) {
        await db.delete(schema.rolePermission).where(eq(schema.rolePermission.role_id, id));
        await db
          .insert(schema.rolePermission)
          .values(
            newCodes.map((code) => ({
              organization_id: org.id,
              role_id: id,
              permission_code: code,
            })),
          );
      }
      const after = await loadRole(id);
      const added = after.permission_codes.filter((c) => !before.permission_codes.includes(c));
      const removed = before.permission_codes.filter((c) => !after.permission_codes.includes(c));
      await emit(context, 'role.updated', { id }, roleSnapshot(after), {
        changes: { permission_codes: { added, removed } },
      });
      deps.access.invalidate(org.id);
      await writeAudit(deps, context, {
        operation: 'role.update',
        action: 'update',
        organizationId: org.id,
        resource: { type: 'role', id, display: after.name },
        before: roleAudit(before),
        after: roleAudit(after),
        schema: ROLE_AUDIT_SCHEMA,
      });
      return { ...presentRole(after), affected_members: after.assignment_count };
    },

    delete: async (input, context) => {
      const org = await lockOrganization(context.principal.organizationId);
      assertOrganizationWritable(org.status);
      const id = roleId(input.id);
      const role = await loadRole(id);
      if (role.is_system) {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'system_role' } });
      }
      const actor = await actorAccess(context);
      if (actor.assignments.some((a) => a.role.id === id)) throw organizationError('SELF_DEMOTION');
      const affected = await loadAssignments(
        (
          await db
            .selectDistinct({ id: schema.roleAssignment.member_id })
            .from(schema.roleAssignment)
            .where(eq(schema.roleAssignment.role_id, id))
        ).map((r) => r.id),
      );
      const mine = affected.filter((a) => a.assignment.role_id === id);
      if (mine.length > 0) {
        if (input.reassign_to_role_id === undefined) {
          throw new ApiError({
            code: 'DEPENDENCY',
            details: { assignment_count: new Set(mine.map((a) => a.assignment.member_id)).size },
          });
        }
        const target = await loadRole(roleId(input.reassign_to_role_id));
        if (target.id === id || target.level !== role.level) {
          throw new ApiError({
            code: 'INVALID',
            field: 'reassign_to_role_id',
            details: { reason: 'level_mismatch' },
          });
        }
        const escalation = checkSaveRole({
          actor: actor.assignments,
          codes: target.permission_codes,
          now: now(),
        });
        if (escalation) throw escalationError(escalation);
        // A member that already holds the target at the same scope keeps that one.
        await db.execute(sql`
          delete from role_assignment d
           where d.role_id = ${id}::uuid
             and exists (select 1 from role_assignment t
                          where t.role_id = ${target.id}::uuid and t.member_id = d.member_id
                            and t.scope_type = d.scope_type and t.source = d.source
                            and t.store_id is not distinct from d.store_id
                            and t.environment_id is not distinct from d.environment_id)`);
        await db
          .update(schema.roleAssignment)
          .set({ role_id: target.id })
          .where(and(eq(schema.roleAssignment.role_id, id)));
        const memberIds = [...new Set(mine.map((a) => a.assignment.member_id))];
        const members = await db
          .select()
          .from(schema.organizationMember)
          .where(inArray(schema.organizationMember.id, memberIds));
        for (const member of members) {
          await emit(
            context,
            'member.role_changed',
            { id: member.id },
            {
              member_id: encodePublicId('mem', member.id),
              user_id: encodePublicId('usr', member.user_account_id),
              added: [],
              removed: [],
              reason: 'role_deleted',
            },
          );
        }
      }
      await db.delete(schema.role).where(eq(schema.role.id, id));
      await emit(context, 'role.deleted', { id }, roleSnapshot(role));
      deps.access.invalidate(org.id);
      await writeAudit(deps, context, {
        operation: 'role.delete',
        action: 'delete',
        organizationId: org.id,
        resource: { type: 'role', id, display: role.name },
        before: roleAudit(role),
        after: null,
        schema: ROLE_AUDIT_SCHEMA,
      });
      return { ok: true as const };
    },
  } satisfies {
    create: OperationHandler<typeof roleCreate>;
    duplicate: OperationHandler<typeof roleDuplicate>;
    update: OperationHandler<typeof roleUpdate>;
    delete: OperationHandler<typeof roleDelete>;
  };
}
