import { ApiError } from '@commerce/contracts';
import { BlockList, isIP } from 'node:net';
import { authError } from './errors.js';
import type { AuthRuntime } from './runtime.js';

const DAY_MS = 86_400_000;

/**
 * Last request per (session, organization) for the organization idle timeout (§8.12 step 6) and
 * "once per session" markers (the SSO break-glass notice). Redis in production, memory in tests.
 */
export type OrgActivityStore = {
  lastActivity(sessionId: string, organizationId: string): Promise<Date | null>;
  touch(sessionId: string, organizationId: string, at: Date, ttlSeconds: number): Promise<void>;
  /** True the first time a key is claimed within `ttlSeconds`. */
  claimOnce(key: string, ttlSeconds: number): Promise<boolean>;
};

export class MemoryOrgActivityStore implements OrgActivityStore {
  private readonly seen = new Map<string, Date>();
  private readonly claimed = new Map<string, number>();

  lastActivity(sessionId: string, organizationId: string): Promise<Date | null> {
    return Promise.resolve(this.seen.get(`${sessionId}:${organizationId}`) ?? null);
  }

  touch(sessionId: string, organizationId: string, at: Date): Promise<void> {
    this.seen.set(`${sessionId}:${organizationId}`, at);
    return Promise.resolve();
  }

  claimOnce(key: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    const until = this.claimed.get(key);
    if (until !== undefined && until > now) return Promise.resolve(false);
    this.claimed.set(key, now + ttlSeconds * 1000);
    return Promise.resolve(true);
  }
}

/** What §8.12 reads of an organization. */
export type OrgPolicy = {
  id: string;
  status: string;
  mfaRequired: boolean;
  mfaRequiredSince: Date | null;
  mfaGraceDays: number;
  mfaAllowedMethods: readonly string[];
  sessionIdleMinutes: number | null;
  sessionAbsoluteHours: number | null;
  ipAllowlist: readonly string[];
};

/** What §8.12 reads of the session and its user. */
export type OrgAccessSubject = {
  sessionId: string;
  userId: string;
  email: string;
  authMethod: string;
  aal: number;
  mfaMethod: string | null;
  ssoConnectionId: string | null;
  authenticatedAt: Date;
  mfaEnabled: boolean;
  hasWebauthn: boolean;
};

export type OrgAccessInput = {
  organization: OrgPolicy;
  member: { status: string; joinedAt: Date } | null;
  subject: OrgAccessSubject;
  isOwner: boolean;
  clientIp: string;
  /** Plan entitlements (`security.ip_allowlist`, `security.mfa_enforcement`); F03 decides, F02 stubs them. */
  gates: { ipAllowlist: boolean; mfaEnforcement: boolean };
  /** Do not record activity: a read-only check such as `me.get`'s requirement list. */
  dryRun?: boolean;
};

export type OrgAccessWarning = { code: 'MFA_ENROLLMENT_DUE'; deadline: Date };

export type OrgAccessDenial = {
  code:
    | 'NOT_FOUND'
    | 'PERMISSION_DENIED'
    | 'IP_NOT_ALLOWED'
    | 'SSO_REQUIRED'
    | 'MFA_REQUIRED'
    | 'MFA_ENROLLMENT_REQUIRED'
    | 'SESSION_REAUTH_REQUIRED';
  details: Record<string, unknown>;
};

export type OrgAccessResult =
  | { ok: true; warnings: OrgAccessWarning[]; breakGlass: boolean; ssoConnectionId: string | null }
  | { ok: false; denial: OrgAccessDenial };

const deny = (
  code: OrgAccessDenial['code'],
  details: Record<string, unknown> = {},
): OrgAccessResult => ({
  ok: false,
  denial: { code, details },
});

/** True when `ip` is inside one of the CIDR blocks (or equals a bare address). */
export function ipInCidrs(ip: string, cidrs: readonly string[]): boolean {
  const family = isIP(ip);
  if (family === 0) return false;
  const mapped = ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  const kind = isIP(mapped) === 4 ? 'ipv4' : 'ipv6';
  const list = new BlockList();
  for (const entry of cidrs) {
    const [address, prefix] = entry.split('/');
    if (address === undefined || isIP(address) === 0) continue;
    const entryKind = isIP(address) === 4 ? 'ipv4' : 'ipv6';
    if (prefix === undefined) list.addAddress(address, entryKind);
    else list.addSubnet(address, Number(prefix), entryKind);
  }
  return list.check(mapped, kind);
}

/** The date by which a member must have MFA: `max(mfa_required_since, joined_at) + grace` (§8.12 step 5). */
export function mfaDeadline(
  organization: Pick<OrgPolicy, 'mfaRequiredSince' | 'mfaGraceDays'>,
  joinedAt: Date,
): Date {
  const since = Math.max(organization.mfaRequiredSince?.getTime() ?? 0, joinedAt.getTime());
  return new Date(since + organization.mfaGraceDays * DAY_MS);
}

/**
 * F01 §8.12 steps 2–6 for a dashboard session (the organization status of step 1 belongs to the
 * F02/F03 gateway guards; impersonation sessions are F01.12's). The caller caches the result for
 * 60 s per (session, organization) and busts it on policy and membership changes.
 */
export async function evaluateOrgAccess(
  runtime: AuthRuntime,
  activity: OrgActivityStore,
  input: OrgAccessInput,
): Promise<OrgAccessResult> {
  const { organization: org, member, subject } = input;
  const now = runtime.now();
  if (org.status === 'deleted') return deny('NOT_FOUND');
  // 2. Membership: a stranger learns nothing about the organization.
  if (member === null) return deny('NOT_FOUND');
  if (member.status === 'suspended')
    return deny('PERMISSION_DENIED', { reason: 'member_suspended' });

  // 3. IP allowlist.
  if (org.ipAllowlist.length > 0 && input.gates.ipAllowlist) {
    if (!ipInCidrs(input.clientIp, org.ipAllowlist)) return deny('IP_NOT_ALLOWED');
  }

  // 4. SSO enforcement (BR-F01-58).
  let breakGlass = false;
  const enforced = await runtime.sso.enforcedFor(org.id, subject.email);
  if (enforced !== null && subject.ssoConnectionId !== enforced.id) {
    if (enforced.allowOwnerBypass && input.isOwner && subject.aal === 2) breakGlass = true;
    else {
      return deny('SSO_REQUIRED', {
        connection_id: enforced.publicId,
        start_url: enforced.startUrl,
      });
    }
  }

  // 5. MFA enforcement (BR-F01-34..36).
  const warnings: OrgAccessWarning[] = [];
  if (org.mfaRequired && input.gates.mfaEnforcement) {
    const webauthnOnly =
      org.mfaAllowedMethods.length === 1 && org.mfaAllowedMethods[0] === 'webauthn';
    if (!subject.mfaEnabled && subject.aal < 2) {
      const deadline = mfaDeadline(org, member.joinedAt);
      if (now < deadline) warnings.push({ code: 'MFA_ENROLLMENT_DUE', deadline });
      else {
        return deny('MFA_ENROLLMENT_REQUIRED', {
          deadline: deadline.toISOString(),
          ...(webauthnOnly ? { required_methods: ['webauthn'] } : {}),
        });
      }
    } else if (subject.aal < 2) {
      return deny('MFA_REQUIRED');
    } else if (
      webauthnOnly &&
      subject.mfaMethod !== 'webauthn' &&
      subject.mfaMethod !== 'passkey' &&
      subject.mfaMethod !== 'idp'
    ) {
      if (!subject.hasWebauthn)
        return deny('MFA_ENROLLMENT_REQUIRED', { required_methods: ['webauthn'] });
      return deny('MFA_REQUIRED', { allowed_methods: ['webauthn'] });
    }
  }

  // 6. Organization session policy: stricter than the session's own.
  const idleMs = org.sessionIdleMinutes === null ? null : org.sessionIdleMinutes * 60_000;
  const absoluteMs =
    org.sessionAbsoluteHours === null ? null : org.sessionAbsoluteHours * 3_600_000;
  if (idleMs !== null) {
    const last = await activity.lastActivity(subject.sessionId, org.id);
    if (last !== null && now.getTime() - last.getTime() > idleMs) {
      return deny('SESSION_REAUTH_REQUIRED', { organization_id: org.id });
    }
  }
  if (absoluteMs !== null && now.getTime() - subject.authenticatedAt.getTime() > absoluteMs) {
    return deny('SESSION_REAUTH_REQUIRED', { organization_id: org.id });
  }
  if (input.dryRun !== true) {
    await activity.touch(
      subject.sessionId,
      org.id,
      now,
      Math.max(3600, (org.sessionIdleMinutes ?? 720) * 120),
    );
  }
  return { ok: true, warnings, breakGlass, ssoConnectionId: enforced?.publicId ?? null };
}

/** The error a denial becomes on the wire. */
export function denialError(denial: OrgAccessDenial): ApiError {
  switch (denial.code) {
    case 'NOT_FOUND':
    case 'PERMISSION_DENIED':
    case 'IP_NOT_ALLOWED':
    case 'MFA_REQUIRED':
      return new ApiError({ code: denial.code, details: denial.details });
    case 'MFA_ENROLLMENT_REQUIRED':
    case 'SESSION_REAUTH_REQUIRED':
    case 'SSO_REQUIRED':
      return authError(denial.code, { details: denial.details });
  }
}
