import { ApiError } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { rateLimited } from './abuse.js';
import {
  EMAIL_OTP_MAX_ATTEMPTS,
  EMAIL_OTP_TTL_SECONDS,
  STEP_UP_APPROVAL_TTL_SECONDS,
  STEP_UP_ATTEMPTS,
  STEP_UP_ATTEMPT_WINDOW_SECONDS,
  STEP_UP_MAX_AGE_SECONDS,
} from './constants.js';
import { hashCode, newSixDigitCode } from './establish.js';
import { authError } from './errors.js';
import type { RequestInfo } from './flows.js';
import {
  activeFactorsOf,
  loadUser,
  verifyRecoveryCode,
  verifyTotpFactor,
  type Account,
} from './mfa.js';
import { verifyPassword } from './password.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { generateToken, hashToken } from './tokens.js';
import { findCredential, issueUserToken, useToken } from './users.js';
import { beginAuthentication, verifyAssertion } from './webauthn.js';

// F01 §8.13 and BR-F01-50 to BR-F01-52.

export type StepUpMethod =
  'password' | 'totp' | 'webauthn' | 'recovery_code' | 'email_code' | 'sso';

type SessionRow = typeof schema.userSession.$inferSelect;

async function sessionOf(sessionId: string): Promise<SessionRow> {
  const [row] = await db
    .select()
    .from(schema.userSession)
    .where(eq(schema.userSession.id, sessionId))
    .limit(1);
  if (!row) throw authError('SESSION_EXPIRED');
  return row;
}

/** §8.13 `allowed_step_up_methods`: with MFA a password alone is never enough (BR-F01-50, AC-F01-18). */
export async function allowedStepUpMethods(
  runtime: AuthRuntime,
  user: Account,
  session: SessionRow,
): Promise<StepUpMethod[]> {
  if (session.sso_connection_id !== null) {
    const enforced = await runtime.sso.enforcedConnectionsFor(user.id, user.email);
    if (enforced.some((e) => e.connection.id === session.sso_connection_id)) return ['sso'];
  }
  if (user.mfa_enabled) {
    const factors = await activeFactorsOf(user.id);
    const types = new Set(factors.map((f) => f.type));
    return [
      ...(types.has('webauthn') ? (['webauthn'] as const) : []),
      ...(types.has('totp') ? (['totp'] as const) : []),
      'recovery_code',
    ];
  }
  const credential = await findCredential(user.id);
  return credential?.password_hash ? ['password'] : ['email_code'];
}

/**
 * §8.13 `require_step_up` for a dashboard session: the session authenticated or re-authenticated
 * within `STEP_UP_MAX_AGE`, and a user with MFA is at assurance level 2. Otherwise
 * `STEP_UP_REQUIRED` with `details.methods`.
 */
export async function requireStepUp(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
): Promise<void> {
  const row = await sessionOf(session.id);
  const user = await loadUser(session.userId);
  const last = Math.max(row.authenticated_at.getTime(), row.reauthenticated_at?.getTime() ?? 0);
  const fresh = runtime.now().getTime() - last <= STEP_UP_MAX_AGE_SECONDS * 1000;
  if (fresh && (row.aal === 2 || !user.mfa_enabled)) return;
  throw authError('STEP_UP_REQUIRED', {
    details: {
      max_age_seconds: STEP_UP_MAX_AGE_SECONDS,
      methods: await allowedStepUpMethods(runtime, user, row),
    },
  });
}

/** What the step-up screen needs: the methods, and WebAuthn options when a key or passkey can be used. */
export async function stepUpOptions(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
  request: RequestInfo,
) {
  const row = await sessionOf(session.id);
  const user = await loadUser(session.userId);
  const methods = await allowedStepUpMethods(runtime, user, row);
  if (!methods.includes('webauthn')) return { methods };
  const begun = await beginAuthentication(runtime, {
    userId: user.id,
    ip: request.client.ip,
    passwordless: false,
  });
  return {
    methods,
    challenge_id: begun.challengeId,
    webauthn_options: begun.options as unknown as Record<string, unknown>,
  };
}

/** Mails the 6-digit code of an email step-up (for users with nothing else to prove it with). */
export async function sendStepUpCode(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
  request: RequestInfo,
): Promise<{ sent_to: string }> {
  const user = await loadUser(session.userId);
  const row = await sessionOf(session.id);
  if (!(await allowedStepUpMethods(runtime, user, row)).includes('email_code')) {
    throw authError('STEP_UP_REQUIRED', { details: { reason: 'method_not_allowed' } });
  }
  const gate = await runtime.abuse.consume(`auth:stepup-mail:${user.id}`, 900, 3);
  if (!gate.allowed) throw rateLimited(gate.retryAfterSeconds);
  const code = newSixDigitCode();
  await issueUserToken(runtime, {
    userId: user.id,
    purpose: 'email_otp',
    ttlSeconds: EMAIL_OTP_TTL_SECONDS,
    ip: request.client.ip,
    sessionId: session.id,
    payload: { kind: 'step_up', code_hash: hashCode(user.id, code) },
  });
  await runtime.mailer.send({
    template: 'email_otp_step_up',
    to: user.email,
    locale: user.dashboard_language,
    params: { code, expires_in_minutes: String(EMAIL_OTP_TTL_SECONDS / 60) },
  });
  const [local = '', domain = ''] = user.email.split('@');
  return { sent_to: `${local.slice(0, 1)}•••@${domain}` };
}

async function verifyEmailCode(
  runtime: AuthRuntime,
  user: Account,
  sessionId: string,
  code: string,
): Promise<boolean> {
  const [token] = await db
    .select()
    .from(schema.userToken)
    .where(
      and(
        eq(schema.userToken.user_account_id, user.id),
        eq(schema.userToken.purpose, 'email_otp'),
        eq(schema.userToken.session_id, sessionId),
        isNull(schema.userToken.consumed_at),
        sql`${schema.userToken.expires_at} > ${runtime.now()}`,
      ),
    )
    .orderBy(sql`${schema.userToken.created_at} desc`)
    .limit(1);
  if (!token || token.attempts >= EMAIL_OTP_MAX_ATTEMPTS) return false;
  if (token.payload['code_hash'] === hashCode(user.id, code)) {
    await useToken(runtime, token.id);
    return true;
  }
  await db
    .update(schema.userToken)
    .set({ attempts: sql`${schema.userToken.attempts} + 1` })
    .where(eq(schema.userToken.id, token.id));
  return false;
}

export type StepUpInput = {
  method: StepUpMethod;
  password?: string | undefined;
  code?: string | undefined;
  challengeId?: string | undefined;
  assertion?: Record<string, unknown> | undefined;
};

export type StepUpOutcome =
  | { ok: true; reauthenticatedAt: Date; aal: number }
  /** The caller commits the failure event and then fails with `error`. */
  | { ok: false; error: ApiError };

/** §8.13 `step_up`: proves the user again and stamps `reauthenticated_at` on the session. */
export async function stepUp(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
  input: StepUpInput,
  request: RequestInfo,
): Promise<StepUpOutcome> {
  const gate = await runtime.abuse.consume(
    `auth:stepup:${session.id}`,
    STEP_UP_ATTEMPT_WINDOW_SECONDS,
    STEP_UP_ATTEMPTS,
  );
  if (!gate.allowed) return { ok: false, error: rateLimited(gate.retryAfterSeconds) };
  const user = await loadUser(session.userId);
  const row = await sessionOf(session.id);
  const methods = await allowedStepUpMethods(runtime, user, row);
  if (!methods.includes(input.method)) {
    return {
      ok: false,
      error: authError('STEP_UP_REQUIRED', {
        details: {
          reason: 'method_not_allowed',
          max_age_seconds: STEP_UP_MAX_AGE_SECONDS,
          methods,
        },
      }),
    };
  }

  let proven = false;
  try {
    switch (input.method) {
      case 'password': {
        const credential = await findCredential(user.id);
        proven =
          credential?.password_hash !== undefined &&
          credential.password_hash !== null &&
          input.password !== undefined &&
          (await verifyPassword(credential.password_hash, input.password));
        break;
      }
      case 'totp': {
        const totp = (await activeFactorsOf(user.id)).filter((f) => f.type === 'totp');
        for (const factor of totp) {
          if (
            input.code &&
            (await verifyTotpFactor(runtime, factor, input.code, request.client.ip))
          ) {
            proven = true;
          }
        }
        break;
      }
      case 'recovery_code':
        proven =
          input.code !== undefined &&
          (await verifyRecoveryCode(runtime, user, input.code, request)) !== null;
        break;
      case 'webauthn':
        if (input.challengeId && input.assertion) {
          const verified = await verifyAssertion(runtime, {
            challengeId: input.challengeId,
            assertion: input.assertion,
            userId: user.id,
            passwordless: false,
            ip: request.client.ip,
          });
          proven = verified.userId === user.id;
        }
        break;
      case 'email_code':
        proven =
          input.code !== undefined &&
          (await verifyEmailCode(runtime, user, session.id, input.code));
        break;
      case 'sso':
        proven = false; // SSO re-authentication arrives with F01.9.
        break;
    }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    proven = false;
  }

  if (!proven) {
    await recordSecurityEvent({
      type: 'step_up.failed',
      severity: 'warning',
      outcome: 'failure',
      userId: user.id,
      sessionId: session.id,
      authMethod: input.method,
      failureCode: input.method === 'password' ? 'INVALID_CREDENTIALS' : 'MFA_INVALID_CODE',
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      actorId: user.id,
    });
    return {
      ok: false,
      error: authError(input.method === 'password' ? 'INVALID_CREDENTIALS' : 'MFA_INVALID_CODE', {
        field: input.method === 'password' ? 'password' : 'code',
      }),
    };
  }

  const now = runtime.now();
  const secondFactor =
    input.method === 'totp' || input.method === 'webauthn' || input.method === 'recovery_code';
  await db
    .update(schema.userSession)
    .set({
      reauthenticated_at: now,
      ...(secondFactor
        ? {
            aal: 2,
            mfa_verified_at: now,
            mfa_method:
              input.method === 'webauthn'
                ? 'webauthn'
                : input.method === 'totp'
                  ? 'totp'
                  : 'recovery_code',
          }
        : {}),
    })
    .where(eq(schema.userSession.id, session.id));
  await recordSecurityEvent({
    type: 'step_up.succeeded',
    userId: user.id,
    sessionId: session.id,
    authMethod: input.method,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
  });
  return { ok: true, reauthenticatedAt: now, aal: secondFactor ? 2 : row.aal };
}

// ---------------------------------------------------------------------------------------------
// BR-F01-52: approval of a token-based client's sensitive operation
// ---------------------------------------------------------------------------------------------

export type ApprovalRequest = { operation: string; inputHash: string; clientName: string | null };

/** The one-time approval a PAT, OAuth or MCP client must obtain in the dashboard (§8.13). */
export async function requireStepUpApproval(
  runtime: AuthRuntime,
  input: { userId: string; ip: string; approvalToken: string | undefined } & ApprovalRequest,
): Promise<void> {
  if (input.approvalToken) {
    const [token] = await db
      .select()
      .from(schema.userToken)
      .where(
        and(
          eq(schema.userToken.token_hash, hashToken(input.approvalToken)),
          eq(schema.userToken.purpose, 'step_up_link'),
          eq(schema.userToken.user_account_id, input.userId),
          isNull(schema.userToken.consumed_at),
        ),
      )
      .limit(1);
    if (
      token &&
      token.expires_at > runtime.now() &&
      token.payload['state'] === 'approved' &&
      token.payload['op'] === input.operation &&
      token.payload['input_hash'] === input.inputHash
    ) {
      await useToken(runtime, token.id); // works once: a second retry fails
      return;
    }
  }
  const raw = generateToken();
  await db.insert(schema.userToken).values({
    user_account_id: input.userId,
    purpose: 'step_up_link',
    token_hash: hashToken(raw),
    payload: {
      op: input.operation,
      input_hash: input.inputHash,
      client: input.clientName,
      state: 'pending',
    },
    requested_ip: input.ip,
    expires_at: new Date(runtime.now().getTime() + STEP_UP_APPROVAL_TTL_SECONDS * 1000),
  });
  // The raw token is the approval reference: it goes in the URL and, once approved, in the retry header.
  throw authError('STEP_UP_REQUIRED', {
    details: {
      approval_url: `${runtime.dashboardBaseUrl}/approve/${raw}`,
      expires_in: STEP_UP_APPROVAL_TTL_SECONDS,
    },
  });
}

/** `auth.step_up_approve`: in a session that stepped up just now, approves the pending request. */
export async function approveStepUp(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
  approvalRef: string,
): Promise<{ operation: string; client: string | null; expires_at: string }> {
  await requireStepUp(runtime, session);
  const [token] = await db
    .select()
    .from(schema.userToken)
    .where(
      and(
        eq(schema.userToken.token_hash, hashToken(approvalRef)),
        eq(schema.userToken.purpose, 'step_up_link'),
        eq(schema.userToken.user_account_id, session.userId),
        isNull(schema.userToken.consumed_at),
      ),
    )
    .limit(1);
  if (!token || token.expires_at <= runtime.now())
    throw authError('TOKEN_EXPIRED', { field: 'approval_ref' });
  await db
    .update(schema.userToken)
    .set({ payload: sql`${schema.userToken.payload} || '{"state":"approved"}'::jsonb` })
    .where(eq(schema.userToken.id, token.id));
  await recordSecurityEvent({
    type: 'step_up.approved_for_client',
    userId: session.userId,
    sessionId: session.id,
    actorId: session.userId,
    details: { operation: token.payload['op'], client: token.payload['client'] ?? null },
  });
  return {
    operation: String(token.payload['op']),
    client: (token.payload['client'] as string | null | undefined) ?? null,
    expires_at: token.expires_at.toISOString(),
  };
}
