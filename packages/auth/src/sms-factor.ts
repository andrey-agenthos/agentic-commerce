import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { rateLimited } from './abuse.js';
import { EMAIL_OTP_MAX_ATTEMPTS, EMAIL_OTP_TTL_SECONDS } from './constants.js';
import { hashCode, newSixDigitCode } from './establish.js';
import { authError } from './errors.js';
import type { RequestInfo } from './flows.js';
import {
  activeFactorsOf,
  factorDto,
  findFactor,
  onFactorActivated,
  requireSmsEnabled,
  type Account,
} from './mfa.js';
import type { AuthRuntime } from './runtime.js';
import { issueUserToken } from './users.js';

const SMS_ENROLL_KIND = 'sms_enroll';

function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)} •••• ••${phone.slice(-2)}`;
}

/**
 * `me.mfa_sms_enroll_start` (BR-F01-33): SMS is a backup behind the platform flag and never the
 * only factor, so another one must exist already. One text per minute per user.
 */
export async function smsEnrollStart(
  runtime: AuthRuntime,
  user: Account,
  phone: string,
  request: RequestInfo,
): Promise<{ factor_id: string; sent_to: string }> {
  requireSmsEnabled(runtime);
  const active = await activeFactorsOf(user.id);
  if (!active.some((f) => f.type !== 'sms')) {
    throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'needs_other_factor' } });
  }
  if (active.some((f) => f.type === 'sms')) {
    throw new ApiError({ code: 'CONFLICT', details: { reason: 'sms_already_active' } });
  }
  const gate = await runtime.abuse.consume(`auth:mfa-sms-enroll:${user.id}`, 60, 1);
  if (!gate.allowed) {
    throw rateLimited(gate.retryAfterSeconds);
  }
  await db
    .delete(schema.userMfaFactor)
    .where(
      and(
        eq(schema.userMfaFactor.user_account_id, user.id),
        eq(schema.userMfaFactor.type, 'sms'),
        eq(schema.userMfaFactor.status, 'pending'),
      ),
    );
  const [factor] = await db
    .insert(schema.userMfaFactor)
    .values({
      user_account_id: user.id,
      type: 'sms',
      status: 'pending',
      name: 'SMS',
      sms_phone: phone,
    })
    .returning();
  if (!factor) throw new Error('The factor was not stored.');
  const code = newSixDigitCode();
  await issueUserToken(runtime, {
    userId: user.id,
    purpose: 'email_otp',
    ttlSeconds: EMAIL_OTP_TTL_SECONDS,
    ip: request.client.ip,
    payload: {
      kind: SMS_ENROLL_KIND,
      factor_id: factor.id,
      code_hash: hashCode(user.id, code),
      attempts: 0,
    },
  });
  await runtime.sms.send({ to: phone, text: code });
  return { factor_id: encodePublicId('mfa', factor.id), sent_to: maskPhone(phone) };
}

export async function smsEnrollVerify(
  runtime: AuthRuntime,
  user: Account,
  input: { factorId: string; code: string },
  request: RequestInfo,
) {
  requireSmsEnabled(runtime);
  const factor = await findFactor(user.id, input.factorId, ['pending']);
  if (factor?.type !== 'sms') throw authError('TOKEN_INVALID', { field: 'factor_id' });
  const [token] = await db
    .select()
    .from(schema.userToken)
    .where(
      and(
        eq(schema.userToken.user_account_id, user.id),
        eq(schema.userToken.purpose, 'email_otp'),
        isNull(schema.userToken.consumed_at),
        sql`${schema.userToken.payload}->>'kind' = ${SMS_ENROLL_KIND}`,
        sql`${schema.userToken.payload}->>'factor_id' = ${factor.id}`,
      ),
    )
    .limit(1);
  if (!token || token.expires_at <= runtime.now())
    throw authError('TOKEN_EXPIRED', { field: 'code' });
  const attempts = Number(token.payload['attempts'] ?? 0) + 1;
  const ok = token.payload['code_hash'] === hashCode(user.id, input.code.trim());
  if (!ok) {
    await db
      .update(schema.userToken)
      .set({
        payload: sql`${schema.userToken.payload} || ${JSON.stringify({ attempts })}::jsonb`,
        ...(attempts >= EMAIL_OTP_MAX_ATTEMPTS ? { consumed_at: runtime.now() } : {}),
      })
      .where(eq(schema.userToken.id, token.id));
    throw authError('MFA_INVALID_CODE', { field: 'code' });
  }
  await db
    .update(schema.userToken)
    .set({ consumed_at: runtime.now() })
    .where(eq(schema.userToken.id, token.id));
  const [active] = await db
    .update(schema.userMfaFactor)
    .set({ status: 'active', last_used_at: runtime.now() })
    .where(eq(schema.userMfaFactor.id, factor.id))
    .returning();
  if (!active) throw new Error('The factor was not activated.');
  await onFactorActivated(runtime, user, active, request);
  return { factor: factorDto(active) };
}
