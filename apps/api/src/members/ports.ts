import type { PlatformMailer } from '@commerce/auth';
import type { Redis } from 'ioredis';
import { db, eq, schema, sql } from '@commerce/db';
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
 * What F01 provides about MFA (F01.5/F01.6 are not built, 91 rule 3): removing the factors of a
 * user (BR-F02-28) and finding out whether another organization depends on them.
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

/** Resets `user_account.mfa_enabled`; the factor tables arrive with F01.5. */
export class DatabaseMfaAdmin implements MfaAdmin {
  /** Factor tables arrive with F01.5; until then nobody has a passkey. */
  hasPasskey(): Promise<boolean> {
    return Promise.resolve(false);
  }

  async resetFactors(userId: string): Promise<void> {
    await db
      .update(schema.userAccount)
      .set({ mfa_enabled: false, mfa_default_factor_id: null })
      .where(eq(schema.userAccount.id, userId));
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
