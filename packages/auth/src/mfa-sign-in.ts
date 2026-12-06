import { ApiError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { rateLimited } from './abuse.js';
import { MFA_ATTEMPTS_PER_TOKEN, MFA_ATTEMPTS_PER_USER_HOUR } from './constants.js';
import {
  assessRisk,
  completeSignIn,
  hashCode,
  newSixDigitCode,
  type PendingSignIn,
  type SignInResult,
  type SignedInResult,
} from './establish.js';
import { authError } from './errors.js';
import type { RequestInfo } from './flows.js';
import { findFactor, loadUser, verifyRecoveryCode, verifyTotpFactor, type Account } from './mfa.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { deviceFrom } from './session.js';
import { findUsableToken, useToken } from './users.js';
import { beginAuthentication, verifyAssertion } from './webauthn.js';

// F01 §9.2 `auth.mfa_challenge`, `auth.mfa_verify`, `auth.passkey_options`, `auth.sign_in_passkey`.

type PendingToken = Awaited<ReturnType<typeof findUsableToken>>;

async function pendingToken(runtime: AuthRuntime, raw: string, request: RequestInfo) {
  const token = await findUsableToken(runtime, 'mfa_pending', raw);
  const pending = token.payload as unknown as PendingSignIn;
  // The token belongs to the browser that did the first step (a stolen token alone is no sign-in).
  const device = deviceFrom(runtime, request.cookieHeader);
  if (device.isNew || device.deviceId !== pending.deviceId) {
    throw authError('TOKEN_INVALID', { field: 'mfa_token' });
  }
  return { token, pending, user: await loadUser(token.user_account_id), device };
}

export async function mfaChallenge(
  runtime: AuthRuntime,
  input: { mfaToken: string; factorId: string },
  request: RequestInfo,
): Promise<{ challenge_id?: string; options?: Record<string, unknown>; sent_to?: string }> {
  const { token, user } = await pendingToken(runtime, input.mfaToken, request);
  const factorUuid = decodePublicId('mfa', input.factorId);
  const factor =
    factorUuid === undefined ? undefined : await findFactor(user.id, factorUuid, ['active']);
  if (!factor) throw new ApiError({ code: 'NOT_FOUND' });
  if (factor.type === 'webauthn') {
    const begun = await beginAuthentication(runtime, {
      userId: user.id,
      ip: request.client.ip,
      passwordless: false,
    });
    return {
      challenge_id: begun.challengeId,
      options: begun.options as unknown as Record<string, unknown>,
    };
  }
  if (factor.type === 'sms' && factor.sms_phone) {
    if (!runtime.smsMfaEnabled) throw authError('FEATURE_DISABLED');
    const gate = await runtime.abuse.consume(`auth:mfa-sms:${user.id}`, 60, 1);
    if (!gate.allowed) throw rateLimited(gate.retryAfterSeconds);
    const code = newSixDigitCode();
    await db
      .update(schema.userToken)
      .set({
        payload: sql`${schema.userToken.payload} || ${JSON.stringify({ sms_code_hash: hashCode(user.id, code) })}::jsonb`,
      })
      .where(eq(schema.userToken.id, token.id));
    await runtime.sms.send({ to: factor.sms_phone, text: code });
    return { sent_to: `${factor.sms_phone.slice(0, 3)} •••• ••${factor.sms_phone.slice(-2)}` };
  }
  return {};
}

export type MfaVerifyInput = {
  mfaToken: string;
  method: 'totp' | 'webauthn' | 'recovery_code' | 'sms' | 'email_code';
  code?: string | undefined;
  challengeId?: string | undefined;
  assertion?: Record<string, unknown> | undefined;
};

export type MfaVerifyOutcome =
  | { ok: true; result: SignedInResult }
  /** The caller commits what was written (the attempt counter) and then fails with `error`. */
  | { ok: false; error: ApiError };

/**
 * §9.2 `auth.mfa_verify`: five wrong attempts burn the token (BR-F01-21, AC-F01-10), twenty per
 * hour per user stop a spread-out guess. Success starts the session at assurance level 2.
 */
export async function mfaVerify(
  runtime: AuthRuntime,
  input: MfaVerifyInput,
  request: RequestInfo,
): Promise<MfaVerifyOutcome> {
  const { token, pending, user, device } = await pendingToken(runtime, input.mfaToken, request);
  const hourly = await runtime.abuse.consume(
    `auth:mfa-user:${user.id}`,
    3600,
    MFA_ATTEMPTS_PER_USER_HOUR,
  );
  if (!hourly.allowed) return { ok: false, error: rateLimited(hourly.retryAfterSeconds) };

  let mfaMethod: (typeof schema.MFA_METHODS)[number] = 'totp';
  let recoveryLeft: number | undefined;
  let proven = false;
  try {
    switch (input.method) {
      case 'totp': {
        if (pending.challenge !== 'factor') break;
        const factors = await db
          .select()
          .from(schema.userMfaFactor)
          .where(
            and(
              eq(schema.userMfaFactor.user_account_id, user.id),
              eq(schema.userMfaFactor.type, 'totp'),
              eq(schema.userMfaFactor.status, 'active'),
            ),
          );
        for (const factor of factors) {
          if (
            input.code &&
            (await verifyTotpFactor(runtime, factor, input.code, request.client.ip))
          ) {
            proven = true;
          }
        }
        mfaMethod = 'totp';
        break;
      }
      case 'recovery_code': {
        if (pending.challenge !== 'factor') break;
        const left = input.code
          ? await verifyRecoveryCode(runtime, user, input.code, request)
          : null;
        if (left !== null) {
          proven = true;
          recoveryLeft = left;
        }
        mfaMethod = 'recovery_code';
        break;
      }
      case 'webauthn': {
        if (pending.challenge !== 'factor' || !input.challengeId || !input.assertion) break;
        const verified = await verifyAssertion(runtime, {
          challengeId: input.challengeId,
          assertion: input.assertion,
          userId: user.id,
          passwordless: false,
          ip: request.client.ip,
        });
        proven = verified.userId === user.id;
        mfaMethod = 'webauthn';
        break;
      }
      case 'email_code': {
        if (pending.challenge !== 'email_code' || !input.code || !pending.codeHash) break;
        proven = hashCode(user.id, input.code) === pending.codeHash;
        mfaMethod = 'sms';
        break;
      }
      case 'sms': {
        if (!runtime.smsMfaEnabled) break;
        const hash = token.payload['sms_code_hash'];
        proven =
          typeof hash === 'string' &&
          input.code !== undefined &&
          hashCode(user.id, input.code) === hash;
        mfaMethod = 'sms';
        break;
      }
    }
  } catch (error) {
    // A malformed assertion or an unknown credential is a failed attempt like any other.
    if (!(error instanceof ApiError)) throw error;
    proven = false;
  }

  if (!proven) {
    const [row] = await db
      .update(schema.userToken)
      .set({ attempts: sql`${schema.userToken.attempts} + 1` })
      .where(eq(schema.userToken.id, token.id))
      .returning({ attempts: schema.userToken.attempts });
    const attempts = row?.attempts ?? MFA_ATTEMPTS_PER_TOKEN;
    const burned = attempts >= MFA_ATTEMPTS_PER_TOKEN;
    if (burned) {
      await db
        .update(schema.userToken)
        .set({ consumed_at: runtime.now() })
        .where(and(eq(schema.userToken.id, token.id), isNull(schema.userToken.consumed_at)));
    }
    await recordSecurityEvent({
      type: 'login.failed',
      severity: 'warning',
      outcome: 'failure',
      userId: user.id,
      authMethod: input.method,
      failureCode: 'MFA_INVALID_CODE',
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      deviceId: device.deviceId,
      actorId: user.id,
      details: { attempts, burned },
    });
    const left = Math.max(0, MFA_ATTEMPTS_PER_TOKEN - attempts);
    return {
      ok: false,
      error: burned
        ? authError('TOKEN_EXPIRED', { field: 'mfa_token', details: { attempts_left: 0 } })
        : authError('MFA_INVALID_CODE', { field: 'code', details: { attempts_left: left } }),
    };
  }
  await useToken(runtime, token.id);
  const result = await completeSignIn(runtime, {
    user,
    method: pending.method,
    remember: pending.remember,
    device: { deviceId: pending.deviceId, isNew: false },
    request,
    risk: pending.risk,
    // The emailed code of a suspicious sign-in proves the mailbox, not a second factor (BR-F01-47).
    aal: input.method === 'email_code' ? 1 : 2,
    ...(input.method === 'email_code' ? {} : { mfaMethod }),
    passwordChangeRequired: pending.passwordChangeRequired,
    returnTo: pending.returnTo,
  });
  return { ok: true, result: { ...result, recoveryCodesRemaining: recoveryLeft } };
}

// ---------------------------------------------------------------------------------------------
// Passkey sign-in (AAL2 on its own, BR-F01-31, AC-F01-11)
// ---------------------------------------------------------------------------------------------

export async function passkeyOptions(runtime: AuthRuntime, request: RequestInfo) {
  const gate = await runtime.abuse.consume(`auth:passkey-options:${request.client.ip}`, 300, 30);
  if (!gate.allowed) throw rateLimited(gate.retryAfterSeconds);
  const begun = await beginAuthentication(runtime, {
    userId: null,
    ip: request.client.ip,
    passwordless: true,
  });
  return {
    challenge_id: begun.challengeId,
    options: begun.options as unknown as Record<string, unknown>,
  };
}

export async function signInPasskey(
  runtime: AuthRuntime,
  input: { challengeId: string; assertion: Record<string, unknown>; remember: boolean },
  request: RequestInfo,
): Promise<{ ok: true; result: SignedInResult } | { ok: false; error: ApiError }> {
  const device = deviceFrom(runtime, request.cookieHeader);
  const fail = async (code: 'INVALID_CREDENTIALS' | 'ACCOUNT_DISABLED', user?: Account) => {
    await recordSecurityEvent({
      type: 'login.failed',
      severity: 'warning',
      outcome: 'failure',
      userId: user?.id ?? null,
      authMethod: 'passkey',
      failureCode: code,
      ip: request.client.ip,
      userAgent: request.client.userAgent,
      deviceId: device.deviceId,
      actorId: user?.id ?? null,
    });
    return { ok: false as const, error: authError(code) };
  };
  let verified;
  try {
    verified = await verifyAssertion(runtime, {
      challengeId: input.challengeId,
      assertion: input.assertion,
      userId: null,
      passwordless: true,
      ip: request.client.ip,
    });
  } catch (error) {
    const code = error instanceof ApiError ? error.items[0]?.code : undefined;
    if (code === 'MFA_INVALID_CODE' || code === 'TOKEN_INVALID' || code === 'TOKEN_EXPIRED') {
      return fail('INVALID_CREDENTIALS');
    }
    throw error;
  }
  const user = await loadUser(verified.userId);
  if (user.status === 'disabled') return fail('ACCOUNT_DISABLED', user);
  if (user.status === 'deleted') return fail('INVALID_CREDENTIALS');
  const risk = await assessRisk(runtime, user.id, device.deviceId, request.client.ip);
  const result = await completeSignIn(runtime, {
    user,
    method: 'passkey',
    remember: input.remember,
    device,
    request,
    risk,
    aal: 2,
    mfaMethod: 'passkey',
    passwordChangeRequired: false,
  });
  return { ok: true, result };
}

export type { PendingToken, SignInResult };
export { encodePublicId };
