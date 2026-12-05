import { ApiError } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { and, eq, isNull } from 'drizzle-orm';
import {
  checkEmailRequestLimits,
  checkSignInLimits,
  checkSignUpLimits,
  noteFailedEmail,
  requireChallengeWhenFlagged,
} from './abuse.js';
import { BREACH_RECHECK_DAYS } from './constants.js';
import { authError } from './errors.js';
import { clearLockout, onPrimaryFailure } from './lockout.js';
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
  captchaToken?: string | undefined;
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
  const ip = request.client.ip;
  await checkSignUpLimits(runtime, { ip });
  await requireChallengeWhenFlagged(runtime, { ip, captchaToken: input.captchaToken });
  const email = normalizeEmail(input.email);
  if (email === null) throw new ApiError({ code: 'INVALID_FORMAT', field: 'email' });
  await checkEmailRequestLimits(runtime, { ip, email });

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

  // BR-F01-10, §8.4: the corpus check also comes before the account lookup, so it cannot tell
  // whether the email exists. An unreachable corpus does not stop sign-up (BR-F01-12).
  const breach = await runtime.breach.check(input.password);
  if (breach !== 'unknown' && breach.breached) {
    throw authError('PASSWORD_BREACHED', {
      field: 'password',
      details: { breach_count: breach.count },
    });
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
      // Left empty when the corpus was unreachable: the first sign-in asks again (BR-F01-12).
      password_breach_checked_at: breach === 'unknown' ? null : now,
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
  await checkEmailRequestLimits(runtime, { ip: request.client.ip, email: input.email });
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
      /** `must_change_password` (BR-F01-12, §8.4): the dashboard sends the user to the change-password screen. */
      passwordChangeRequired: boolean;
    }>
  /** The caller commits what was written (the security event) and then fails with `error`. */
  | { ok: false; error: ApiError };

let dummyHash: Promise<string> | undefined;

/**
 * F01 §8.1 for the password method. The order is the spec's: rate limits, challenge mode, then
 * the lookup. Every refusal for a wrong email, a wrong password, a locked account or an account
 * without a password is the same `INVALID_CREDENTIALS` and costs the same one argon2 verification
 * (BR-F01-16). Lock state is revealed only by email. MFA comes with F01.5.
 */
export async function signInPassword(
  runtime: AuthRuntime,
  input: { email: string; password: string; remember: boolean; captchaToken?: string | undefined },
  request: RequestInfo,
): Promise<SignInOutcome> {
  const ip = request.client.ip;
  await checkSignInLimits(runtime, { ip, email: input.email });
  await requireChallengeWhenFlagged(runtime, { ip, captchaToken: input.captchaToken });

  const email = normalizeEmail(input.email);
  const device = deviceFrom(runtime, request.cookieHeader);
  const user = email === null ? undefined : await findUserByEmail(email);
  const credential = user ? await findCredential(user.id) : undefined;
  const now = runtime.now();

  dummyHash ??= hashPassword('dummy password for equal timing');
  const passwordOk = await verifyPassword(
    credential?.password_hash ?? (await dummyHash),
    input.password,
  );

  const fail = async (failureCode: string, error: ApiError): Promise<SignInOutcome> => {
    await recordSecurityEvent({
      type: 'login.failed',
      severity: 'warning',
      outcome: 'failure',
      userId: user?.id ?? null,
      emailAttempted: email ?? input.email.slice(0, 254),
      authMethod: 'password',
      failureCode,
      ip,
      userAgent: request.client.userAgent,
      deviceId: device.deviceId,
      actorType: 'user',
      actorId: user?.id ?? null,
    });
    // BR-F01-23: every failed primary credential counts toward the credential-stuffing signal.
    const entered = await noteFailedEmail(runtime, { ip, email: input.email });
    if (entered) {
      await recordSecurityEvent({
        type: 'login.suspicious',
        severity: 'critical',
        outcome: 'failure',
        authMethod: 'password',
        failureCode: 'CREDENTIAL_STUFFING',
        ip,
        userAgent: request.client.userAgent,
        actorType: 'system',
        details: { reason: 'challenge_mode_entered' },
      });
    }
    return { ok: false, error };
  };

  if (!user || !credential?.password_hash) {
    return fail('INVALID_CREDENTIALS', authError('INVALID_CREDENTIALS'));
  }
  if (user.locked_until !== null && user.locked_until > now) {
    // The verification above ran anyway; its result is ignored (BR-F01-16).
    return fail('ACCOUNT_LOCKED', authError('INVALID_CREDENTIALS'));
  }
  if (!passwordOk) {
    await onPrimaryFailure(runtime, user, request);
    return fail('INVALID_CREDENTIALS', authError('INVALID_CREDENTIALS'));
  }
  if (user.status === 'disabled') {
    return fail('ACCOUNT_DISABLED', authError('ACCOUNT_DISABLED'));
  }

  if (user.failed_login_count > 0 || user.locked_until !== null) await clearLockout(user.id);
  const mustChange = await recheckBreach(runtime, user, input.password, request);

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
    passwordChangeRequired: mustChange,
    cookies: started.cookies,
  };
}

/**
 * F01 §8.4 on a successful password sign-in: when the password was never checked, or last checked
 * more than 30 days ago, asks the corpus (1.5 s budget). A hit sets `must_change_password` and
 * emails the user. The spec calls the repeat check asynchronous; here it runs inside the request,
 * because the scoped transaction ends with it and the plaintext must not outlive it. Returns
 * whether the user has to change the password now.
 */
async function recheckBreach(
  runtime: AuthRuntime,
  user: typeof schema.userAccount.$inferSelect,
  password: string,
  request: RequestInfo,
): Promise<boolean> {
  const now = runtime.now();
  const checkedAt = user.password_breach_checked_at;
  const due =
    checkedAt === null || now.getTime() - checkedAt.getTime() > BREACH_RECHECK_DAYS * 86_400_000;
  if (!due) return user.must_change_password;

  const result = await runtime.breach.check(password);
  if (result === 'unknown') return user.must_change_password;
  await db
    .update(schema.userAccount)
    .set({
      password_breach_checked_at: now,
      ...(result.breached ? { must_change_password: true } : {}),
    })
    .where(eq(schema.userAccount.id, user.id));
  if (!result.breached) return user.must_change_password;

  await recordSecurityEvent({
    type: 'password.breached_detected',
    severity: 'warning',
    userId: user.id,
    authMethod: 'password',
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorType: 'system',
    details: { breach_count: result.count },
  });
  await runtime.mailer.send({
    template: 'password_breached',
    to: user.email,
    locale: user.dashboard_language,
    params: { change_password_url: `${runtime.dashboardBaseUrl}/change-password-required` },
  });
  return true;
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
