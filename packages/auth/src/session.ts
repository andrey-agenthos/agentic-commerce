import { db, newId, schema } from '@commerce/db';
import { and, asc, count, eq, inArray, ne } from 'drizzle-orm';
import {
  MAX_SESSIONS_PER_USER,
  REMEMBER_DEVICE_OFF_IDLE_MINUTES,
  SESSION_ABSOLUTE_DEFAULT_HOURS,
  SESSION_IDLE_DEFAULT_MINUTES,
  SESSION_UPDATE_AGE_SECONDS,
} from './constants.js';
import { clearCookie, parseCookies, serializeCookie, signCookieValue } from './cookies.js';
import { authError } from './errors.js';
import type { AuthRuntime } from './runtime.js';
import { csrfTokenFor } from './tokens.js';
import { withSessionDraft } from './session-context.js';
import { parseUserAgent } from './user-agent.js';

/** What the gateway knows about the caller's browser. */
export type ClientInfo = {
  ip: string;
  userAgent: string | null;
};

export type StartedSession = {
  sessionId: string;
  expiresAt: Date;
  csrfToken: string;
  /** `Set-Cookie` header values: the session and, when new, the device cookie. */
  cookies: string[];
};

const DEVICE_COOKIE_MAX_AGE = 2 * 365 * 24 * 3600;

/** The `cdid` device id of the request, or a new one (F01 §5.3 `device_id`). */
export function deviceFrom(
  runtime: AuthRuntime,
  cookieHeader: string | undefined,
): { deviceId: string; isNew: boolean } {
  const existing = parseCookies(cookieHeader)[runtime.cookieNames.device];
  if (existing !== undefined && /^[0-9a-f-]{36}$/i.test(existing)) {
    return { deviceId: existing, isNew: false };
  }
  return { deviceId: newId(), isNew: true };
}

export function deviceCookie(runtime: AuthRuntime, deviceId: string): string {
  return serializeCookie(runtime.cookieNames.device, deviceId, {
    maxAge: DEVICE_COOKIE_MAX_AGE,
    secure: runtime.secureCookies,
  });
}

/**
 * Creates an active session for `userId` through Better Auth (06 AU-04) and returns the cookie.
 * The caller has verified who the user is; this only starts the session. Must run in a scope.
 */
export async function startSession(
  runtime: AuthRuntime,
  input: {
    userId: string;
    authMethod: (typeof schema.SESSION_AUTH_METHODS)[number];
    remember: boolean;
    deviceId: string;
    isNewDevice: boolean;
    client: ClientInfo;
    /** Assurance level reached by the sign-in (§5.3): 2 after a second factor or a passkey. */
    aal?: 1 | 2;
    mfaMethod?: (typeof schema.MFA_METHODS)[number];
  },
): Promise<StartedSession> {
  const now = runtime.now();
  const expiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_DEFAULT_HOURS * 3600_000);
  const context = await runtime.auth.$context;
  const session = await withSessionDraft(
    {
      authMethod: input.authMethod,
      deviceId: input.deviceId,
      ip: input.client.ip,
      userAgent: input.client.userAgent?.slice(0, 1024) ?? null,
      remember: input.remember,
      idleTimeoutMinutes: input.remember
        ? SESSION_IDLE_DEFAULT_MINUTES
        : REMEMBER_DEVICE_OFF_IDLE_MINUTES,
      expiresAt,
    },
    () => context.internalAdapter.createSession(input.userId, !input.remember),
  );

  const agent = parseUserAgent(input.client.userAgent);
  const place = runtime.geo.lookup(input.client.ip);
  const aal = input.aal ?? 1;
  await db
    .update(schema.userSession)
    .set({
      aal,
      mfa_method: aal === 2 ? (input.mfaMethod ?? null) : null,
      mfa_verified_at: aal === 2 ? now : null,
      ua_browser: agent.browser,
      ua_os: agent.os,
      ua_device_type: agent.deviceType,
      last_country: place.country,
      last_city: place.city,
    })
    .where(eq(schema.userSession.id, session.id));

  await evictBeyondLimit(input.userId);
  await db
    .update(schema.userAccount)
    .set({ last_login_at: now, last_login_ip: input.client.ip, last_active_at: now })
    .where(eq(schema.userAccount.id, input.userId));

  const cookies = [
    serializeCookie(runtime.cookieNames.session, signCookieValue(session.token, runtime.secret), {
      ...(input.remember
        ? { maxAge: Math.floor((expiresAt.getTime() - now.getTime()) / 1000) }
        : {}),
      secure: runtime.secureCookies,
    }),
  ];
  if (input.isNewDevice) cookies.push(deviceCookie(runtime, input.deviceId));
  return {
    sessionId: session.id,
    expiresAt,
    csrfToken: csrfTokenFor(session.token, runtime.secret),
    cookies,
  };
}

/** BR-F01-45: at most 50 active sessions; the least recently active ones end with `evicted`. */
async function evictBeyondLimit(userId: string): Promise<void> {
  const active = and(
    eq(schema.userSession.user_account_id, userId),
    eq(schema.userSession.status, 'active'),
  );
  const [row] = await db.select({ n: count() }).from(schema.userSession).where(active);
  const excess = (row?.n ?? 0) - MAX_SESSIONS_PER_USER;
  if (excess <= 0) return;
  const oldest = await db
    .select({ id: schema.userSession.id })
    .from(schema.userSession)
    .where(active)
    .orderBy(asc(schema.userSession.last_active_at))
    .limit(excess);
  for (const { id } of oldest) {
    await revokeSession(id, 'evicted', { type: 'system', id: null }, new Date());
  }
}

export async function revokeSession(
  sessionId: string,
  reason: (typeof schema.SESSION_REVOKED_REASONS)[number],
  by: { type: 'user' | 'system'; id: string | null },
  now: Date,
): Promise<void> {
  await db
    .update(schema.userSession)
    .set({
      status: 'revoked',
      revoked_at: now,
      revoked_reason: reason,
      revoked_by_type: by.type,
      revoked_by_id: by.id,
    })
    .where(and(eq(schema.userSession.id, sessionId), eq(schema.userSession.status, 'active')));
}

/**
 * Ends every live session of a user (a password reset, an email change, a compromise report), except
 * `exceptSessionId`. Returns how many ended.
 */
export async function revokeUserSessions(
  userId: string,
  reason: schema.SessionRevokedReason,
  by: { type: 'user' | 'system'; id: string | null },
  now: Date,
  exceptSessionId?: string,
): Promise<number> {
  const rows = await db
    .update(schema.userSession)
    .set({
      status: 'revoked',
      revoked_at: now,
      revoked_reason: reason,
      revoked_by_type: by.type,
      revoked_by_id: by.id,
    })
    .where(
      and(
        eq(schema.userSession.user_account_id, userId),
        inArray(schema.userSession.status, ['active', 'mfa_pending']),
        exceptSessionId === undefined ? undefined : ne(schema.userSession.id, exceptSessionId),
      ),
    )
    .returning({ id: schema.userSession.id });
  return rows.length;
}

export type ValidSession = {
  sessionId: string;
  userId: string;
  token: string;
  csrfToken: string;
  authMethod: (typeof schema.SESSION_AUTH_METHODS)[number];
  aal: number;
  mfaMethod: (typeof schema.MFA_METHODS)[number] | null;
  /** Raw `sso_connection.id` the session signed in through, if any. */
  ssoConnectionId: string | null;
  authenticatedAt: Date;
  reauthenticatedAt: Date | null;
  userStatus: schema.UserStatus;
  emailVerified: boolean;
  /** §8.4: until the password is changed, only the change-password operations work. */
  mustChangePassword: boolean;
};

/**
 * F01 §8.2 for the API gateway: finds the session of a request cookie and applies BR-F01-40.
 * Returns null when there is no session cookie at all (the caller answers UNAUTHENTICATED) and
 * throws SESSION_EXPIRED for a cookie that no longer opens a valid session. Runs in a scope.
 */
export async function validateSession(
  runtime: AuthRuntime,
  cookieHeader: string | undefined,
  client: ClientInfo,
): Promise<ValidSession | null> {
  if (parseCookies(cookieHeader)[runtime.cookieNames.session] === undefined) return null;
  const found = await runtime.auth.api.getSession({
    headers: new Headers({ cookie: cookieHeader ?? '' }),
  });
  if (!found) throw authError('SESSION_EXPIRED');

  const [row] = await db
    .select({
      session: schema.userSession,
      userStatus: schema.userAccount.status,
      emailVerifiedAt: schema.userAccount.email_verified_at,
      mustChangePassword: schema.userAccount.must_change_password,
    })
    .from(schema.userSession)
    .innerJoin(schema.userAccount, eq(schema.userAccount.id, schema.userSession.user_account_id))
    .where(eq(schema.userSession.id, found.session.id));
  if (!row || row.session.status !== 'active') throw authError('SESSION_EXPIRED');

  const { session } = row;
  const now = runtime.now();
  const idleEnd = session.last_refreshed_at.getTime() + session.idle_timeout_minutes * 60_000;
  if (now >= session.expires_at || now.getTime() >= idleEnd) {
    await db
      .update(schema.userSession)
      .set({ status: 'expired' })
      .where(eq(schema.userSession.id, session.id));
    throw authError('SESSION_EXPIRED');
  }
  if (row.userStatus !== 'active' && row.userStatus !== 'pending_verification') {
    await revokeSession(session.id, 'account_disabled', { type: 'system', id: null }, now);
    throw authError('SESSION_EXPIRED');
  }
  if (now.getTime() - session.last_refreshed_at.getTime() >= SESSION_UPDATE_AGE_SECONDS * 1000) {
    await db
      .update(schema.userSession)
      .set({ last_refreshed_at: now, last_active_at: now, last_ip: client.ip })
      .where(eq(schema.userSession.id, session.id));
  }

  return {
    sessionId: session.id,
    userId: session.user_account_id,
    token: session.token,
    csrfToken: csrfTokenFor(session.token, runtime.secret),
    authMethod: session.auth_method,
    aal: session.aal,
    mfaMethod: session.mfa_method,
    ssoConnectionId: session.sso_connection_id,
    authenticatedAt: session.authenticated_at,
    reauthenticatedAt: session.reauthenticated_at,
    userStatus: row.userStatus,
    emailVerified: row.emailVerifiedAt !== null,
    mustChangePassword: row.mustChangePassword,
  };
}

export function clearSessionCookie(runtime: AuthRuntime): string {
  return clearCookie(runtime.cookieNames.session, { secure: runtime.secureCookies });
}
