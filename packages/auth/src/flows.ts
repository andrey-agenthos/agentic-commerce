import { ApiError } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { and, eq, isNull } from 'drizzle-orm';
import { authError } from './errors.js';
import { normalizeEmail } from './email.js';
import { checkPasswordPolicy, hashPassword, verifyPassword } from './password.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import {
  clearSessionCookie,
  deviceCookie,
  deviceFrom,
  revokeSession,
  startSession,
  type ClientInfo,
} from './session.js';
import { hashToken } from './tokens.js';
import {
  findCredential,
  findUserByEmail,
  issueVerificationToken,
  verificationLink,
} from './users.js';

/** What every flow knows about the request that called it. */
export type RequestInfo = {
  client: ClientInfo;
  /** The raw `Cookie` header. */
  cookieHeader: string | undefined;
  /** `req_…`, the correlation id of the events (BR-F04-40). */
  requestId: string;
};

/** The flows return the `Set-Cookie` values for the handler to attach to the response. */
export type WithCookies<T> = T & { cookies: string[] };

const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function validTimezone(timezone: string | undefined): string {
  if (timezone === undefined) return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
    return timezone;
  } catch {
    return 'UTC';
  }
}

// ---------------------------------------------------------------------------------------------
// auth.sign_up
// ---------------------------------------------------------------------------------------------

export type SignUpInput = {
  email: string;
  password: string;
  fullName: string;
  termsVersion: string;
  marketingOptIn: boolean;
  dashboardLanguage?: string | undefined;
  timezone?: string | undefined;
};

/**
 * F01 §9.2 `auth.sign_up`. The answer is the same whether or not the email already has an account
 * (no enumeration): an existing owner gets the `signup_existing_account` email instead of a second
 * account. Password rules run first, so they do not depend on the account either.
 */
export async function signUp(
  runtime: AuthRuntime,
  input: SignUpInput,
  request: RequestInfo,
): Promise<WithCookies<{ status: 'verification_sent' }>> {
  const email = normalizeEmail(input.email);
  if (email === null) throw new ApiError({ code: 'INVALID_FORMAT', field: 'email' });

  const reasons = await checkPasswordPolicy({
    password: input.password,
    email,
    fullName: input.fullName,
  });
  if (reasons.length > 0) {
    throw new ApiError(
      {
        code: 'PASSWORD_POLICY',
        message: 'The password does not meet the password rules.',
        field: 'password',
        details: { reasons },
      },
      { status: 422 },
    );
  }

  const device = deviceFrom(runtime, request.cookieHeader);
  const cookies = device.isNew ? [deviceCookie(runtime, device.deviceId)] : [];
  const existing = await findUserByEmail(email);

  if (existing) {
    await hashPassword(input.password); // the same cost as creating the account
    await runtime.mailer.send({
      template: 'signup_existing_account',
      to: email,
      locale: existing.dashboard_language,
      params: {
        sign_in_url: `${runtime.dashboardBaseUrl}/sign-in`,
        reset_password_url: `${runtime.dashboardBaseUrl}/forgot-password`,
      },
    });
    return { status: 'verification_sent', cookies };
  }

  const created = await runtime.auth.api.signUpEmail({
    body: { email, password: input.password, name: input.fullName.trim() },
  });
  const userId = created.user.id;
  const now = runtime.now();
  const language = input.dashboardLanguage;
  await db
    .update(schema.userAccount)
    .set({
      terms_accepted_at: now,
      terms_version: input.termsVersion,
      marketing_opt_in: input.marketingOptIn,
      dashboard_language: language !== undefined && LANGUAGE.test(language) ? language : 'en',
      timezone: validTimezone(input.timezone),
      password_set_at: now,
      signup_source: 'direct',
    })
    .where(eq(schema.userAccount.id, userId));

  const token = await issueVerificationToken(runtime, {
    userId,
    email,
    deviceId: device.deviceId,
    ip: request.client.ip,
  });
  await runtime.mailer.send({
    template: 'email_verification',
    to: email,
    locale: language !== undefined && LANGUAGE.test(language) ? language : 'en',
    params: { verify_url: verificationLink(runtime, token) },
  });
  await runtime.events.publish({
    type: 'user.signed_up',
    organizationId: null,
    actor: { type: 'user', id: userId },
    subject: { type: 'user', id: userId },
    data: { user_id: userId, email, signup_source: 'direct' },
    correlationId: request.requestId,
  });
  return { status: 'verification_sent', cookies };
}

// ---------------------------------------------------------------------------------------------
// auth.resend_verification
// ---------------------------------------------------------------------------------------------

/** F01 §9.2 `auth.resend_verification`: always succeeds, and only an unverified account gets mail. */
export async function resendVerification(
  runtime: AuthRuntime,
  input: { email: string },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true }>> {
  const device = deviceFrom(runtime, request.cookieHeader);
  const cookies = device.isNew ? [deviceCookie(runtime, device.deviceId)] : [];
  const email = normalizeEmail(input.email);
  const user = email === null ? undefined : await findUserByEmail(email);
  if (email !== null && user?.status === 'pending_verification') {
    const token = await issueVerificationToken(runtime, {
      userId: user.id,
      email,
      deviceId: device.deviceId,
      ip: request.client.ip,
    });
    await runtime.mailer.send({
      template: 'email_verification',
      to: email,
      locale: user.dashboard_language,
      params: { verify_url: verificationLink(runtime, token) },
    });
  }
  return { ok: true, cookies };
}

// ---------------------------------------------------------------------------------------------
// auth.verify_email
// ---------------------------------------------------------------------------------------------

export type VerifyEmailResult = WithCookies<
  | { status: 'verified'; signedIn: false }
  | {
      status: 'verified';
      signedIn: true;
      sessionId: string;
      sessionExpiresAt: Date;
      csrfToken: string;
    }
>;

/**
 * F01 §9.2 `auth.verify_email`. The token works once. The user is signed in only when the link is
 * opened in the browser that signed up (`device_id` of the token equals the `cdid` cookie).
 */
export async function verifyEmail(
  runtime: AuthRuntime,
  input: { token: string },
  request: RequestInfo,
): Promise<VerifyEmailResult> {
  const now = runtime.now();
  const [token] = await db
    .select()
    .from(schema.userToken)
    .where(
      and(
        eq(schema.userToken.token_hash, hashToken(input.token)),
        eq(schema.userToken.purpose, 'email_verification'),
      ),
    )
    .limit(1);
  if (!token || token.consumed_at !== null || token.user_account_id === null) {
    throw authError('TOKEN_INVALID', { field: 'token' });
  }
  if (token.expires_at <= now) throw authError('TOKEN_EXPIRED', { field: 'token' });

  const consumed = await db
    .update(schema.userToken)
    .set({ consumed_at: now })
    .where(and(eq(schema.userToken.id, token.id), isNull(schema.userToken.consumed_at)))
    .returning({ id: schema.userToken.id });
  if (consumed.length === 0) throw authError('TOKEN_INVALID', { field: 'token' });

  const [user] = await db
    .select()
    .from(schema.userAccount)
    .where(eq(schema.userAccount.id, token.user_account_id))
    .limit(1);
  if (
    !user ||
    (user.status !== 'pending_verification' && user.status !== 'active') ||
    user.email !== token.email
  ) {
    throw authError('TOKEN_INVALID', { field: 'token' });
  }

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

  const device = deviceFrom(runtime, request.cookieHeader);
  const sameDevice = !device.isNew && token.payload['device_id'] === device.deviceId;
  if (!sameDevice) return { status: 'verified', signedIn: false, cookies: [] };

  const started = await startSession(runtime, {
    userId: user.id,
    authMethod: 'password',
    remember: true,
    deviceId: device.deviceId,
    isNewDevice: false,
    client: request.client,
  });
  await recordSessionStarted(runtime, user.id, started.sessionId, 'password', request, device);
  return {
    status: 'verified',
    signedIn: true,
    sessionId: started.sessionId,
    sessionExpiresAt: started.expiresAt,
    csrfToken: started.csrfToken,
    cookies: started.cookies,
  };
}

async function recordSessionStarted(
  runtime: AuthRuntime,
  userId: string,
  sessionId: string,
  method: string,
  request: RequestInfo,
  device: { deviceId: string },
): Promise<void> {
  await recordSecurityEvent({
    type: 'login.succeeded',
    userId,
    sessionId,
    authMethod: method,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    deviceId: device.deviceId,
    actorId: userId,
  });
  await runtime.events.publish({
    type: 'user.signed_in',
    organizationId: null,
    actor: { type: 'user', id: userId },
    subject: { type: 'user', id: userId },
    data: { user_id: userId, session_id: sessionId, auth_method: method, aal: 1 },
    correlationId: request.requestId,
  });
}

// ---------------------------------------------------------------------------------------------
// auth.sign_in_password
// ---------------------------------------------------------------------------------------------

export type SignInOutcome =
  | WithCookies<{
      ok: true;
      sessionId: string;
      sessionExpiresAt: Date;
      csrfToken: string;
    }>
  /** The caller commits what was written (the security event) and then fails with `error`. */
  | { ok: false; error: ApiError };

let dummyHash: Promise<string> | undefined;

/**
 * F01 §8.1 for the password method of F01.1. Every refusal for a wrong email, a wrong password or
 * an account without a password is the same `INVALID_CREDENTIALS` and costs the same time
 * (BR-F01-16). Lockout, rate limits and MFA come with F01.2 and F01.5.
 */
export async function signInPassword(
  runtime: AuthRuntime,
  input: { email: string; password: string; remember: boolean },
  request: RequestInfo,
): Promise<SignInOutcome> {
  const email = normalizeEmail(input.email);
  const device = deviceFrom(runtime, request.cookieHeader);
  const user = email === null ? undefined : await findUserByEmail(email);
  const credential = user ? await findCredential(user.id) : undefined;

  dummyHash ??= hashPassword('dummy password for equal timing');
  const passwordOk = await verifyPassword(
    credential?.password_hash ?? (await dummyHash),
    input.password,
  );

  if (!user || !credential?.password_hash || !passwordOk) {
    await recordSecurityEvent({
      type: 'login.failed',
      severity: 'warning',
      outcome: 'failure',
      userId: user?.id ?? null,
      emailAttempted: email,
      authMethod: 'password',
      failureCode: 'INVALID_CREDENTIALS',
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      deviceId: device.deviceId,
      actorType: 'user',
      actorId: user?.id ?? null,
    });
    return { ok: false, error: authError('INVALID_CREDENTIALS') };
  }
  if (user.status === 'disabled') {
    await recordSecurityEvent({
      type: 'login.failed',
      severity: 'warning',
      outcome: 'failure',
      userId: user.id,
      authMethod: 'password',
      failureCode: 'ACCOUNT_DISABLED',
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      deviceId: device.deviceId,
      actorId: user.id,
    });
    return { ok: false, error: authError('ACCOUNT_DISABLED') };
  }

  const started = await startSession(runtime, {
    userId: user.id,
    authMethod: 'password',
    remember: input.remember,
    deviceId: device.deviceId,
    isNewDevice: device.isNew,
    client: request.client,
  });
  await recordSessionStarted(runtime, user.id, started.sessionId, 'password', request, device);
  return {
    ok: true,
    sessionId: started.sessionId,
    sessionExpiresAt: started.expiresAt,
    csrfToken: started.csrfToken,
    cookies: started.cookies,
  };
}

// ---------------------------------------------------------------------------------------------
// auth.sign_out
// ---------------------------------------------------------------------------------------------

/** F01 §9.2 `auth.sign_out`: ends the caller's session (`user_signout`) and clears its cookie. */
export async function signOut(
  runtime: AuthRuntime,
  input: { userId: string; sessionId: string },
  request: RequestInfo,
): Promise<WithCookies<{ ok: true }>> {
  const now = runtime.now();
  await revokeSession(input.sessionId, 'user_signout', { type: 'user', id: input.userId }, now);
  await recordSecurityEvent({
    type: 'session.revoked',
    userId: input.userId,
    sessionId: input.sessionId,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: input.userId,
    details: { reason: 'user_signout' },
  });
  await runtime.events.publish({
    type: 'user.session_revoked',
    organizationId: null,
    actor: { type: 'user', id: input.userId },
    subject: { type: 'user', id: input.userId },
    data: {
      user_id: input.userId,
      session_id: input.sessionId,
      reason: 'user_signout',
      revoked_by: input.userId,
    },
    correlationId: request.requestId,
  });
  return { ok: true, cookies: [clearSessionCookie(runtime)] };
}
