import { db, schema, sql } from '@commerce/db';
import { eq } from 'drizzle-orm';
import { ACCOUNT_UNLOCK_TTL_SECONDS } from './constants.js';
import { consumeUserToken, issueUserToken } from './users.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import type { RequestInfo, WithCookies } from './flows.js';

/** BR-F01-22 / F01 §8.3: minutes of lockout after `failures` consecutive primary failures. */
export function lockMinutesFor(failures: number): number {
  if (failures >= 20) return 24 * 60;
  if (failures >= 15) return 30;
  if (failures >= 10) return 5;
  if (failures >= 5) return 1;
  return 0;
}

/** Failure counts at which the account owner gets an unlock email (F01 §8.3). */
const UNLOCK_EMAIL_AT = new Set([5, 15, 20]);

type Account = typeof schema.userAccount.$inferSelect;

/**
 * F01 §8.3 `on_primary_failure`. Counts the failure atomically, locks the account from the 5th
 * consecutive failure on (every further failure renews the lock for its tier, so the pause cannot
 * be outwaited cheaply), and emails an unlock link at 5, 15 and 20. The caller writes `login.failed`.
 */
export async function onPrimaryFailure(
  runtime: AuthRuntime,
  user: Account,
  request: RequestInfo,
): Promise<void> {
  const [row] = await db
    .update(schema.userAccount)
    .set({ failed_login_count: sql`${schema.userAccount.failed_login_count} + 1` })
    .where(eq(schema.userAccount.id, user.id))
    .returning({ failures: schema.userAccount.failed_login_count });
  const failures = row?.failures ?? user.failed_login_count + 1;
  const minutes = lockMinutesFor(failures);
  const now = runtime.now();

  if (minutes > 0) {
    const lockedUntil = new Date(now.getTime() + minutes * 60_000);
    await db
      .update(schema.userAccount)
      .set({ locked_until: lockedUntil })
      .where(eq(schema.userAccount.id, user.id));
    await recordSecurityEvent({
      type: 'login.locked',
      severity: 'warning',
      userId: user.id,
      authMethod: 'password',
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      actorType: 'system',
      details: { failures, minutes },
    });
    await runtime.events.publish({
      type: 'user.locked',
      organizationId: null,
      actor: { type: 'system', id: null },
      subject: { type: 'user', id: user.id },
      data: { user_id: user.id, locked_until: lockedUntil.toISOString(), reason: 'failed_logins' },
      correlationId: request.requestId,
    });
    if (UNLOCK_EMAIL_AT.has(failures)) {
      const { token } = await issueUserToken(runtime, {
        userId: user.id,
        purpose: 'account_unlock',
        ttlSeconds: ACCOUNT_UNLOCK_TTL_SECONDS,
        ip: request.client.ip,
        email: user.email,
      });
      await runtime.mailer.send({
        template: 'account_locked',
        to: user.email,
        locale: user.dashboard_language,
        params: {
          unlock_url: `${runtime.dashboardBaseUrl}/unlock?token=${encodeURIComponent(token)}`,
          reset_password_url: `${runtime.dashboardBaseUrl}/forgot-password`,
          locked_minutes: String(minutes),
        },
      });
    }
  }

  // `user.sign_in_failed` is throttled to one event per user per minute (F01 §8.3).
  const fresh = await runtime.abuse.consume(`auth:failed-event:${user.id}`, 60, 1);
  if (fresh.allowed) {
    await runtime.events.publish({
      type: 'user.sign_in_failed',
      organizationId: null,
      actor: { type: 'user', id: user.id },
      subject: { type: 'user', id: user.id },
      data: { user_id: user.id, failure_code: 'INVALID_CREDENTIALS', auth_method: 'password' },
      correlationId: request.requestId,
    });
  }
}

/** `reset_failures`: a success, a reset or an unlock ends the streak and the lock. */
export async function clearLockout(userId: string): Promise<void> {
  await db
    .update(schema.userAccount)
    .set({ failed_login_count: 0, locked_until: null })
    .where(eq(schema.userAccount.id, userId));
}

/** F01 §9.2 `auth.unlock`: the emailed link clears the lockout at once. */
export async function unlockAccount(
  runtime: AuthRuntime,
  input: { token: string },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true }>> {
  const token = await consumeUserToken(runtime, 'account_unlock', input.token);
  await clearLockout(token.user_account_id);
  await recordSecurityEvent({
    type: 'login.unlocked',
    userId: token.user_account_id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: token.user_account_id,
    details: { via: 'unlock_link' },
  });
  await runtime.events.publish({
    type: 'user.unlocked',
    organizationId: null,
    actor: { type: 'user', id: token.user_account_id },
    subject: { type: 'user', id: token.user_account_id },
    data: { user_id: token.user_account_id, reason: 'unlock_link' },
    correlationId: request.requestId,
  });
  return { ok: true, cookies: [] };
}
