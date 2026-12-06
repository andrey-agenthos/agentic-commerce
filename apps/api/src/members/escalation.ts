import { encodePublicId, expandImplied } from '@commerce/contracts';
import {
  allEnvironmentCodes,
  computeGrant,
  type AssignmentRow,
  type Grant,
} from '../access/grant.js';

/**
 * F02 §8.4 privilege-escalation check, as pure functions over loaded rows. `checkGrant` is
 * `can_grant`: whether the actor may give `assignment`; `checkSaveRole` is `can_save_role`.
 */

export const ENVIRONMENT_TYPES = ['production', 'staging', 'development', 'sandbox'] as const;

export type RoleInfo = {
  id: string;
  key: string | null;
  name?: string;
  level: 'org' | 'store';
  has_super_access: boolean;
  codes: readonly string[];
};

export type TargetAssignment = {
  role: RoleInfo;
  scope_type: 'organization' | 'store' | 'environment';
  store_id: string | null;
  environment_id: string | null;
  environment_types: readonly string[] | null;
  channel_ids: readonly string[] | null;
};

export type EnvironmentRow = { id: string; store_id: string; type: string };

export type Escalation = {
  reason: 'codes' | 'scope' | 'channel_scope';
  missing_codes: string[];
  /** Public ids naming the target that failed: `{ organization: true }`, `{ store_id }` or `{ environment_id }`. */
  context: Record<string, unknown>;
};

const ENV_CODES = new Set(allEnvironmentCodes());

export function isOwner(assignments: readonly AssignmentRow[]): boolean {
  return assignments.some((a) => a.role.key === 'owner');
}

export function isAdmin(assignments: readonly AssignmentRow[]): boolean {
  return assignments.some((a) => a.role.key === 'admin');
}

function neededCodes(role: RoleInfo): Set<string> {
  const needed = expandImplied(role.codes);
  if (role.has_super_access) for (const code of ENV_CODES) needed.add(code);
  return needed;
}

function typesCover(held: readonly string[] | null, wanted: readonly string[] | null): boolean {
  if (held === null) return true;
  const target = wanted ?? ENVIRONMENT_TYPES;
  return target.every((type) => held.includes(type));
}

/** §8.4 `holds_via_scope`: the environment codes `needed` come from assignments at least as wide. */
function holdsViaScope(
  actor: readonly AssignmentRow[],
  needed: ReadonlySet<string>,
  target: Pick<TargetAssignment, 'scope_type' | 'store_id' | 'environment_types'>,
  now: Date,
): string[] {
  const held = new Set<string>();
  for (const a of actor) {
    if (a.expires_at !== null && a.expires_at <= now) continue;
    const wide =
      a.scope_type === 'organization' ||
      (a.scope_type === 'store' && target.scope_type === 'store' && a.store_id === target.store_id);
    if (!wide || !typesCover(a.environment_types, target.environment_types)) continue;
    for (const code of expandImplied(a.role.codes)) held.add(code);
    if (a.role.has_super_access) for (const code of ENV_CODES) held.add(code);
  }
  return [...needed].filter((code) => ENV_CODES.has(code) && !held.has(code));
}

function coveredEnvironments(
  target: TargetAssignment,
  environments: readonly EnvironmentRow[],
): EnvironmentRow[] {
  return environments.filter((env) => {
    if (target.scope_type === 'environment') return env.id === target.environment_id;
    if (target.scope_type === 'store' && env.store_id !== target.store_id) return false;
    return target.environment_types === null || target.environment_types.includes(env.type);
  });
}

export function checkGrant(input: {
  actor: readonly AssignmentRow[];
  target: TargetAssignment;
  environments: readonly EnvironmentRow[];
  now: Date;
}): Escalation | null {
  const { actor, target, environments, now } = input;
  const { role } = target;
  const owner = isOwner(actor);
  if (role.key === 'owner' && !owner) {
    return { reason: 'codes', missing_codes: ['owner'], context: { organization: true } };
  }
  if (role.has_super_access && !owner && !isAdmin(actor)) {
    return { reason: 'codes', missing_codes: ['super_access'], context: { organization: true } };
  }
  const needed = neededCodes(role);
  const targetContext: Record<string, unknown> =
    target.scope_type === 'environment' && target.environment_id
      ? { environment_id: encodePublicId('env', target.environment_id) }
      : target.scope_type === 'store' && target.store_id
        ? { store_id: encodePublicId('str', target.store_id) }
        : { organization: true };

  // Organization codes are checked against the organization-wide grant.
  const orgGrant = computeGrant({ assignments: actor, context: {}, now });
  const orgMissing = [...needed].filter((code) => !ENV_CODES.has(code) && !orgGrant.has(code));
  if (orgMissing.length > 0) {
    return { reason: 'codes', missing_codes: orgMissing, context: { organization: true } };
  }

  // Every concrete environment the assignment covers.
  for (const env of coveredEnvironments(target, environments)) {
    const grant: Grant = computeGrant({
      assignments: actor,
      context: { storeId: env.store_id, environment: env },
      now,
    });
    const missing = [...needed].filter((code) => ENV_CODES.has(code) && !grant.has(code));
    if (missing.length > 0) {
      return {
        reason: 'codes',
        missing_codes: missing,
        context: { environment_id: encodePublicId('env', env.id) },
      };
    }
    const channelProblem = channelEscalation(grant, needed, target.channel_ids);
    if (channelProblem)
      return { ...channelProblem, context: { environment_id: encodePublicId('env', env.id) } };
  }

  // Environments created later: an organization or store assignment must be backed by one as wide.
  if (target.scope_type !== 'environment') {
    const missing = holdsViaScope(actor, needed, target, now);
    if (missing.length > 0)
      return { reason: 'scope', missing_codes: missing, context: targetContext };
  }
  return null;
}

function channelEscalation(
  grant: Grant,
  needed: ReadonlySet<string>,
  channelIds: readonly string[] | null,
): Omit<Escalation, 'context'> | null {
  for (const code of needed) {
    const scope = grant.get(code);
    if (scope === undefined || scope === 'all') continue;
    // The actor holds this code for some channels only.
    if (channelIds === null || !channelIds.every((id) => scope.has(id))) {
      return { reason: 'channel_scope', missing_codes: [code] };
    }
  }
  return null;
}

/** §8.4 `can_save_role`: a custom role may hold only codes the actor holds, unrestricted, organization-wide. */
export function checkSaveRole(input: {
  actor: readonly AssignmentRow[];
  codes: readonly string[];
  now: Date;
}): Escalation | null {
  const needed = expandImplied(input.codes);
  const orgGrant = computeGrant({ assignments: input.actor, context: {}, now: input.now });
  const missing = [...needed].filter((code) => !ENV_CODES.has(code) && !orgGrant.has(code));
  const viaScope = holdsViaScope(
    input.actor,
    needed,
    { scope_type: 'organization', store_id: null, environment_types: null },
    input.now,
  );
  const all = [...new Set([...missing, ...viaScope])];
  return all.length === 0
    ? null
    : { reason: 'codes', missing_codes: all, context: { organization: true } };
}
