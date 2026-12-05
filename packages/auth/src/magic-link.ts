import { db, schema, sql } from '@commerce/db';
import { and, eq, isNull } from 'drizzle-orm';
import { checkEmailRequestLimits, requireChallengeWhenFlagged } from './abuse.js';
import { maskIp } from './credentials.js';
import { MAGIC_LINK_TTL_SECONDS } from './constants.js';
import { normalizeEmail } from './email.js';
import { authError } from './errors.js';
import { recordSessionStarted, type RequestInfo, type WithCookies } from './flows.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { deviceCookie, deviceFrom, startSession } from './session.js';
import { generateToken, hashToken } from './tokens.js';
import { ApiError } from '@commerce/contracts';
import { findUsableToken, findUserByEmail, issueUserToken, useToken } from './users.js';

/** A `return_to` is a path inside the dashboard; anything else is dropped (open-redirect guard). */
export function safeReturnTo(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 512) return undefined;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return undefined;
  return value;
}

export type MagicLinkSignedIn = {
  status: 'signed_in' | 'password_change_required';
  sessionId: string;
  sessionExpiresAt: Date;
  csrfToken: string;
  returnTo: string | undefined;
};

// ---------------------------------------------------------------------------------------------
// auth.magic_link_request
// ---------------------------------------------------------------------------------------------

/**
 * F01 §9.2 `auth.magic_link_request` (BR-F01-18). Always answers the same, with a `request_id` the
 * requesting browser polls. An address without an account gets a placeholder row that can never be
 * approved, so polling it looks exactly like polling a real request.
 */
export async function requestMagicLink(
  runtime: AuthRuntime,
  input: { email: string; returnTo?: string | undefined; captchaToken?: string | undefined },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true; requestId: string }>> {
  const ip = request.client.ip;
  await checkEmailRequestLimits(runtime, { ip, email: input.email });
  await requireChallengeWhenFlagged(runtime, { ip, captchaToken: input.captchaToken });
  const email = normalizeEmail(input.email);
  if (email === null) throw new ApiError({ code: 'INVALID_FORMAT', field: 'email' });

  const device = deviceFrom(runtime, request.cookieHeader);
  const cookies = device.isNew ? [deviceCookie(runtime, device.deviceId)] : [];
  const user = await findUserByEmail(email);
  const payload = {
    device_id: device.deviceId,
    ...(safeReturnTo(input.returnTo) === undefined
      ? {}
      : { return_to: safeReturnTo(input.returnTo) }),
    requested_ip: maskIp(ip),
    requested_user_agent: request.client.userAgent?.slice(0, 256) ?? null,
  };

  if (user && (user.status === 'active' || user.status === 'pending_verification')) {
    const { token, id } = await issueUserToken(runtime, {
      userId: user.id,
      purpose: 'magic_link',
      ttlSeconds: MAGIC_LINK_TTL_SECONDS,
      ip,
      email,
      payload,
    });
    await runtime.mailer.send({
      template: 'magic_link',
      to: email,
      locale: user.dashboard_language,
      params: {
        sign_in_url: `${runtime.dashboardBaseUrl}/magic-link?token=${encodeURIComponent(token)}`,
        requested_ip: maskIp(ip),
        requested_user_agent: request.client.userAgent?.slice(0, 256) ?? '',
      },
    });
    return { ok: true, requestId: id, cookies };
  }

  const [ghost] = await db
    .insert(schema.userToken)
    .values({
      user_account_id: null,
      purpose: 'magic_link',
      token_hash: hashToken(generateToken()),
      payload,
      requested_ip: ip,
      expires_at: new Date(runtime.now().getTime() + MAGIC_LINK_TTL_SECONDS * 1000),
    })
    .returning({ id: schema.userToken.id });
  return { ok: true, requestId: ghost?.id ?? generateToken(), cookies };
}

// ---------------------------------------------------------------------------------------------
// auth.magic_link_consume
// ---------------------------------------------------------------------------------------------

export type MagicLinkConsumeResult = WithCookies<
  | MagicLinkSignedIn
  | {
      status: 'approval_required';
      requester: { ip: string; userAgent: string | null; requestedAt: Date };
    }
  | { status: 'approved_other_device' }
  | { status: 'declined' }
>;

async function userOf(id: string) {
  const [user] = await db
    .select()
    .from(schema.userAccount)
    .where(eq(schema.userAccount.id, id))
    .limit(1);
  return user;
}

/** Signs the browser of `device` in with a link that was approved or opened there. */
async function signInWithMagicLink(
  runtime: AuthRuntime,
  userId: string,
  returnTo: string | undefined,
  request: RequestInfo,
  device: { deviceId: string; isNew: boolean },
): Promise<WithCookies<MagicLinkSignedIn>> {
  const user = await userOf(userId);
  if (!user || (user.status !== 'active' && user.status !== 'pending_verification')) {
    throw authError(user?.status === 'disabled' ? 'ACCOUNT_DISABLED' : 'TOKEN_INVALID', {
      field: 'token',
    });
  }
  const now = runtime.now();
  // The link was mailed to this address: following it proves the mailbox (§9.2).
  if (user.email_verified_at === null) {
    await db
      .update(schema.userAccount)
      .set({ email_verified_at: sql`${now.toISOString()}::timestamptz`, status: 'active' })
      .where(eq(schema.userAccount.id, user.id));
    await runtime.events.publish({
      type: 'user.email_verified',
      organizationId: null,
      actor: { type: 'user', id: user.id },
      subject: { type: 'user', id: user.id },
      data: { user_id: user.id, email: user.email },
      correlationId: request.requestId,
    });
  }
  const started = await startSession(runtime, {
    userId: user.id,
    authMethod: 'magic_link',
    remember: true,
    deviceId: device.deviceId,
    isNewDevice: device.isNew,
    client: request.client,
  });
  await recordSessionStarted(runtime, user.id, started.sessionId, 'magic_link', request, device);
  return {
    status: user.must_change_password ? 'password_change_required' : 'signed_in',
    sessionId: started.sessionId,
    sessionExpiresAt: started.expiresAt,
    csrfToken: started.csrfToken,
    returnTo,
    cookies: started.cookies,
  };
}

/**
 * F01 §9.2 `auth.magic_link_consume` (BR-F01-18). In the browser that asked for the link it signs
 * in. In any other browser nothing signs in: it shows who asked (`approval_required`), and
 * `approve` lets the asking browser's poll sign itself in, `decline` ends the request.
 */
export async function consumeMagicLink(
  runtime: AuthRuntime,
  input: { token: string; action?: 'approve' | 'decline' | undefined },
  request: RequestInfo,
): Promise<MagicLinkConsumeResult> {
  const token = await findUsableToken(runtime, 'magic_link', input.token);
  const device = deviceFrom(runtime, request.cookieHeader);
  const returnTo = safeReturnTo(token.payload['return_to'] as string | undefined);

  if (!device.isNew && token.payload['device_id'] === device.deviceId) {
    await useToken(runtime, token.id);
    return signInWithMagicLink(runtime, token.user_account_id, returnTo, request, device);
  }

  if (input.action === 'decline') {
    await useToken(runtime, token.id);
    await recordSecurityEvent({
      type: 'login.failed',
      severity: 'warning',
      outcome: 'failure',
      userId: token.user_account_id,
      authMethod: 'magic_link',
      failureCode: 'MAGIC_LINK_DECLINED',
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      actorId: token.user_account_id,
    });
    return { status: 'declined', cookies: [] };
  }
  if (input.action === 'approve') {
    const approved = await db
      .update(schema.userToken)
      .set({
        payload: sql`${schema.userToken.payload} || ${JSON.stringify({ approved_at: runtime.now().toISOString() })}::jsonb`,
      })
      .where(and(eq(schema.userToken.id, token.id), isNull(schema.userToken.consumed_at)))
      .returning({ id: schema.userToken.id });
    if (approved.length === 0) throw authError('TOKEN_INVALID', { field: 'token' });
    return { status: 'approved_other_device', cookies: [] };
  }
  return {
    status: 'approval_required',
    requester: {
      ip:
        typeof token.payload['requested_ip'] === 'string'
          ? token.payload['requested_ip']
          : 'unknown',
      userAgent: (token.payload['requested_user_agent'] as string | null | undefined) ?? null,
      requestedAt: token.created_at,
    },
    cookies: [],
  };
}

// ---------------------------------------------------------------------------------------------
// auth.magic_link_poll
// ---------------------------------------------------------------------------------------------

export type MagicLinkPollResult = WithCookies<
  { status: 'pending' } | { status: 'expired' } | MagicLinkSignedIn
>;

/**
 * F01 §9.2 `auth.magic_link_poll`: the requesting browser asks whether its link was approved
 * elsewhere. Only that browser (same `device_id`) can ask; anything else, an old or used request
 * included, is `expired`, so the answer reveals nothing about the address.
 */
export async function pollMagicLink(
  runtime: AuthRuntime,
  input: { requestId: string },
  request: RequestInfo,
): Promise<MagicLinkPollResult> {
  const expired = { status: 'expired' as const, cookies: [] };
  if (!/^[0-9a-f-]{36}$/i.test(input.requestId)) return expired;
  const device = deviceFrom(runtime, request.cookieHeader);
  const [token] = await db
    .select()
    .from(schema.userToken)
    .where(
      and(eq(schema.userToken.id, input.requestId), eq(schema.userToken.purpose, 'magic_link')),
    )
    .limit(1);
  if (
    !token ||
    device.isNew ||
    token.payload['device_id'] !== device.deviceId ||
    token.consumed_at !== null ||
    token.expires_at <= runtime.now()
  ) {
    return expired;
  }
  if (token.user_account_id === null || token.payload['approved_at'] === undefined) {
    return { status: 'pending', cookies: [] };
  }
  await useToken(runtime, token.id);
  return signInWithMagicLink(
    runtime,
    token.user_account_id,
    safeReturnTo(token.payload['return_to'] as string | undefined),
    request,
    device,
  );
}
