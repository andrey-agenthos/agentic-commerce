import {
  deleteRecoveryCodes,
  recordSecurityEvent,
  refreshMfaCache,
  revokeUserSessions,
  type PlatformMailer,
  type SsoDirectory,
} from '@commerce/auth';
import { encodePublicId } from '@commerce/contracts';
import type { Redis } from 'ioredis';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';

export const MEMBER_OPTIONS = Symbol('MEMBER_OPTIONS');

/**
 * F01 §8.13 step-up (BR-F01-50/51): operations flagged `stepUp` call it first. Throws
 * `STEP_UP_REQUIRED` when the session authenticated too long ago. The module wires the F01 check
 * (`requireStepUp`) when the auth runtime exists; tests and API-key calls use the permissive default.
 */
export type StepUp = {
  require(context: OperationContext): Promise<void>;
};

export class NoStepUp implements StepUp {
  require(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * What F01 provides about MFA (F01.5): removing the factors of a user (BR-F02-28) and finding out
 * whether another organization depends on them.
 */
export type MfaAdmin = {
  /** True when the user enrolled a passkey (BR-F02-05: `webauthn`-only policies). */
  hasPasskey(userId: string): Promise<boolean>;
  resetFactors(userId: string): Promise<void>;
  /** True when the user belongs to another organization with `mfa_required` where `actorUserId` is not Owner. */
  isRequiredElsewhere(input: {
    userId: string;
    exceptOrganizationId: string;
    actorUserId: string;
  }): Promise<boolean>;
};

/**
 * Reads and clears the F01 factor tables: a passkey is an active `is_passwordless` WebAuthn factor
 * (F01 §5.4); a reset deletes every factor and recovery code, clears the `mfa_enabled` cache and
 * ends the user's sessions with `mfa_reset` (BR-F01-44).
 */
export class DatabaseMfaAdmin implements MfaAdmin {
  async hasPasskey(userId: string): Promise<boolean> {
    const rows = await db
      .select({ id: schema.userMfaFactor.id })
      .from(schema.userMfaFactor)
      .where(
        and(
          eq(schema.userMfaFactor.user_account_id, userId),
          eq(schema.userMfaFactor.status, 'active'),
          eq(schema.userMfaFactor.is_passwordless, true),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async resetFactors(userId: string): Promise<void> {
    await db.delete(schema.userMfaFactor).where(eq(schema.userMfaFactor.user_account_id, userId));
    await deleteRecoveryCodes(userId);
    await refreshMfaCache(userId);
    const revoked = await revokeUserSessions(
      userId,
      'mfa_reset',
      { type: 'user', id: null },
      new Date(),
    );
    await recordSecurityEvent({
      type: 'mfa.reset_by_admin',
      severity: 'warning',
      userId,
      actorType: 'system',
      details: { sessions_revoked: revoked },
    });
  }

  async isRequiredElsewhere(input: {
    userId: string;
    exceptOrganizationId: string;
    actorUserId: string;
  }): Promise<boolean> {
    const rows = await db.execute<{ found: boolean }>(sql`
      select exists (
        select 1
          from scope_resolution.memberships_of_user(${input.userId}::uuid) m
          join organization o on o.id = m.organization_id
         where o.mfa_required and o.status <> 'deleted' and m.organization_id <> ${input.exceptOrganizationId}::uuid
           and not exists (
             select 1 from scope_resolution.org_roles_of_user(${input.actorUserId}::uuid) r
              where r.organization_id = m.organization_id and r.role_key = 'owner')
      ) as found`);
    return rows.rows[0]?.found === true;
  }
}

/** F01 SSO discovery (BR-F01-58): the enforced connection covering an email domain, if any. */
export type SsoPolicy = {
  enforcedConnectionFor(
    organizationId: string,
    email: string,
  ): Promise<{ id: string; startUrl: string } | null>;
  /** The SSO connection id (public form) the session was authenticated through, if any. */
  sessionConnectionId?(context: OperationContext): string | null;
};

export class NoSso implements SsoPolicy {
  enforcedConnectionFor(): Promise<null> {
    return Promise.resolve(null);
  }
}

/** The F01 SSO directory (F01.9 provides it) behind the F02 policy port: BR-F01-58, AC-F02-10. */
export class DirectorySsoPolicy implements SsoPolicy {
  constructor(private readonly directory: SsoDirectory) {}

  async enforcedConnectionFor(organizationId: string, email: string) {
    const found = await this.directory.enforcedFor(organizationId, email);
    return found ? { id: found.publicId, startUrl: found.startUrl } : null;
  }

  sessionConnectionId(context: OperationContext): string | null {
    const raw = context.principal.session?.ssoConnectionId;
    return raw ? encodePublicId('sso', raw) : null;
  }
}

export type MemberOptions = {
  mailer?: PlatformMailer;
  stepUp?: StepUp;
  mfa?: MfaAdmin;
  sso?: SsoPolicy;
  /** Where invitation and ownership links point. Default `https://dashboard.invalid`. */
  dashboardBaseUrl?: string;
  /** Default 200 per organization per day (BR-F02-20). */
  invitationsPerDay?: number;
  now?: () => Date;
  /** A BullMQ connection (`createRedis`): when set, this process runs the hourly `members.sweep` job the worker schedules. */
  jobsConnection?: Redis;
};

export const DEFAULT_DASHBOARD_BASE_URL = 'https://dashboard.invalid';
export const INVITATIONS_PER_DAY_MAX = 200;
export const INVITATION_TTL_DAYS = 7;
export const INVITATION_RESEND_MAX = 5;
export const INVITATION_RESEND_MIN_MINUTES = 10;
export const OWNERS_PER_ORG_MAX = 5;
export const OWNERSHIP_TRANSFER_HOURS = 72;
