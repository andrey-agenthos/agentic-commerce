import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import { and, desc, eq, gte, inArray, or } from 'drizzle-orm';
import { maskIp } from './credentials.js';
import type { RequestInfo } from './flows.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { revokeSession, revokeUserSessions } from './session.js';
import { publishUserEvent } from './user-events.js';

/** Sessions that ended stay in the list for 30 days (F01 §9.4 `me.sessions.list`). */
const ENDED_VISIBLE_DAYS = 30;

type SessionRow = typeof schema.userSession.$inferSelect;

/** A session as the API shows it (`SessionSchema`): the address is masked, the token never leaves. */
export function sessionDto(runtime: AuthRuntime, row: SessionRow, currentSessionId: string | null) {
  const now = runtime.now().getTime();
  const idleEnd = row.last_refreshed_at.getTime() + row.idle_timeout_minutes * 60_000;
  const lapsed = row.status === 'active' && (now >= row.expires_at.getTime() || now >= idleEnd);
  const status = lapsed ? 'expired' : row.status;
  return {
    id: encodePublicId('ses', row.id),
    current: row.id === currentSessionId,
    status,
    device_name: row.device_name,
    browser: row.ua_browser,
    os: row.ua_os,
    device_type: row.ua_device_type,
    ip_masked: maskIp(row.last_ip),
    country: row.last_country,
    city: row.last_city,
    auth_method: row.auth_method,
    aal: row.aal,
    created_at: row.created_at.toISOString(),
    last_active_at: row.last_active_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
    ended_at: row.revoked_at?.toISOString() ?? (lapsed ? row.expires_at.toISOString() : null),
    revoked_reason: row.revoked_reason,
  };
}

/** `me.sessions.list`: active sessions and those that ended in the last 30 days, newest activity first. */
export async function listSessions(runtime: AuthRuntime, userId: string, currentSessionId: string) {
  const since = new Date(runtime.now().getTime() - ENDED_VISIBLE_DAYS * 86_400_000);
  const rows = await db
    .select()
    .from(schema.userSession)
    .where(
      and(
        eq(schema.userSession.user_account_id, userId),
        or(
          eq(schema.userSession.status, 'active'),
          and(
            inArray(schema.userSession.status, ['revoked', 'expired']),
            gte(schema.userSession.updated_at, since),
          ),
        ),
      ),
    )
    .orderBy(desc(schema.userSession.last_active_at))
    .limit(200);
  return rows.map((row) => sessionDto(runtime, row, currentSessionId));
}

async function ownSession(userId: string, sessionId: string): Promise<SessionRow> {
  const [row] = await db
    .select()
    .from(schema.userSession)
    .where(
      and(eq(schema.userSession.id, sessionId), eq(schema.userSession.user_account_id, userId)),
    )
    .limit(1);
  // Somebody else's session is not found, never forbidden: ids are not probed (§9.4).
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return row;
}

export async function renameSession(
  runtime: AuthRuntime,
  input: { userId: string; sessionId: string; currentSessionId: string; deviceName: string },
) {
  await ownSession(input.userId, input.sessionId);
  const [row] = await db
    .update(schema.userSession)
    .set({ device_name: input.deviceName })
    .where(eq(schema.userSession.id, input.sessionId))
    .returning();
  if (!row) throw new ApiError({ code: 'NOT_FOUND' });
  return sessionDto(runtime, row, input.currentSessionId);
}

/** `me.sessions.revoke`: ends one session; the next request with its cookie fails (BR-F01-41). */
export async function revokeOwnSession(
  runtime: AuthRuntime,
  input: { userId: string; sessionId: string; currentSessionId: string },
  request: RequestInfo,
): Promise<void> {
  const row = await ownSession(input.userId, input.sessionId);
  if (row.status !== 'active') return;
  const now = runtime.now();
  await revokeSession(row.id, 'user_revoked', { type: 'user', id: input.userId }, now);
  await recordSecurityEvent({
    type: 'session.revoked',
    userId: input.userId,
    sessionId: row.id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: input.userId,
    details: {
      session_id: encodePublicId('ses', row.id),
      was_current: row.id === input.currentSessionId,
    },
  });
  await publishUserEvent(runtime, {
    type: 'user.session_revoked',
    userId: input.userId,
    request,
    data: { session_id: encodePublicId('ses', row.id), reason: 'user_revoked' },
  });
}

/**
 * `me.sessions.revoke_all` (BR-F01-41): every session ends; the current one only when asked. The
 * user gets an email either way, because it is the answer to a stolen session.
 */
export async function revokeAllSessions(
  runtime: AuthRuntime,
  input: {
    userId: string;
    email: string;
    locale: string;
    currentSessionId: string;
    includeCurrent: boolean;
  },
  request: RequestInfo,
): Promise<number> {
  const count = await revokeUserSessions(
    input.userId,
    'revoke_all',
    { type: 'user', id: input.userId },
    runtime.now(),
    input.includeCurrent ? undefined : input.currentSessionId,
  );
  await recordSecurityEvent({
    type: 'session.revoked_all',
    severity: 'warning',
    userId: input.userId,
    sessionId: input.currentSessionId,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: input.userId,
    details: { revoked_count: count, include_current: input.includeCurrent },
  });
  await publishUserEvent(runtime, {
    type: 'user.sessions_revoked',
    userId: input.userId,
    request,
    data: { revoked_count: count, include_current: input.includeCurrent },
  });
  await runtime.mailer.send({
    template: 'sessions_revoked_everywhere',
    to: input.email,
    locale: input.locale,
    params: { revoked_count: String(count), user_agent: request.client.userAgent ?? '' },
  });
  return count;
}
