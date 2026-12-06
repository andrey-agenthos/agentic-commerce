import { createHash, randomInt } from 'node:crypto';
import { db, schema } from '@commerce/db';
import { and, desc, eq, gt, or, sql } from 'drizzle-orm';
import {
  EMAIL_OTP_TTL_SECONDS,
  IMPOSSIBLE_TRAVEL_KMH,
  MFA_PENDING_TTL_SECONDS,
  SESSION_RETENTION_AFTER_END_DAYS,
  SUSPICIOUS_COUNTRY_WINDOW_DAYS,
} from './constants.js';
import { maskIp } from './credentials.js';
import type { RequestInfo, WithCookies } from './flows.js';
import { activeFactorsOf, factorSummaries, type Account } from './mfa.js';
import { encodePublicId } from '@commerce/contracts';
import { recoveryCodesRemaining } from './recovery-codes.js';
import { issueNotMeLink } from './recovery.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { deviceCookie, startSession, type StartedSession } from './session.js';
import { parseUserAgent } from './user-agent.js';
import { issueUserToken } from './users.js';
import { publishUserEvent } from './user-events.js';

// F01 §8.1 `establish_session` and §8.6 risk assessment (BR-F01-46, BR-F01-47).

export type Risk = {
  newDevice: boolean;
  firstLoginAfterSignup: boolean;
  suspicious: boolean;
  reason: 'impossible_travel' | 'new_country_bad_ip' | null;
};

const EARTH_RADIUS_KM = 6371;

export function haversineKm(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** §8.6. Runs before the new session row exists, so the device and the last sign-in are the previous ones. */
export async function assessRisk(
  runtime: AuthRuntime,
  userId: string,
  deviceId: string,
  ip: string,
): Promise<Risk> {
  const now = runtime.now();
  const geo = runtime.geo.lookup(ip);
  const retention = new Date(now.getTime() - SESSION_RETENTION_AFTER_END_DAYS * 86_400_000);
  const [known] = await db
    .select({ id: schema.userSession.id })
    .from(schema.userSession)
    .where(
      and(
        eq(schema.userSession.user_account_id, userId),
        eq(schema.userSession.device_id, deviceId),
        or(
          eq(schema.userSession.status, 'active'),
          gt(
            sql`coalesce(${schema.userSession.revoked_at}, ${schema.userSession.expires_at})`,
            retention,
          ),
        ),
      ),
    )
    .limit(1);
  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(schema.userSession)
    .where(eq(schema.userSession.user_account_id, userId));

  const since = new Date(now.getTime() - SUSPICIOUS_COUNTRY_WINDOW_DAYS * 86_400_000);
  const countries = await db
    .selectDistinct({ country: schema.userSession.last_country })
    .from(schema.userSession)
    .where(
      and(eq(schema.userSession.user_account_id, userId), gt(schema.userSession.created_at, since)),
    );
  const known90 = countries.flatMap((row) => (row.country ? [row.country] : []));
  const newCountry = geo.country !== null && known90.length > 0 && !known90.includes(geo.country);

  const [last] = await db
    .select({ at: schema.securityEvent.occurred_at, details: schema.securityEvent.details })
    .from(schema.securityEvent)
    .where(
      and(
        eq(schema.securityEvent.user_account_id, userId),
        eq(schema.securityEvent.type, 'login.succeeded'),
      ),
    )
    .orderBy(desc(schema.securityEvent.occurred_at))
    .limit(1);
  let impossible = false;
  const lastGeo = last?.details['geo'] as { lat?: number; lon?: number } | undefined;
  if (
    last &&
    geo.latitude !== null &&
    geo.longitude !== null &&
    typeof lastGeo?.lat === 'number' &&
    typeof lastGeo.lon === 'number'
  ) {
    const km = haversineKm(
      { lat: lastGeo.lat, lon: lastGeo.lon },
      { lat: geo.latitude, lon: geo.longitude },
    );
    const hours = Math.max((now.getTime() - last.at.getTime()) / 3_600_000, 1 / 60);
    impossible = km / hours > IMPOSSIBLE_TRAVEL_KMH;
  }
  const badIp = runtime.geo.poorReputation(ip);
  const suspicious = impossible || (newCountry && badIp);
  return {
    newDevice: known === undefined,
    firstLoginAfterSignup: total === 0,
    suspicious,
    reason: impossible ? 'impossible_travel' : suspicious ? 'new_country_bad_ip' : null,
  };
}

export type SignedInResult = WithCookies<{
  status: 'signed_in' | 'password_change_required';
  sessionId: string;
  sessionExpiresAt: Date;
  csrfToken: string;
  returnTo?: string | undefined;
  /** Set when the sign-in finished a recovery code. */
  recoveryCodesRemaining?: number | undefined;
}>;

export type MfaRequiredResult = WithCookies<{
  status: 'mfa_required';
  mfaToken: string;
  mfaTokenExpiresAt: Date;
  factors: ReturnType<typeof factorSummaries>;
  defaultFactorId: string | null;
  recoveryCodeAvailable: boolean;
  challenge: 'factor' | 'email_code';
}>;

export type SignInResult = SignedInResult | MfaRequiredResult;

/** What an `mfa_pending` token remembers of the primary sign-in (§8.1). */
export type PendingSignIn = {
  method: schema.SessionAuthMethod;
  remember: boolean;
  deviceId: string;
  isNewDevice: boolean;
  returnTo?: string | undefined;
  passwordChangeRequired: boolean;
  risk: Risk;
  challenge: 'factor' | 'email_code';
  /** SHA-256 of the mailed or texted 6-digit code. */
  codeHash?: string;
};

export function hashCode(userId: string, code: string): string {
  return createHash('sha256').update(`${userId}:${code}`).digest('hex');
}

export function newSixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * Finishes a sign-in whose proof is complete: starts the session through Better Auth, records the
 * event and, on a device the account has not used in 180 days, mails the owner (BR-F01-46).
 */
export async function completeSignIn(
  runtime: AuthRuntime,
  input: {
    user: Account;
    method: schema.SessionAuthMethod;
    remember: boolean;
    device: { deviceId: string; isNew: boolean };
    request: RequestInfo;
    risk: Risk;
    aal: 1 | 2;
    mfaMethod?: (typeof schema.MFA_METHODS)[number];
    passwordChangeRequired: boolean;
    returnTo?: string | undefined;
  },
): Promise<SignedInResult> {
  const { user, request, risk } = input;
  const started: StartedSession = await startSession(runtime, {
    userId: user.id,
    authMethod: input.method,
    remember: input.remember,
    deviceId: input.device.deviceId,
    isNewDevice: input.device.isNew,
    client: request.client,
    aal: input.aal,
    ...(input.mfaMethod ? { mfaMethod: input.mfaMethod } : {}),
  });
  const geo = runtime.geo.lookup(request.client.ip);
  await recordSecurityEvent({
    type: 'login.succeeded',
    userId: user.id,
    sessionId: started.sessionId,
    authMethod: input.method,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    deviceId: input.device.deviceId,
    actorId: user.id,
    details: {
      aal: input.aal,
      ...(geo.latitude !== null && geo.longitude !== null
        ? { geo: { lat: geo.latitude, lon: geo.longitude, country: geo.country } }
        : {}),
    },
  });
  await publishUserEvent(runtime, {
    type: 'user.signed_in',
    userId: user.id,
    perOrg: true,
    request,
    data: {
      session_id: encodePublicId('ses', started.sessionId),
      auth_method: input.method,
      aal: input.aal,
      new_device: risk.newDevice && !risk.firstLoginAfterSignup,
      country: geo.country,
    },
  });
  if (risk.newDevice && !risk.firstLoginAfterSignup) {
    const agent = parseUserAgent(request.client.userAgent);
    await recordSecurityEvent({
      type: 'login.new_device',
      severity: 'warning',
      userId: user.id,
      sessionId: started.sessionId,
      authMethod: input.method,
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      deviceId: input.device.deviceId,
      actorId: user.id,
    });
    await publishUserEvent(runtime, {
      type: 'user.new_device_sign_in',
      userId: user.id,
      request,
      data: {
        session_id: encodePublicId('ses', started.sessionId),
        browser: agent.browser,
        os: agent.os,
        country: geo.country,
        city: geo.city,
      },
    });
    await runtime.mailer.send({
      template: 'new_device_sign_in',
      to: user.email,
      locale: user.dashboard_language,
      params: {
        browser: agent.browser ?? '',
        os: agent.os ?? '',
        location: [geo.city, geo.country].filter(Boolean).join(', '),
        signed_in_at: runtime.now().toISOString(),
        ip_masked: maskIp(request.client.ip),
        not_me_url: await issueNotMeLink(runtime, user, request.client.ip),
      },
    });
  }
  return {
    status: input.passwordChangeRequired ? 'password_change_required' : 'signed_in',
    sessionId: started.sessionId,
    sessionExpiresAt: started.expiresAt,
    csrfToken: started.csrfToken,
    returnTo: input.returnTo,
    cookies: started.cookies,
  };
}

/**
 * §8.1 `establish_session` for the primary methods that do not prove the second factor
 * themselves (password, magic link). With a factor, or a suspicious sign-in, no session exists yet:
 * an `mfa_pending` token holds the sign-in until the second proof arrives (AT-03), which keeps
 * the Better Auth session, and its cookie, out of reach until then.
 */
export async function establishSession(
  runtime: AuthRuntime,
  input: {
    user: Account;
    method: schema.SessionAuthMethod;
    remember: boolean;
    device: { deviceId: string; isNew: boolean };
    request: RequestInfo;
    passwordChangeRequired: boolean;
    returnTo?: string | undefined;
  },
): Promise<SignInResult> {
  const { user, request } = input;
  const risk = await assessRisk(runtime, user.id, input.device.deviceId, request.client.ip);
  const factors = user.mfa_enabled ? await activeFactorsOf(user.id) : [];
  const needsFactor = factors.length > 0;
  const needsEmailCode = !needsFactor && risk.suspicious;

  if (!needsFactor && !needsEmailCode) {
    return completeSignIn(runtime, { ...input, risk, aal: 1 });
  }

  const pending: PendingSignIn = {
    method: input.method,
    remember: input.remember,
    deviceId: input.device.deviceId,
    isNewDevice: input.device.isNew,
    returnTo: input.returnTo,
    passwordChangeRequired: input.passwordChangeRequired,
    risk,
    challenge: needsFactor ? 'factor' : 'email_code',
  };
  if (needsEmailCode) {
    const code = newSixDigitCode();
    pending.codeHash = hashCode(user.id, code);
    await recordSecurityEvent({
      type: 'login.suspicious',
      severity: 'critical',
      userId: user.id,
      authMethod: input.method,
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      deviceId: input.device.deviceId,
      actorId: user.id,
      details: { reason: risk.reason },
    });
    await runtime.mailer.send({
      template: 'suspicious_sign_in_code',
      to: user.email,
      locale: user.dashboard_language,
      params: { code, expires_in_minutes: String(EMAIL_OTP_TTL_SECONDS / 60) },
    });
  }
  const { token } = await issueUserToken(runtime, {
    userId: user.id,
    purpose: 'mfa_pending',
    ttlSeconds: MFA_PENDING_TTL_SECONDS,
    ip: request.client.ip,
    payload: { ...pending },
  });
  // A new device still gets its cookie, so the second step comes from the same browser (checked there).
  return {
    status: 'mfa_required',
    mfaToken: token,
    mfaTokenExpiresAt: new Date(runtime.now().getTime() + MFA_PENDING_TTL_SECONDS * 1000),
    factors: factorSummaries(factors),
    defaultFactorId: user.mfa_default_factor_id
      ? encodePublicId('mfa', user.mfa_default_factor_id)
      : null,
    recoveryCodeAvailable: needsFactor && (await recoveryCodesRemaining(user.id)) > 0,
    challenge: pending.challenge,
    cookies: input.device.isNew ? [deviceCookie(runtime, input.device.deviceId)] : [],
  };
}
