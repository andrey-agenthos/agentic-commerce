import { ApiError } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { eq } from 'drizzle-orm';
import { checkEmailRequestLimits, requireChallengeWhenFlagged } from './abuse.js';
import { passwordHistoryOf, storePassword } from './credentials.js';
import { PASSWORD_RESET_TTL_SECONDS, REPORT_NOT_ME_TTL_SECONDS } from './constants.js';
import { normalizeEmail } from './email.js';
import { authError, passwordPolicyError } from './errors.js';
import type { RequestInfo, WithCookies } from './flows.js';
import { checkPasswordPolicy } from './password.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { revokeUserSessions } from './session.js';
import {
  consumeUserToken,
  findCredential,
  findUsableToken,
  findUserByEmail,
  issueUserToken,
  useToken,
} from './users.js';

type Account = typeof schema.userAccount.$inferSelect;

/** What `status_reason` says when the user reported "This wasn't me" (§9.2 `auth.report_not_me`). */
export const REPORTED_BY_USER = 'locked_by_user_report';

/** A reset link may go to active and unverified accounts, and to one its owner locked by report. */
function canReset(user: Account): boolean {
  return (
    user.status === 'active' ||
    user.status === 'pending_verification' ||
    (user.status === 'disabled' && user.status_reason === REPORTED_BY_USER)
  );
}

/** The link of the "This wasn't me" button in password and email-change emails. */
export async function issueNotMeLink(
  runtime: AuthRuntime,
  user: Account,
  ip: string,
): Promise<string> {
  const { token } = await issueUserToken(runtime, {
    userId: user.id,
    purpose: 'report_not_me',
    ttlSeconds: REPORT_NOT_ME_TTL_SECONDS,
    ip,
  });
  return `${runtime.dashboardBaseUrl}/report-not-me?token=${encodeURIComponent(token)}`;
}

/** Issues a reset token and mails it. `mode` tells the template which wording to use. */
export async function sendPasswordResetEmail(
  runtime: AuthRuntime,
  user: Account,
  to: string,
  mode: 'reset' | 'set' | 'recover',
  ip: string,
): Promise<void> {
  const { token } = await issueUserToken(runtime, {
    userId: user.id,
    purpose: 'password_reset',
    ttlSeconds: PASSWORD_RESET_TTL_SECONDS,
    ip,
    email: to,
  });
  await runtime.mailer.send({
    template: 'password_reset',
    to,
    locale: user.dashboard_language,
    params: {
      reset_url: `${runtime.dashboardBaseUrl}/reset-password?token=${encodeURIComponent(token)}`,
      mode,
    },
  });
}

// ---------------------------------------------------------------------------------------------
// auth.password_reset_request
// ---------------------------------------------------------------------------------------------

/**
 * F01 §9.2 `auth.password_reset_request` (BR-F01-14). Always the same answer. An account with a
 * password gets a reset link, one without ("Set a password", BR-F01-15) a link worded for that.
 */
export async function requestPasswordReset(
  runtime: AuthRuntime,
  input: { email: string; captchaToken?: string | undefined },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true }>> {
  const ip = request.client.ip;
  await checkEmailRequestLimits(runtime, { ip, email: input.email });
  await requireChallengeWhenFlagged(runtime, { ip, captchaToken: input.captchaToken });

  const email = normalizeEmail(input.email);
  const user = email === null ? undefined : await findUserByEmail(email);
  if (email !== null && user && canReset(user)) {
    const credential = await findCredential(user.id);
    const mode =
      user.status === 'disabled' ? 'recover' : credential?.password_hash ? 'reset' : 'set';
    await sendPasswordResetEmail(runtime, user, email, mode, ip);
    await recordSecurityEvent({
      type: 'password.reset_requested',
      severity: 'warning',
      userId: user.id,
      ip,
      userAgent: request.client.userAgent,
      actorId: user.id,
    });
  }
  return { ok: true, cookies: [] };
}

// ---------------------------------------------------------------------------------------------
// auth.password_reset_complete
// ---------------------------------------------------------------------------------------------

/**
 * F01 §9.2 `auth.password_reset_complete` (BR-F01-14). Checks the new password first, so a weak
 * one does not use the link up. Then: new password, lockout cleared, every session revoked, an
 * account locked by "This wasn't me" active again, and an email with a "This wasn't me" link. The
 * user is not signed in, and MFA stays required at the next sign-in.
 */
export async function completePasswordReset(
  runtime: AuthRuntime,
  input: { token: string; newPassword: string },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true }>> {
  const token = await findUsableToken(runtime, 'password_reset', input.token);
  const [user] = await db
    .select()
    .from(schema.userAccount)
    .where(eq(schema.userAccount.id, token.user_account_id))
    .limit(1);
  if (!user || !canReset(user)) throw authError('TOKEN_INVALID', { field: 'token' });

  const reasons = await checkPasswordPolicy({
    password: input.newPassword,
    email: user.email,
    fullName: user.full_name,
    history: await passwordHistoryOf(user),
  });
  if (reasons.length > 0) throw passwordPolicyError(reasons);
  const breach = await runtime.breach.check(input.newPassword);
  if (breach !== 'unknown' && breach.breached) {
    throw authError('PASSWORD_BREACHED', {
      field: 'password',
      details: { breach_count: breach.count },
    });
  }

  await useToken(runtime, token.id);
  const now = runtime.now();
  await storePassword(user, input.newPassword, now);
  await db
    .update(schema.userAccount)
    .set({
      password_breach_checked_at: breach === 'unknown' ? null : now,
      // The reset proves the mailbox: it also verifies an unverified account and ends a report lock.
      ...(user.status === 'active'
        ? {}
        : { status: 'active', status_reason: null, disabled_at: null }),
      ...(user.email_verified_at === null
        ? { email_verified_at: sql`${now.toISOString()}::timestamptz` }
        : {}),
    })
    .where(eq(schema.userAccount.id, user.id));
  const revoked = await revokeUserSessions(
    user.id,
    'password_changed',
    { type: 'user', id: user.id },
    now,
  );
  await recordSecurityEvent({
    type: 'password.reset',
    severity: 'warning',
    userId: user.id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: { sessions_revoked: revoked },
  });
  await runtime.events.publish({
    type: 'user.password_reset',
    organizationId: null,
    actor: { type: 'user', id: user.id },
    subject: { type: 'user', id: user.id },
    data: { user_id: user.id, sessions_revoked: revoked },
    correlationId: request.requestId,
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
  return { ok: true, cookies: [] };
}

// ---------------------------------------------------------------------------------------------
// auth.report_not_me
// ---------------------------------------------------------------------------------------------

/**
 * Locks an account on the owner's word: every session ends, the account is `disabled` with
 * `locked_by_user_report`, and a reset link goes to its email, which restores it. Used by the
 * "This wasn't me" button (`auth.report_not_me`) and by a reverted email change.
 */
export async function lockAsCompromised(
  runtime: AuthRuntime,
  user: Account,
  request: RequestInfo,
  source: 'report_not_me' | 'email_change_revert',
): Promise<void> {
  const now = runtime.now();
  if (user.status === 'disabled' && user.status_reason !== REPORTED_BY_USER) return;
  await db
    .update(schema.userAccount)
    .set({ status: 'disabled', status_reason: REPORTED_BY_USER, disabled_at: now })
    .where(eq(schema.userAccount.id, user.id));
  await revokeUserSessions(user.id, 'account_disabled', { type: 'user', id: user.id }, now);
  await recordSecurityEvent({
    type: 'account.reported_compromised',
    severity: 'critical',
    userId: user.id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: { source },
  });
  await runtime.events.publish({
    type: 'user.locked',
    organizationId: null,
    actor: { type: 'user', id: user.id },
    subject: { type: 'user', id: user.id },
    data: { user_id: user.id, reason: REPORTED_BY_USER },
    correlationId: request.requestId,
  });
  await sendPasswordResetEmail(runtime, user, user.email, 'recover', request.client.ip);
}

/** F01 §9.2 `auth.report_not_me`: the "This wasn't me" link of a password, email-change or sign-in email. */
export async function reportNotMe(
  runtime: AuthRuntime,
  input: { token: string },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true; next: 'reset_password' }>> {
  const token = await consumeUserToken(runtime, 'report_not_me', input.token);
  const [user] = await db
    .select()
    .from(schema.userAccount)
    .where(eq(schema.userAccount.id, token.user_account_id))
    .limit(1);
  if (!user || user.status === 'deleted') throw new ApiError({ code: 'NOT_FOUND' });
  await lockAsCompromised(runtime, user, request, 'report_not_me');
  return { ok: true, next: 'reset_password', cookies: [] };
}
