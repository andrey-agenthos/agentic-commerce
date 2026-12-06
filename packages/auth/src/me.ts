import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { maskIp, invalidatePassword, passwordHistoryOf, storePassword } from './credentials.js';
import { authError, passwordPolicyError } from './errors.js';
import type { RequestInfo } from './flows.js';
import { activeFactorsOf, factorDto, loadUser, type Account } from './mfa.js';
import { mfaDeadline } from './org-access.js';
import { checkPasswordPolicy, verifyPassword } from './password.js';
import { recoveryCodesRemaining } from './recovery-codes.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { revokeUserSessions } from './session.js';
import { requireStepUp } from './step-up.js';
import { findCredential } from './users.js';
import { issueNotMeLink } from './recovery.js';
import { publishUserEvent } from './user-events.js';

// ---------------------------------------------------------------------------------------------
// me.get
// ---------------------------------------------------------------------------------------------

type OrgRow = typeof schema.organization.$inferSelect;

/** What an organization requires of one of its members, for `me.get` and the member overview. */
export function orgRequirement(
  runtime: AuthRuntime,
  org: OrgRow,
  member: { joinedAt: Date },
  user: { mfaEnabled: boolean },
  sso: { id: string; publicId: string } | null,
) {
  const required = org.mfa_required;
  return {
    organization_id: encodePublicId('org', org.id),
    organization_name: org.name,
    mfa_required: required,
    mfa_deadline:
      required && !user.mfaEnabled
        ? mfaDeadline(
            { mfaRequiredSince: org.mfa_required_since, mfaGraceDays: org.mfa_grace_period_days },
            member.joinedAt,
          ).toISOString()
        : null,
    webauthn_only:
      org.mfa_allowed_methods.length === 1 && org.mfa_allowed_methods[0] === 'webauthn',
    sso_required: sso !== null,
    sso_connection_id: sso?.publicId ?? null,
  };
}

/** `me.get`: the signed-in user with every fact the Profile and Security screens show (F01 §9.4). */
export async function getMe(runtime: AuthRuntime, userId: string) {
  const user = await loadUser(userId);
  const identities = await db
    .select({ provider: schema.userIdentity.provider, hash: schema.userIdentity.password_hash })
    .from(schema.userIdentity)
    .where(eq(schema.userIdentity.user_account_id, userId));
  const factors = await activeFactorsOf(userId);
  const hasPassword = identities.some((i) => i.provider === 'credential' && i.hash !== null);
  const loginMethods = [
    ...(hasPassword ? ['password'] : []),
    ...(factors.some((f) => f.is_passwordless) ? ['passkey'] : []),
    ...identities.filter((i) => i.provider !== 'credential').map((i) => i.provider),
    'magic_link',
  ];

  const memberships = await db.execute<{
    organization_id: string;
    status: string;
    joined_at: Date;
  }>(sql`select * from scope_resolution.member_security_of_user(${userId}::uuid)`);
  const active = memberships.rows.filter((m) => m.status === 'active');
  const orgs =
    active.length === 0
      ? []
      : await db
          .select()
          .from(schema.organization)
          .where(
            inArray(
              schema.organization.id,
              active.map((m) => m.organization_id),
            ),
          );
  const enforced = await runtime.sso.enforcedConnectionsFor(userId, user.email);
  const orgRequirements = orgs
    .filter((o) => o.status !== 'deleted')
    .map((org) => {
      const member = active.find((m) => m.organization_id === org.id);
      const sso = enforced.find((e) => e.organizationId === org.id)?.connection ?? null;
      return orgRequirement(
        runtime,
        org,
        { joinedAt: new Date(member?.joined_at ?? runtime.now()) },
        { mfaEnabled: user.mfa_enabled },
        sso,
      );
    });

  return {
    id: encodePublicId('usr', user.id),
    email: user.email,
    email_verified: user.email_verified_at !== null,
    full_name: user.full_name,
    phone: user.phone,
    avatar_url: user.avatar_url,
    locale: user.locale,
    dashboard_language: user.dashboard_language,
    timezone: user.timezone,
    date_format: user.date_format,
    marketing_opt_in: user.marketing_opt_in,
    status: user.status,
    has_password: hasPassword,
    login_methods: loginMethods,
    password_set_at: user.password_set_at?.toISOString() ?? null,
    mfa: {
      enabled: user.mfa_enabled,
      default_factor_id: user.mfa_default_factor_id
        ? encodePublicId('mfa', user.mfa_default_factor_id)
        : null,
      recovery_codes_remaining: user.mfa_enabled ? await recoveryCodesRemaining(userId) : 0,
      factors: factors.map(factorDto),
    },
    org_requirements: orgRequirements,
    managed_by_scim: false,
    must_change_password: user.must_change_password,
    deletion_requested_at: user.deletion_requested_at?.toISOString() ?? null,
    created_at: user.created_at.toISOString(),
    version: user.version,
  };
}

// ---------------------------------------------------------------------------------------------
// me.update_profile
// ---------------------------------------------------------------------------------------------

export type ProfileChange = {
  fullName?: string | undefined;
  phone?: string | null | undefined;
  locale?: string | undefined;
  dashboardLanguage?: string | undefined;
  timezone?: string | undefined;
  dateFormat?: (typeof schema.DATE_FORMATS)[number] | undefined;
  marketingOptIn?: boolean | undefined;
  /** Optimistic lock (BR-F04-41); omitted: the change applies to whatever version is current. */
  expectedVersion?: number | undefined;
};

export async function updateProfile(
  runtime: AuthRuntime,
  userId: string,
  change: ProfileChange,
  request: RequestInfo,
): Promise<void> {
  const user = await loadUser(userId);
  if (change.timezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: change.timezone });
    } catch {
      throw new ApiError({ code: 'INVALID', field: 'timezone' });
    }
  }
  const set: Partial<typeof schema.userAccount.$inferInsert> = {};
  const changed: string[] = [];
  const apply = <K extends keyof typeof set>(key: K, value: (typeof set)[K], name: string) => {
    if (value !== undefined && value !== user[key]) {
      set[key] = value;
      changed.push(name);
    }
  };
  apply('full_name', change.fullName, 'full_name');
  apply('phone', change.phone, 'phone');
  apply('locale', change.locale, 'locale');
  apply('dashboard_language', change.dashboardLanguage, 'dashboard_language');
  apply('timezone', change.timezone, 'timezone');
  apply('date_format', change.dateFormat, 'date_format');
  apply('marketing_opt_in', change.marketingOptIn, 'marketing_opt_in');
  if (changed.length === 0) {
    if (change.expectedVersion !== undefined && change.expectedVersion !== user.version) {
      throw new ApiError({ code: 'CONFLICT', details: { current_version: user.version } });
    }
    return;
  }
  const rows = await db
    .update(schema.userAccount)
    .set({
      ...set,
      version: user.version + 1,
      updated_at: runtime.now(),
      updated_by_type: 'user',
      updated_by_id: userId,
    })
    .where(
      and(
        eq(schema.userAccount.id, userId),
        eq(schema.userAccount.version, change.expectedVersion ?? user.version),
      ),
    )
    .returning({ id: schema.userAccount.id });
  if (rows.length === 0) {
    throw new ApiError({ code: 'CONFLICT', details: { current_version: user.version } });
  }
  await recordSecurityEvent({
    type: 'profile.updated',
    userId,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: userId,
    details: { fields: changed },
  });
  await publishUserEvent(runtime, {
    type: 'user.updated',
    userId,
    request,
    data: { changed_fields: changed },
  });
}

// ---------------------------------------------------------------------------------------------
// Passwords (BR-F01-13/15/20)
// ---------------------------------------------------------------------------------------------

async function checkNewPassword(runtime: AuthRuntime, user: Account, password: string) {
  const reasons = await checkPasswordPolicy({
    password,
    email: user.email,
    fullName: user.full_name,
    history: await passwordHistoryOf(user),
  });
  if (reasons.length > 0) throw passwordPolicyError(reasons);
  const breach = await runtime.breach.check(password);
  if (breach !== 'unknown' && breach.breached) {
    throw authError('PASSWORD_BREACHED', {
      field: 'new_password',
      details: { breach_count: breach.count },
    });
  }
  return breach;
}

async function afterPasswordChange(
  runtime: AuthRuntime,
  user: Account,
  sessionId: string,
  type: 'password.changed' | 'password.set' | 'password.removed',
  breachKnown: boolean,
  request: RequestInfo,
): Promise<void> {
  const now = runtime.now();
  if (breachKnown) {
    await db
      .update(schema.userAccount)
      .set({ password_breach_checked_at: now })
      .where(eq(schema.userAccount.id, user.id));
  }
  // BR-F01-13: every other session ends; this one stays.
  const revoked = await revokeUserSessions(
    user.id,
    'password_changed',
    { type: 'user', id: user.id },
    now,
    sessionId,
  );
  await recordSecurityEvent({
    type,
    severity: 'warning',
    userId: user.id,
    sessionId,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: { sessions_revoked: revoked },
  });
  await publishUserEvent(runtime, {
    type: type === 'password.changed' ? 'user.password_changed' : `user.${type.replace('.', '_')}`,
    userId: user.id,
    request,
    data: { sessions_revoked: revoked },
  });
  await runtime.mailer.send({
    template: 'password_changed',
    to: user.email,
    locale: user.dashboard_language,
    params: {
      changed_at: now.toISOString(),
      user_agent: request.client.userAgent ?? '',
      report_not_me_url: await issueNotMeLink(runtime, user, request.client.ip),
    },
  });
}

/** `me.change_password`: the current password proves it is the owner; without one, a fresh step-up does. */
export async function changePassword(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
  input: { currentPassword?: string | undefined; newPassword: string },
  request: RequestInfo,
): Promise<void> {
  const user = await loadUser(session.userId);
  const credential = await findCredential(user.id);
  if (credential?.password_hash) {
    if (
      input.currentPassword === undefined ||
      !(await verifyPassword(credential.password_hash, input.currentPassword))
    ) {
      throw authError('INVALID_CREDENTIALS', { field: 'current_password' });
    }
  } else {
    await requireStepUp(runtime, session);
  }
  const breach = await checkNewPassword(runtime, user, input.newPassword);
  await storePassword(user, input.newPassword, runtime.now());
  await afterPasswordChange(
    runtime,
    user,
    session.id,
    'password.changed',
    breach !== 'unknown',
    request,
  );
}

/** `me.set_password`: a first password for an account with none (the operation is `stepUp`). */
export async function setPassword(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
  input: { newPassword: string },
  request: RequestInfo,
): Promise<void> {
  const user = await loadUser(session.userId);
  const credential = await findCredential(user.id);
  if (credential?.password_hash) {
    throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'password_exists' } });
  }
  await requireStepUp(runtime, session);
  const breach = await checkNewPassword(runtime, user, input.newPassword);
  await storePassword(user, input.newPassword, runtime.now());
  await afterPasswordChange(
    runtime,
    user,
    session.id,
    'password.set',
    breach !== 'unknown',
    request,
  );
}

/** `me.remove_password` (BR-F01-20): only when a passkey or a linked provider remains to sign in with. */
export async function removePassword(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
  request: RequestInfo,
): Promise<void> {
  const user = await loadUser(session.userId);
  const credential = await findCredential(user.id);
  if (!credential?.password_hash) {
    throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'no_password' } });
  }
  await requireStepUp(runtime, session);
  const factors = await activeFactorsOf(user.id);
  const others = await db
    .select({ id: schema.userIdentity.id })
    .from(schema.userIdentity)
    .where(
      and(
        eq(schema.userIdentity.user_account_id, user.id),
        inArray(schema.userIdentity.provider, ['google', 'github', 'microsoft', 'saml', 'oidc']),
      ),
    )
    .limit(1);
  if (!factors.some((f) => f.is_passwordless) && others.length === 0) {
    throw authError('LAST_LOGIN_METHOD');
  }
  await invalidatePassword(user.id);
  await db
    .update(schema.userAccount)
    .set({ password_set_at: null })
    .where(eq(schema.userAccount.id, user.id));
  await afterPasswordChange(runtime, user, session.id, 'password.removed', false, request);
}

// ---------------------------------------------------------------------------------------------
// Security events
// ---------------------------------------------------------------------------------------------

export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
}

export function decodeCursor(cursor: string): { at: Date; id: string } {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const date = at === undefined ? new Date(NaN) : new Date(at);
  if (Number.isNaN(date.getTime()) || id === undefined || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new ApiError({ code: 'INVALID_CURSOR' });
  }
  return { at: date, id };
}

type EventRow = typeof schema.securityEvent.$inferSelect;

/** Details that may be shown to the user: no raw addresses, no secrets (§9.4). */
export function eventDto(row: EventRow) {
  const details = Object.fromEntries(
    Object.entries(row.details).filter(([key]) => key !== 'geo' && key !== 'ip'),
  );
  return {
    id: row.id,
    type: row.type,
    severity: row.severity,
    outcome: row.outcome,
    occurred_at: row.occurred_at.toISOString(),
    auth_method: row.auth_method,
    ip_masked: row.ip ? maskIp(row.ip) : null,
    country: row.country,
    city: row.city,
    browser: row.user_agent ? row.user_agent.slice(0, 120) : null,
    details,
  };
}

export async function listSecurityEvents(input: {
  userId?: string;
  organizationId?: string;
  first: number;
  after?: string | undefined;
  types?: readonly string[] | undefined;
  since?: Date | undefined;
  until?: Date | undefined;
}) {
  const conditions = [
    input.userId === undefined ? undefined : eq(schema.securityEvent.user_account_id, input.userId),
    input.organizationId === undefined
      ? undefined
      : eq(schema.securityEvent.organization_id, input.organizationId),
    input.types && input.types.length > 0
      ? inArray(schema.securityEvent.type, [...input.types])
      : undefined,
    input.since
      ? sql`${schema.securityEvent.occurred_at} >= ${input.since.toISOString()}::timestamptz`
      : undefined,
    input.until
      ? sql`${schema.securityEvent.occurred_at} < ${input.until.toISOString()}::timestamptz`
      : undefined,
  ];
  if (input.after !== undefined) {
    const cursor = decodeCursor(input.after);
    conditions.push(
      sql`(${schema.securityEvent.occurred_at}, ${schema.securityEvent.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`,
    );
  }
  const rows = await db
    .select()
    .from(schema.securityEvent)
    .where(and(...conditions))
    .orderBy(desc(schema.securityEvent.occurred_at), desc(schema.securityEvent.id))
    .limit(input.first + 1);
  const page = rows.slice(0, input.first);
  const last = page.at(-1);
  return {
    rows: page,
    nextCursor: rows.length > input.first && last ? encodeCursor(last.occurred_at, last.id) : null,
  };
}
