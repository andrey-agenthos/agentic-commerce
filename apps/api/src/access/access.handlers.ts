import {
  ApiError,
  PERMISSION_CATALOG,
  decodePublicId,
  encodePublicId,
  type ChannelScopeOutput,
  type accessCheck,
  type accessExplain,
  type accessMyPermissions,
} from '@commerce/contracts';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { callingUserId } from '../organizations/organizations.handlers.js';
import { can } from './authorize.js';
import {
  ALL,
  codesOfAssignment,
  computeGrant,
  covers,
  type AssignmentRow,
  type ChannelScope,
  type Grant,
  type GrantContext,
} from './grant.js';
import type { AccessResolver } from './resolver.js';

const KNOWN = new Set(PERMISSION_CATALOG.map((p) => p.code));

function scopeOutput(scope: ChannelScope): ChannelScopeOutput {
  return scope === ALL ? 'all' : [...scope].map((id) => encodePublicId('chn', id)).sort();
}

function decode(prefix: string, field: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const id = decodePublicId(prefix, value);
  if (id === undefined) {
    throw new ApiError({ code: 'INVALID', field, details: { reason: 'invalid_id' } });
  }
  return id;
}

function roleRef(role: AssignmentRow['role']) {
  return { id: encodePublicId('rol', role.id), key: role.key, name: role.name };
}

export function accessHandlers(access: AccessResolver): {
  myPermissions: OperationHandler<typeof accessMyPermissions>;
  check: OperationHandler<typeof accessCheck>;
  explain: OperationHandler<typeof accessExplain>;
} {
  async function contextOf(
    organizationId: string,
    input: { store_id?: string | undefined; environment_id?: string | undefined },
  ): Promise<GrantContext> {
    const storeId = decode('str', 'store_id', input.store_id);
    const environmentId = decode('env', 'environment_id', input.environment_id);
    if (environmentId !== undefined) {
      const environment = await access.environment(organizationId, environmentId);
      if (!environment) throw new ApiError({ code: 'NOT_FOUND' });
      return { environment };
    }
    return { storeId: storeId ?? null };
  }

  async function grantOf(context: OperationContext, input: Parameters<typeof contextOf>[1]) {
    const userId = callingUserId(context);
    const organizationId = context.principal.organizationId;
    const grantContext = await contextOf(organizationId, input);
    const grant: Grant = await access.effectivePermissions(userId, organizationId, grantContext);
    return { userId, organizationId, grantContext, grant };
  }

  return {
    async myPermissions(input, context) {
      const { userId, organizationId, grantContext, grant } = await grantOf(context, input);
      const member = await access.membership(userId, organizationId);
      const assignments = member
        ? await access.loadAssignments(organizationId, member.memberId)
        : [];
      const orgRole = assignments.find((a) => a.role.level === 'org')?.role ?? null;
      const superAccess = assignments.some(
        (a) =>
          a.role.has_super_access &&
          covers(a, grantContext.storeId ?? null, grantContext.environment),
      );
      return {
        codes: [...grant]
          .map(([code, scope]) => ({ code, channels: scopeOutput(scope) }))
          .sort((a, b) => a.code.localeCompare(b.code)),
        super_access: superAccess,
        org_role: orgRole ? roleRef(orgRole) : null,
        is_owner: orgRole?.key === 'owner',
      };
    },

    async check(input, context) {
      const { grant } = await grantOf(context, input);
      return {
        items: input.checks.map((check) => {
          if (!KNOWN.has(check.code)) {
            return { code: check.code, allowed: false, reason: 'unknown_code' as const };
          }
          if (!grant.has(check.code)) {
            return { code: check.code, allowed: false, reason: 'not_granted' as const };
          }
          const channel = decode('chn', 'checks.channel_id', check.channel_id);
          const allowed = can(grant, check.code, channel);
          return allowed
            ? { code: check.code, allowed }
            : { code: check.code, allowed, reason: 'channel_restricted' as const };
        }),
      };
    },

    async explain(input, context) {
      const organizationId = context.principal.organizationId;
      const memberId = decode('mem', 'member_id', input.member_id);
      const grantContext = await contextOf(organizationId, {
        environment_id: input.environment_id,
      });
      if (memberId === undefined || !KNOWN.has(input.code))
        throw new ApiError({ code: 'NOT_FOUND' });
      const assignments = await access.loadAssignments(organizationId, memberId);
      const now = new Date();
      const via = assignments
        .filter(
          (assignment) =>
            (assignment.expires_at === null || assignment.expires_at > now) &&
            covers(
              assignment,
              grantContext.environment?.store_id ?? null,
              grantContext.environment,
            ) &&
            codesOfAssignment(assignment, true).has(input.code),
        )
        .map((assignment) => ({
          assignment_id: encodePublicId('ras', assignment.id),
          role: roleRef(assignment.role),
          scope: assignment.scope_type,
          channels: scopeOutput(
            assignment.channel_ids === null ? ALL : new Set(assignment.channel_ids),
          ),
        }));
      // The same union as `effective_permissions`, so the answer cannot drift from enforcement.
      const grant = computeGrant({ assignments, context: grantContext, now });
      return { allowed: grant.has(input.code), via };
    },
  };
}
