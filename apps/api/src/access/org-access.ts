import {
  denialError,
  evaluateOrgAccess,
  recordSecurityEvent,
  type AuthRuntime,
  type OrgAccessResult,
} from '@commerce/auth';
import { currentScope, db, eq, runInScope, schema, sql, type Scope } from '@commerce/db';
import type { Entitlements } from '../entitlements/ports.js';

const CACHE_TTL_MS = 60_000;

export type OrgAccessRequest = {
  sessionId: string;
  userId: string;
  organizationId: string;
  clientIp: string;
};

/**
 * F01 §8.12 for dashboard sessions: loads what the rules read (the session, its user, the
 * organization and the membership), evaluates them and remembers the answer for 60 s per
 * (session, organization, address). `invalidate(organizationId)` is the cache bust of a policy or
 * membership change; other instances see it when their entries expire. A denial is a
 * `security_event` (`org_access.denied`), and an owner using the SSO break-glass tells the owners
 * once per session.
 */
export class OrgAccessEvaluator {
  private readonly cache = new Map<string, { result: OrgAccessResult; expiresAt: number }>();
  private readonly versions = new Map<string, number>();

  constructor(
    private readonly runtime: AuthRuntime,
    private readonly entitlements: Entitlements,
  ) {}

  invalidate(organizationId: string): void {
    this.versions.set(organizationId, (this.versions.get(organizationId) ?? 0) + 1);
  }

  private run<T>(scope: Scope, fn: () => Promise<T>): Promise<T> {
    return currentScope() === undefined ? runInScope(scope, fn) : fn();
  }

  async evaluate(
    request: OrgAccessRequest,
    options: { fresh?: boolean } = {},
  ): Promise<OrgAccessResult> {
    const now = this.runtime.now().getTime();
    const key = `${request.sessionId}:${request.organizationId}:${request.clientIp}:${String(this.versions.get(request.organizationId) ?? 0)}`;
    const cached = this.cache.get(key);
    if (!options.fresh && cached && cached.expiresAt > now) return cached.result;
    if (this.cache.size > 5_000) this.cache.clear();

    const result = await this.load(request);
    this.cache.set(key, { result, expiresAt: now + CACHE_TTL_MS });
    return result;
  }

  /** Evaluates and throws the denial as an API error. */
  async require(request: OrgAccessRequest): Promise<Extract<OrgAccessResult, { ok: true }>> {
    const result = await this.evaluate(request);
    if (!result.ok) throw denialError(result.denial);
    return result;
  }

  private async load(request: OrgAccessRequest): Promise<OrgAccessResult> {
    const facts = await this.run({ kind: 'platform' }, async () => {
      const [session] = await db
        .select()
        .from(schema.userSession)
        .where(eq(schema.userSession.id, request.sessionId))
        .limit(1);
      const [user] = await db
        .select()
        .from(schema.userAccount)
        .where(eq(schema.userAccount.id, request.userId))
        .limit(1);
      const [organization] = await db
        .select()
        .from(schema.organization)
        .where(eq(schema.organization.id, request.organizationId))
        .limit(1);
      const members = await db.execute<{
        organization_id: string;
        status: string;
        joined_at: Date;
      }>(sql`select * from scope_resolution.member_security_of_user(${request.userId}::uuid)`);
      const owner = await db.execute<{ found: boolean }>(sql`
        select exists (
          select 1 from scope_resolution.org_roles_of_user(${request.userId}::uuid) r
           where r.organization_id = ${request.organizationId}::uuid and r.role_key = 'owner'
        ) as found`);
      const webauthn = await db
        .select({ id: schema.userMfaFactor.id })
        .from(schema.userMfaFactor)
        .where(
          sql`${schema.userMfaFactor.user_account_id} = ${request.userId}::uuid
            and ${schema.userMfaFactor.type} = 'webauthn' and ${schema.userMfaFactor.status} = 'active'`,
        )
        .limit(1);
      return {
        session,
        user,
        organization,
        member: members.rows.find((m) => m.organization_id === request.organizationId),
        isOwner: owner.rows[0]?.found === true,
        hasWebauthn: webauthn.length > 0,
      };
    });
    if (!facts.session || !facts.user || !facts.organization) {
      return { ok: false, denial: { code: 'NOT_FOUND', details: {} } };
    }
    const { session, user, organization } = facts;
    const result = await evaluateOrgAccess(this.runtime, this.runtime.orgActivity, {
      organization: {
        id: organization.id,
        status: organization.status,
        mfaRequired: organization.mfa_required,
        mfaRequiredSince: organization.mfa_required_since,
        mfaGraceDays: organization.mfa_grace_period_days,
        mfaAllowedMethods: organization.mfa_allowed_methods,
        sessionIdleMinutes: organization.session_idle_timeout_minutes,
        sessionAbsoluteHours: organization.session_absolute_lifetime_hours,
        ipAllowlist: organization.ip_allowlist,
      },
      member: facts.member
        ? { status: facts.member.status, joinedAt: new Date(facts.member.joined_at) }
        : null,
      subject: {
        sessionId: session.id,
        userId: user.id,
        email: user.email,
        authMethod: session.auth_method,
        aal: session.aal,
        mfaMethod: session.mfa_method,
        ssoConnectionId: session.sso_connection_id,
        authenticatedAt: session.authenticated_at,
        mfaEnabled: user.mfa_enabled,
        hasWebauthn: facts.hasWebauthn,
      },
      isOwner: facts.isOwner,
      clientIp: request.clientIp,
      gates: {
        ipAllowlist: await this.entitlements.has(organization.id, 'security.ip_allowlist'),
        mfaEnforcement: await this.entitlements.has(organization.id, 'security.mfa_enforcement'),
      },
    });
    if (!result.ok) {
      // A stranger's probe (NOT_FOUND) is not an event of that organization.
      if (result.denial.code !== 'NOT_FOUND') {
        await this.note('org_access.denied', request, session.id, result.denial.code);
      }
    } else if (result.breakGlass) {
      const first = await this.runtime.orgActivity.claimOnce(
        `break-glass:${session.id}:${organization.id}`,
        session.expires_at.getTime() > Date.now() ? 30 * 86_400 : 3600,
      );
      if (first)
        await this.note('org_access.sso_break_glass', request, session.id, null, organization.id);
    }
    return result;
  }

  private note(
    type: string,
    request: OrgAccessRequest,
    sessionId: string,
    failureCode: string | null,
    organizationId = request.organizationId,
  ): Promise<void> {
    return this.run({ kind: 'platform' }, () =>
      recordSecurityEvent({
        type,
        severity: 'warning',
        outcome: failureCode === null ? 'success' : 'failure',
        userId: request.userId,
        organizationId,
        sessionId,
        failureCode,
        ip: request.clientIp,
        actorId: request.userId,
      }),
    );
  }
}
