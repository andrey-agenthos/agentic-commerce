import { PERMISSION_CATALOG, expandImplied } from '@commerce/contracts';

/**
 * F02 §8.1 effective permission resolution, as a pure function of already loaded rows. The
 * resolver (`resolver.ts`) loads them, this decides.
 */

export const ALL = 'all' as const;
/** `'all'`, or the ids of the channels a code is restricted to. */
export type ChannelScope = typeof ALL | ReadonlySet<string>;
export type Grant = ReadonlyMap<string, ChannelScope>;
export const EMPTY_GRANT: Grant = new Map();

export type EnvironmentType = 'production' | 'staging' | 'development' | 'sandbox';

export type AssignmentRow = {
  id: string;
  scope_type: 'organization' | 'store' | 'environment';
  store_id: string | null;
  environment_id: string | null;
  environment_types: readonly string[] | null;
  channel_ids: readonly string[] | null;
  expires_at: Date | null;
  role: {
    id: string;
    key: string | null;
    name: string;
    level: 'org' | 'store';
    has_super_access: boolean;
    codes: readonly string[];
  };
};

export type GrantContext = {
  storeId?: string | null;
  environment?: { id: string; store_id: string; type: string } | null;
};

const ENVIRONMENT_CODES = PERMISSION_CATALOG.filter((p) => p.scope === 'environment').map(
  (p) => p.code,
);
const SCOPE_OF = new Map(PERMISSION_CATALOG.map((p) => [p.code, p.scope]));

export function allEnvironmentCodes(): readonly string[] {
  return ENVIRONMENT_CODES;
}

export function mergeScope(previous: ChannelScope | undefined, next: ChannelScope): ChannelScope {
  if (previous === undefined) return next;
  if (previous === ALL || next === ALL) return ALL;
  return new Set([...previous, ...next]);
}

/** §8.1 `covers`. */
export function covers(
  assignment: AssignmentRow,
  storeId: string | null,
  environment: GrantContext['environment'],
): boolean {
  let ok: boolean;
  switch (assignment.scope_type) {
    case 'organization':
      ok = true;
      break;
    case 'store':
      ok = storeId !== null && storeId === assignment.store_id;
      break;
    case 'environment':
      ok =
        environment !== null &&
        environment !== undefined &&
        environment.id === assignment.environment_id;
      break;
  }
  if (
    ok &&
    assignment.environment_types !== null &&
    environment !== null &&
    environment !== undefined
  ) {
    ok = assignment.environment_types.includes(environment.type);
  }
  return ok;
}

/** The codes one assignment gives in a context (before channel scoping and entitlements). */
export function codesOfAssignment(assignment: AssignmentRow, envContext: boolean): Set<string> {
  const codes = expandImplied(assignment.role.codes);
  if (assignment.role.has_super_access && envContext) {
    for (const code of ENVIRONMENT_CODES) codes.add(code);
  }
  return codes;
}

export function computeGrant(input: {
  assignments: readonly AssignmentRow[];
  context: GrantContext;
  now: Date;
  /** Entitlement keys the organization lacks; codes requiring one are dropped. */
  missingEntitlements?: ReadonlySet<string>;
}): Grant {
  const environment = input.context.environment ?? null;
  const storeId = environment?.store_id ?? input.context.storeId ?? null;
  const envContext = environment !== null || storeId !== null;
  const grant = new Map<string, ChannelScope>();

  for (const assignment of input.assignments) {
    if (assignment.expires_at !== null && assignment.expires_at <= input.now) continue;
    if (!covers(assignment, storeId, environment)) continue;
    const scope: ChannelScope =
      assignment.channel_ids === null ? ALL : new Set(assignment.channel_ids);
    for (const code of codesOfAssignment(assignment, envContext)) {
      // Organization codes are never channel-restricted; so is the org-wide view.
      const codeScope = SCOPE_OF.get(code) === 'org' || !envContext ? ALL : scope;
      grant.set(code, mergeScope(grant.get(code), codeScope));
    }
  }

  const missing = input.missingEntitlements;
  if (missing !== undefined && missing.size > 0) {
    for (const permission of PERMISSION_CATALOG) {
      if (
        permission.requires_entitlement !== null &&
        missing.has(permission.requires_entitlement)
      ) {
        grant.delete(permission.code);
      }
    }
  }
  return grant;
}

export function grantCodes(grant: Grant): Set<string> {
  return new Set(grant.keys());
}
