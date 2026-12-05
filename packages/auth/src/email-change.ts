import { ApiError } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { eq } from 'drizzle-orm';
import { checkEmailRequestLimits } from './abuse.js';
import { invalidatePassword } from './credentials.js';
import { EMAIL_CHANGE_REVERT_TTL_SECONDS, EMAIL_CHANGE_TTL_SECONDS } from './constants.js';
import { normalizeEmail } from './email.js';
import { authError } from './errors.js';
import type { RequestInfo, WithCookies } from './flows.js';
import { sendPasswordResetEmail } from './recovery.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { revokeUserSessions } from './session.js';
import { requireStepUp } from './step-up.js';
import {
  findUsableToken,
  findUserByEmail,
  issueUserToken,
  supersedeTokens,
  useToken,
} from './users.js';

function payloadText(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  return typeof value === 'string' ? value : '';
}

async function loadUser(id: string) {
  const [user] = await db
    .select()
    .from(schema.userAccount)
    .where(eq(schema.userAccount.id, id))
    .limit(1);
  return user;
}

// ---------------------------------------------------------------------------------------------
// me.change_email
// ---------------------------------------------------------------------------------------------

/**
 * F01 §9.4 `me.change_email` (BR-F01-04, BR-F01-05). Needs a recent sign-in (step-up). The new
 * address gets a 24 h confirmation link, the old one a notice with a 7 d revert link. Nothing
 * changes until the link is confirmed. The checks that need SSO enforcement and SCIM ownership
 * (`SSO_REQUIRED`, `PERMISSION_DENIED`) arrive with F01.9 to F01.11.
 */
export async function requestEmailChange(
  runtime: AuthRuntime,
  input: { session: { id: string; userId: string }; newEmail: string },
  request: RequestInfo,
): Promise<{ status: 'confirmation_sent' }> {
  await requireStepUp(runtime, input.session);
  const user = await loadUser(input.session.userId);
  if (!user || user.status === 'deleted') throw authError('SESSION_EXPIRED');

  const newEmail = normalizeEmail(input.newEmail);
  if (newEmail === null) throw new ApiError({ code: 'INVALID_FORMAT', field: 'new_email' });
  if (newEmail === user.email) throw new ApiError({ code: 'INVALID', field: 'new_email' });
  const holder = await findUserByEmail(newEmail);
  if (holder) throw new ApiError({ code: 'UNIQUE', field: 'new_email' });
  await checkEmailRequestLimits(runtime, { ip: request.client.ip, email: newEmail });

  const payload = { old_email: user.email, new_email: newEmail };
  const confirm = await issueUserToken(runtime, {
    userId: user.id,
    purpose: 'email_change',
    ttlSeconds: EMAIL_CHANGE_TTL_SECONDS,
    ip: request.client.ip,
    email: newEmail,
    payload,
    sessionId: input.session.id,
  });
  const revert = await issueUserToken(runtime, {
    userId: user.id,
    purpose: 'email_change_revert',
    ttlSeconds: EMAIL_CHANGE_REVERT_TTL_SECONDS,
    ip: request.client.ip,
    email: user.email,
    payload,
  });
  await runtime.mailer.send({
    template: 'email_change_confirm',
    to: newEmail,
    locale: user.dashboard_language,
    params: {
      confirm_url: `${runtime.dashboardBaseUrl}/confirm-email-change?token=${encodeURIComponent(confirm.token)}`,
      new_email: newEmail,
    },
  });
  await runtime.mailer.send({
    template: 'email_change_notice',
    to: user.email,
    locale: user.dashboard_language,
    params: {
      revert_url: `${runtime.dashboardBaseUrl}/revert-email-change?token=${encodeURIComponent(revert.token)}`,
      new_email: newEmail,
    },
  });
  await recordSecurityEvent({
    type: 'email.change_requested',
    severity: 'warning',
    userId: user.id,
    sessionId: input.session.id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: { new_email_domain: newEmail.split('@')[1] ?? null },
  });
  return { status: 'confirmation_sent' };
}

// ---------------------------------------------------------------------------------------------
// auth.email_change_confirm
// ---------------------------------------------------------------------------------------------

/**
 * F01 §9.2 `auth.email_change_confirm` (BR-F01-04): the link in the new mailbox. Sets and verifies
 * the new address and revokes every session except the one that asked. Social identities stay
 * linked: they belong to the subject, not the address.
 */
export async function confirmEmailChange(
  runtime: AuthRuntime,
  input: { token: string },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true }>> {
  const token = await findUsableToken(runtime, 'email_change', input.token);
  const user = await loadUser(token.user_account_id);
  const oldEmail = payloadText(token.payload, 'old_email');
  const newEmail = token.email;
  if (!user || user.status === 'deleted' || newEmail === null || user.email !== oldEmail) {
    throw authError('TOKEN_INVALID', { field: 'token' });
  }
  const holder = await findUserByEmail(newEmail);
  if (holder && holder.id !== user.id) throw new ApiError({ code: 'UNIQUE', field: 'token' });

  await useToken(runtime, token.id);
  const now = runtime.now();
  await db
    .update(schema.userAccount)
    .set({
      email: newEmail,
      email_verified_at: sql`${now.toISOString()}::timestamptz`,
      ...(user.status === 'pending_verification' ? { status: 'active' } : {}),
    })
    .where(eq(schema.userAccount.id, user.id));
  const revoked = await revokeUserSessions(
    user.id,
    'revoke_all',
    { type: 'user', id: user.id },
    now,
    token.session_id ?? undefined,
  );
  await recordSecurityEvent({
    type: 'email.changed',
    severity: 'warning',
    userId: user.id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: { sessions_revoked: revoked },
  });
  await runtime.events.publish({
    type: 'user.email_changed',
    organizationId: null,
    actor: { type: 'user', id: user.id },
    subject: { type: 'user', id: user.id },
    data: { user_id: user.id, old_email: oldEmail, new_email: newEmail, source: 'user' },
    correlationId: request.requestId,
  });
  return { ok: true, cookies: [] };
}

// ---------------------------------------------------------------------------------------------
// auth.email_change_revert
// ---------------------------------------------------------------------------------------------

/**
 * F01 §9.2 `auth.email_change_revert` (BR-F01-04): the revert link in the old mailbox. Whoever
 * holds it says the change was not theirs, so it is treated as a compromise: the old address is
 * restored (or the pending change cancelled), every session ends, the password stops working, and a
 * reset link goes to the old address.
 */
export async function revertEmailChange(
  runtime: AuthRuntime,
  input: { token: string },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true; next: 'reset_password' }>> {
  const token = await findUsableToken(runtime, 'email_change_revert', input.token);
  const user = await loadUser(token.user_account_id);
  const oldEmail = payloadText(token.payload, 'old_email');
  const newEmail = payloadText(token.payload, 'new_email');
  if (!user || user.status === 'deleted' || (user.email !== newEmail && user.email !== oldEmail)) {
    throw authError('TOKEN_INVALID', { field: 'token' });
  }
  const changed = user.email === newEmail;
  if (changed) {
    const holder = await findUserByEmail(oldEmail);
    if (holder && holder.id !== user.id) throw new ApiError({ code: 'UNIQUE', field: 'token' });
  }

  await useToken(runtime, token.id);
  const now = runtime.now();
  // The pending confirmation link must not work after this.
  await supersedeTokens(runtime, user.id, 'email_change');
  if (changed) {
    await db
      .update(schema.userAccount)
      .set({ email: oldEmail })
      .where(eq(schema.userAccount.id, user.id));
  }
  await invalidatePassword(user.id);
  await revokeUserSessions(user.id, 'revoke_all', { type: 'user', id: user.id }, now);
  await recordSecurityEvent({
    type: 'email.change_reverted',
    severity: 'warning',
    userId: user.id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: { restored: changed },
  });
  await recordSecurityEvent({
    type: 'account.reported_compromised',
    severity: 'critical',
    userId: user.id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: { source: 'email_change_revert' },
  });
  if (changed) {
    await runtime.events.publish({
      type: 'user.email_changed',
      organizationId: null,
      actor: { type: 'user', id: user.id },
      subject: { type: 'user', id: user.id },
      data: { user_id: user.id, old_email: newEmail, new_email: oldEmail, source: 'revert' },
      correlationId: request.requestId,
    });
  }
  await sendPasswordResetEmail(
    runtime,
    { ...user, email: oldEmail },
    oldEmail,
    'recover',
    request.client.ip,
  );
  return { ok: true, next: 'reset_password', cookies: [] };
}
