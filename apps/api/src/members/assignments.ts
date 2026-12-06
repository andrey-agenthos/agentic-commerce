import { ApiError, decodePublicId, type AssignmentInput } from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import type { Entitlements } from '../entitlements/ports.js';
import type { RoleInfo, TargetAssignment } from './escalation.js';

/**
 * Validates assignment items (F02 §5.3.1) and resolves them to raw ids, roles and the rows the
 * escalation check needs. Runs inside the organization scope. Throws `INVALID` with the field
 * `assignments[<i>].<name>`.
 */

export type NormalizedAssignment = TargetAssignment & {
  expires_at: Date | null;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function invalid(index: number, name: string, reason: string): ApiError {
  return new ApiError({
    code: 'INVALID',
    field: `assignments[${String(index)}].${name}`,
    details: { reason },
  });
}

function decode(prefix: string, value: string, index: number, name: string): string {
  const id = decodePublicId(prefix, value);
  if (id === undefined) throw invalid(index, name, 'invalid_id');
  return id;
}

export async function loadRoles(ids: readonly string[]): Promise<Map<string, RoleInfo>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.role)
    .where(inArray(schema.role.id, [...ids]));
  const codes =
    rows.length === 0
      ? []
      : await db
          .select({
            role_id: schema.rolePermission.role_id,
            code: schema.rolePermission.permission_code,
          })
          .from(schema.rolePermission)
          .where(
            inArray(
              schema.rolePermission.role_id,
              rows.map((r) => r.id),
            ),
          );
  const byRole = new Map<string, string[]>();
  for (const { role_id, code } of codes)
    byRole.set(role_id, [...(byRole.get(role_id) ?? []), code]);
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        key: r.key,
        level: r.level,
        has_super_access: r.has_super_access,
        codes: byRole.get(r.id) ?? [],
        name: r.name,
        is_system: r.is_system,
      },
    ]),
  );
}

export type NormalizeOptions = {
  now: Date;
  entitlements: Entitlements;
  organizationId: string;
  /** `update_roles` and invitations need exactly one organization-level role. */
  requireOneOrgRole: boolean;
  /** Channel restrictions already held (kept or narrowed without the entitlement, BR-F02-36). */
  existingChannelRestrictions?: ReadonlyMap<string, readonly string[] | null>;
};

export async function normalizeAssignments(
  items: readonly AssignmentInput[],
  options: NormalizeOptions,
): Promise<(NormalizedAssignment & { role: RoleInfo & { name: string } })[]> {
  if (items.length > 50) throw new ApiError({ code: 'INVALID', field: 'assignments' });
  const parsed = items.map((item, index) => ({
    index,
    item,
    roleId: decode('rol', item.role_id, index, 'role_id'),
    storeId: item.store_id === undefined ? null : decode('str', item.store_id, index, 'store_id'),
    environmentId:
      item.environment_id === undefined
        ? null
        : decode('env', item.environment_id, index, 'environment_id'),
    channelIds: item.channel_ids?.map((id) => decode('chn', id, index, 'channel_ids')) ?? null,
  }));

  const roles = await loadRoles([...new Set(parsed.map((p) => p.roleId))]);
  const storeIds = [...new Set(parsed.flatMap((p) => (p.storeId ? [p.storeId] : [])))];
  const envIds = [...new Set(parsed.flatMap((p) => (p.environmentId ? [p.environmentId] : [])))];
  const stores =
    storeIds.length === 0
      ? []
      : await db
          .select({ id: schema.store.id, status: schema.store.status })
          .from(schema.store)
          .where(inArray(schema.store.id, storeIds));
  const envs =
    envIds.length === 0
      ? []
      : await db
          .select({
            id: schema.environment.id,
            status: schema.environment.status,
            store_id: schema.environment.store_id,
          })
          .from(schema.environment)
          .where(inArray(schema.environment.id, envIds));

  const seen = new Set<string>();
  const out: (NormalizedAssignment & { role: RoleInfo & { name: string } })[] = [];
  for (const p of parsed) {
    const { index, item } = p;
    const role = roles.get(p.roleId) as (RoleInfo & { name: string }) | undefined;
    if (!role) throw invalid(index, 'role_id', 'unknown_role');
    const scope = item.scope_type;
    if (role.level === 'org' && scope !== 'organization') {
      throw invalid(index, 'scope_type', 'org_role_needs_organization_scope');
    }
    if ((scope === 'store') !== (p.storeId !== null))
      throw invalid(index, 'store_id', 'store_scope');
    if ((scope === 'environment') !== (p.environmentId !== null)) {
      throw invalid(index, 'environment_id', 'environment_scope');
    }
    if (item.environment_types !== undefined && scope === 'environment') {
      throw invalid(index, 'environment_types', 'not_for_environment_scope');
    }
    if (p.channelIds !== null && scope !== 'environment') {
      throw invalid(index, 'channel_ids', 'channels_need_environment_scope');
    }
    if (p.storeId !== null) {
      const store = stores.find((s) => s.id === p.storeId);
      if (!store || store.status === 'deleted') throw invalid(index, 'store_id', 'unknown_store');
    }
    if (p.environmentId !== null) {
      const env = envs.find((e) => e.id === p.environmentId);
      if (!env || env.status === 'deleted') {
        throw invalid(index, 'environment_id', 'unknown_environment');
      }
    }
    let expires: Date | null = null;
    if (item.expires_at !== undefined && item.expires_at !== null) {
      if (role.level === 'org') throw invalid(index, 'expires_at', 'org_role_cannot_expire');
      expires = new Date(item.expires_at);
      if (expires.getTime() <= options.now.getTime() + HOUR_MS) {
        throw invalid(index, 'expires_at', 'too_soon');
      }
      if (expires.getTime() > options.now.getTime() + 365 * DAY_MS) {
        throw invalid(index, 'expires_at', 'too_far');
      }
    }
    const types = item.environment_types ? [...new Set(item.environment_types)].sort() : null;
    const key = [p.roleId, scope, p.storeId, p.environmentId].join('|');
    if (seen.has(key)) throw invalid(index, 'role_id', 'duplicate');
    seen.add(key);

    if (p.channelIds !== null) {
      await assertChannels(p.environmentId as string, p.channelIds, index);
      if (
        !(await options.entitlements.has(
          options.organizationId,
          'channel_restricted_roles.enabled',
        ))
      ) {
        // Existing restrictions may be kept or narrowed, never created or widened (BR-F02-36).
        const held = options.existingChannelRestrictions?.get(key);
        if (held === undefined || held === null || !p.channelIds.every((id) => held.includes(id))) {
          throw new ApiError(
            {
              code: 'FEATURE_NOT_IN_PLAN',
              message: 'The plan does not include this feature.',
              details: { feature: 'channel_restricted_roles.enabled' },
            },
            { status: 402 },
          );
        }
      }
    }
    out.push({
      role,
      scope_type: scope,
      store_id: p.storeId,
      environment_id: p.environmentId,
      environment_types: types,
      channel_ids: p.channelIds,
      expires_at: expires,
    });
  }
  const orgRoles = out.filter((a) => a.role.level === 'org');
  if (options.requireOneOrgRole && orgRoles.length !== 1) {
    throw new ApiError({
      code: 'INVALID',
      field: 'assignments',
      details: { reason: 'exactly_one_org_role' },
    });
  }
  if (orgRoles.length > 1) {
    throw new ApiError({
      code: 'INVALID',
      field: 'assignments',
      details: { reason: 'exactly_one_org_role' },
    });
  }
  return out;
}

async function assertChannels(
  environmentId: string,
  channelIds: readonly string[],
  index: number,
): Promise<void> {
  const found = await db.execute<{ id: string }>(
    sql`select id from scope_resolution.channels_of_environment(${environmentId}::uuid, ARRAY[${sql.join(
      channelIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]::uuid[])`,
  );
  const known = new Set(found.rows.map((r) => r.id));
  if (!channelIds.every((id) => known.has(id)))
    throw invalid(index, 'channel_ids', 'unknown_channel');
}
