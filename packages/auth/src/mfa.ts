import { ApiError, encodePublicId } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import { and, asc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import { MAX_WEBAUTHN_FACTORS, PENDING_FACTOR_TTL_SECONDS } from './constants.js';
import { authError } from './errors.js';
import type { RequestInfo } from './flows.js';
import {
  deleteRecoveryCodes,
  hasRecoveryCodes,
  recoveryCodesRemaining,
  replaceRecoveryCodes,
  useRecoveryCode,
} from './recovery-codes.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { revokeUserSessions } from './session.js';
import { base32Decode, base32Encode, generateTotpSecret, matchTotp, otpauthUri } from './totp.js';
import { publishUserEvent } from './user-events.js';
import { finishRegistration, beginRegistration, userHandleOf } from './webauthn.js';

export type Account = typeof schema.userAccount.$inferSelect;
export type FactorRow = typeof schema.userMfaFactor.$inferSelect;

/** The factor as the API shows it (`MfaFactorSchema`). */
export function factorDto(factor: FactorRow) {
  return {
    id: encodePublicId('mfa', factor.id),
    type: factor.type,
    name: factor.name,
    is_passwordless: factor.is_passwordless,
    backed_up: factor.type === 'webauthn' ? factor.webauthn_backed_up : null,
    created_at: factor.created_at.toISOString(),
    last_used_at: factor.last_used_at?.toISOString() ?? null,
  };
}

export async function loadUser(userId: string): Promise<Account> {
  const [user] = await db
    .select()
    .from(schema.userAccount)
    .where(eq(schema.userAccount.id, userId))
    .limit(1);
  if (!user) throw authError('SESSION_EXPIRED');
  return user;
}

export function activeFactorsOf(userId: string): Promise<FactorRow[]> {
  return db
    .select()
    .from(schema.userMfaFactor)
    .where(
      and(
        eq(schema.userMfaFactor.user_account_id, userId),
        eq(schema.userMfaFactor.status, 'active'),
      ),
    )
    .orderBy(asc(schema.userMfaFactor.created_at));
}

/** The summaries of the sign-in challenge (§9.2 example). */
export function factorSummaries(factors: readonly FactorRow[]) {
  return factors.map((f) => ({
    id: encodePublicId('mfa', f.id),
    type: f.type,
    name: f.name,
  }));
}

export async function findFactor(userId: string, factorId: string, statuses?: string[]) {
  const [factor] = await db
    .select()
    .from(schema.userMfaFactor)
    .where(
      and(
        eq(schema.userMfaFactor.id, factorId),
        eq(schema.userMfaFactor.user_account_id, userId),
        statuses
          ? inArray(schema.userMfaFactor.status, statuses as ('pending' | 'active' | 'disabled')[])
          : undefined,
      ),
    )
    .limit(1);
  return factor;
}

/** `mfa_enabled` is a cache: true iff the user has an active factor (§5.1). */
export async function refreshMfaCache(userId: string): Promise<{ enabled: boolean }> {
  const factors = await activeFactorsOf(userId);
  const user = await loadUser(userId);
  const stillDefault = factors.some((f) => f.id === user.mfa_default_factor_id);
  await db
    .update(schema.userAccount)
    .set({
      mfa_enabled: factors.length > 0,
      mfa_default_factor_id: stillDefault ? user.mfa_default_factor_id : (factors[0]?.id ?? null),
    })
    .where(eq(schema.userAccount.id, userId));
  return { enabled: factors.length > 0 };
}

/** Pending factors older than 30 minutes are dropped (§5.4); run on enrolment and by the sweeper. */
export async function dropStalePendingFactors(
  runtime: AuthRuntime,
  userId?: string,
): Promise<void> {
  const cutoff = new Date(runtime.now().getTime() - PENDING_FACTOR_TTL_SECONDS * 1000);
  await db
    .delete(schema.userMfaFactor)
    .where(
      and(
        eq(schema.userMfaFactor.status, 'pending'),
        lt(schema.userMfaFactor.created_at, cutoff),
        userId === undefined ? undefined : eq(schema.userMfaFactor.user_account_id, userId),
      ),
    );
}

/** What happens when a factor turns active (§8.7 `on_first_factor_activated`). Returns recovery codes for the first one. */
export async function onFactorActivated(
  runtime: AuthRuntime,
  user: Account,
  factor: FactorRow,
  request: RequestInfo,
): Promise<string[] | undefined> {
  const codes = (await hasRecoveryCodes(user.id)) ? undefined : await replaceRecoveryCodes(user.id);
  await db
    .update(schema.userAccount)
    .set({
      mfa_enabled: true,
      mfa_default_factor_id: user.mfa_default_factor_id ?? factor.id,
    })
    .where(eq(schema.userAccount.id, user.id));
  await recordSecurityEvent({
    type: 'mfa.factor_added',
    severity: 'warning',
    userId: user.id,
    authMethod: factor.type,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: {
      factor_id: encodePublicId('mfa', factor.id),
      type: factor.type,
      passwordless: factor.is_passwordless,
    },
  });
  await publishUserEvent(runtime, {
    type: 'user.mfa_factor_added',
    userId: user.id,
    perOrg: true,
    request,
    data: {
      factor_id: encodePublicId('mfa', factor.id),
      type: factor.type,
      is_passwordless: factor.is_passwordless,
      mfa_enabled: true,
    },
  });
  await runtime.mailer.send({
    template: 'mfa_factor_added',
    to: user.email,
    locale: user.dashboard_language,
    params: {
      factor_name: factor.name,
      factor_type: factor.type,
      security_url: `${runtime.dashboardBaseUrl}/account/security`,
    },
  });
  return codes;
}

// ---------------------------------------------------------------------------------------------
// TOTP
// ---------------------------------------------------------------------------------------------

export async function totpEnrollStart(runtime: AuthRuntime, user: Account) {
  await dropStalePendingFactors(runtime, user.id);
  const active = (await activeFactorsOf(user.id)).find((f) => f.type === 'totp');
  if (active) throw new ApiError({ code: 'CONFLICT', details: { reason: 'totp_already_active' } });
  // A user starts over by starting again: older pending TOTP setups are dropped.
  await db
    .delete(schema.userMfaFactor)
    .where(
      and(
        eq(schema.userMfaFactor.user_account_id, user.id),
        eq(schema.userMfaFactor.type, 'totp'),
        eq(schema.userMfaFactor.status, 'pending'),
      ),
    );
  const secret = generateTotpSecret();
  const base32 = base32Encode(secret);
  const [factor] = await db
    .insert(schema.userMfaFactor)
    .values({
      user_account_id: user.id,
      type: 'totp',
      status: 'pending',
      name: 'Authenticator app',
      totp_secret_ref: await runtime.vault.seal(base32),
      totp_algorithm: 'sha1',
      totp_digits: 6,
      totp_period_seconds: 30,
    })
    .returning();
  if (!factor) throw new Error('The factor was not stored.');
  const uri = otpauthUri({ issuer: 'Commerce', account: user.email, secretBase32: base32 });
  return {
    factor_id: encodePublicId('mfa', factor.id),
    secret_base32: base32,
    otpauth_uri: uri,
    qr_svg: await QRCode.toString(uri, { type: 'svg', margin: 1 }),
  };
}

/** §8.5: compare-and-set of the time step blocks replay, also between concurrent requests. */
export async function verifyTotpFactor(
  runtime: AuthRuntime,
  factor: FactorRow,
  code: string,
  ip: string,
): Promise<boolean> {
  if (factor.type !== 'totp' || factor.totp_secret_ref === null) return false;
  const secret = base32Decode(await runtime.vault.open(factor.totp_secret_ref));
  const step = matchTotp(secret, code, runtime.now(), {
    algorithm: factor.totp_algorithm ?? 'sha1',
    digits: factor.totp_digits ?? 6,
    periodSeconds: factor.totp_period_seconds ?? 30,
  });
  if (step === null) return false;
  const updated = await db
    .update(schema.userMfaFactor)
    .set({ totp_last_used_step: step, last_used_at: runtime.now(), last_used_ip: ip })
    .where(
      and(
        eq(schema.userMfaFactor.id, factor.id),
        sql`(${schema.userMfaFactor.totp_last_used_step} IS NULL OR ${schema.userMfaFactor.totp_last_used_step} < ${step})`,
      ),
    )
    .returning({ id: schema.userMfaFactor.id });
  return updated.length === 1;
}

export async function totpEnrollVerify(
  runtime: AuthRuntime,
  user: Account,
  input: { factorId: string; code: string; name?: string | undefined },
  request: RequestInfo,
) {
  const factor = await findFactor(user.id, input.factorId, ['pending']);
  if (factor?.type !== 'totp') throw authError('TOKEN_INVALID', { field: 'factor_id' });
  if (factor.created_at.getTime() + PENDING_FACTOR_TTL_SECONDS * 1000 < runtime.now().getTime()) {
    await db.delete(schema.userMfaFactor).where(eq(schema.userMfaFactor.id, factor.id));
    throw authError('TOKEN_EXPIRED', { field: 'factor_id' });
  }
  if (!(await verifyTotpFactor(runtime, factor, input.code, request.client.ip))) {
    throw authError('MFA_INVALID_CODE', { field: 'code' });
  }
  const [active] = await db
    .update(schema.userMfaFactor)
    .set({ status: 'active', ...(input.name === undefined ? {} : { name: input.name }) })
    .where(eq(schema.userMfaFactor.id, factor.id))
    .returning();
  if (!active) throw new Error('The factor was not activated.');
  const codes = await onFactorActivated(runtime, user, active, request);
  return { factor: factorDto(active), ...(codes ? { recovery_codes: codes } : {}) };
}

// ---------------------------------------------------------------------------------------------
// WebAuthn registration
// ---------------------------------------------------------------------------------------------

export async function webauthnRegisterStart(
  runtime: AuthRuntime,
  user: Account,
  kind: 'security_key' | 'passkey',
  request: RequestInfo,
) {
  const count = (await activeFactorsOf(user.id)).filter((f) => f.type === 'webauthn').length;
  if (count >= MAX_WEBAUTHN_FACTORS) {
    throw new ApiError({
      code: 'INVALID',
      details: { reason: 'too_many_webauthn_factors', max: MAX_WEBAUTHN_FACTORS },
    });
  }
  const begun = await beginRegistration(runtime, {
    userId: user.id,
    email: user.email,
    displayName: user.full_name,
    kind,
    ip: request.client.ip,
  });
  return {
    challenge_id: begun.challengeId,
    options: begun.options as unknown as Record<string, unknown>,
  };
}

export async function webauthnRegisterFinish(
  runtime: AuthRuntime,
  user: Account,
  input: { challengeId: string; credential: unknown; name: string },
  request: RequestInfo,
) {
  const verified = await finishRegistration(runtime, {
    userId: user.id,
    challengeId: input.challengeId,
    credential: input.credential,
  });
  const taken = await db
    .select({ id: schema.userMfaFactor.id })
    .from(schema.userMfaFactor)
    .where(eq(schema.userMfaFactor.webauthn_credential_id, verified.credentialId))
    .limit(1);
  if (taken.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'credential' });
  // The handle is the same for all of a user's credentials (§5.4).
  const handle = await userHandleOf(user.id);
  const [factor] = await db
    .insert(schema.userMfaFactor)
    .values({
      user_account_id: user.id,
      type: 'webauthn',
      status: 'active',
      name: input.name,
      webauthn_credential_id: verified.credentialId,
      webauthn_public_key: verified.publicKey,
      webauthn_sign_count: verified.counter,
      webauthn_aaguid: verified.aaguid,
      webauthn_transports: verified.transports,
      webauthn_backup_eligible: verified.backupEligible,
      webauthn_backed_up: verified.backedUp,
      webauthn_user_handle:
        Buffer.compare(handle, verified.userHandle) === 0 ? handle : verified.userHandle,
      is_passwordless: verified.kind === 'passkey',
    })
    .returning();
  if (!factor) throw new Error('The factor was not stored.');
  const codes = await onFactorActivated(runtime, user, factor, request);
  return { factor: factorDto(factor), ...(codes ? { recovery_codes: codes } : {}) };
}

// ---------------------------------------------------------------------------------------------
// SMS (flagged off, BR-F01-33)
// ---------------------------------------------------------------------------------------------

export function requireSmsEnabled(runtime: AuthRuntime): void {
  if (!runtime.smsMfaEnabled) throw authError('FEATURE_DISABLED');
}

// ---------------------------------------------------------------------------------------------
// Rename, default, remove, recovery codes
// ---------------------------------------------------------------------------------------------

export async function renameFactor(userId: string, factorId: string, name: string) {
  const [factor] = await db
    .update(schema.userMfaFactor)
    .set({ name })
    .where(
      and(
        eq(schema.userMfaFactor.id, factorId),
        eq(schema.userMfaFactor.user_account_id, userId),
        ne(schema.userMfaFactor.status, 'disabled'),
      ),
    )
    .returning();
  if (!factor) throw new ApiError({ code: 'NOT_FOUND' });
  return factorDto(factor);
}

export async function setDefaultFactor(userId: string, factorId: string): Promise<void> {
  const factor = await findFactor(userId, factorId, ['active']);
  if (!factor) throw new ApiError({ code: 'NOT_FOUND' });
  await db
    .update(schema.userAccount)
    .set({ mfa_default_factor_id: factor.id })
    .where(eq(schema.userAccount.id, userId));
}

/**
 * Whether removing `factor` would leave the user without the second factor an organization that
 * requires MFA (past its grace period) demands (BR-F01-34), or without a way to sign in.
 */
export type RemovalGuard = {
  /** Names of organizations that require MFA past grace for this user; empty when none. */
  organizationsRequiringMfa(userId: string): Promise<string[]>;
};

export async function removeFactor(
  runtime: AuthRuntime,
  user: Account,
  factorId: string,
  currentSessionId: string,
  guard: RemovalGuard,
  request: RequestInfo,
): Promise<void> {
  const factor = await findFactor(user.id, factorId, ['active', 'pending']);
  if (!factor) throw new ApiError({ code: 'NOT_FOUND' });
  const active = await activeFactorsOf(user.id);
  const remaining = active.filter((f) => f.id !== factor.id);
  if (factor.status === 'active' && remaining.length === 0) {
    const required = await guard.organizationsRequiringMfa(user.id);
    if (required.length > 0) {
      throw authError('MFA_ENROLLMENT_REQUIRED', { details: { organizations: required } });
    }
  }
  if (factor.is_passwordless && factor.status === 'active') {
    // BR-F01-20: the last passkey cannot go when it is the only way to sign in.
    const [credential] = await db
      .select({ hash: schema.userIdentity.password_hash })
      .from(schema.userIdentity)
      .where(
        and(
          eq(schema.userIdentity.user_account_id, user.id),
          eq(schema.userIdentity.provider, 'credential'),
        ),
      )
      .limit(1);
    const otherPasskey = remaining.some((f) => f.is_passwordless);
    if (!otherPasskey && !credential?.hash) throw authError('LAST_LOGIN_METHOD');
  }
  await db.delete(schema.userMfaFactor).where(eq(schema.userMfaFactor.id, factor.id));
  if (factor.status !== 'active') return;
  const after = await refreshMfaCache(user.id);
  if (!after.enabled) await deleteRecoveryCodes(user.id);
  const revoked = await revokeUserSessions(
    user.id,
    'user_revoked',
    { type: 'user', id: user.id },
    runtime.now(),
    currentSessionId,
  );
  await recordSecurityEvent({
    type: 'mfa.factor_removed',
    severity: 'warning',
    userId: user.id,
    authMethod: factor.type,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: {
      factor_id: encodePublicId('mfa', factor.id),
      type: factor.type,
      sessions_revoked: revoked,
    },
  });
  await publishUserEvent(runtime, {
    type: 'user.mfa_factor_removed',
    userId: user.id,
    perOrg: true,
    request,
    data: {
      factor_id: encodePublicId('mfa', factor.id),
      type: factor.type,
      is_passwordless: factor.is_passwordless,
      mfa_enabled: after.enabled,
    },
  });
  await runtime.mailer.send({
    template: 'mfa_factor_removed',
    to: user.email,
    locale: user.dashboard_language,
    params: {
      factor_name: factor.name,
      factor_type: factor.type,
      security_url: `${runtime.dashboardBaseUrl}/account/security`,
    },
  });
}

export async function regenerateRecoveryCodes(
  runtime: AuthRuntime,
  user: Account,
  currentSessionId: string,
  request: RequestInfo,
) {
  if (!user.mfa_enabled)
    throw new ApiError({ code: 'STATE_TRANSITION', details: { reason: 'no_mfa' } });
  const codes = await replaceRecoveryCodes(user.id);
  // BR-F01-44: the other sessions end, this one stays.
  await revokeUserSessions(
    user.id,
    'user_revoked',
    { type: 'user', id: user.id },
    runtime.now(),
    currentSessionId,
  );
  await recordSecurityEvent({
    type: 'mfa.recovery_codes_regenerated',
    severity: 'warning',
    userId: user.id,
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
  });
  await publishUserEvent(runtime, {
    type: 'user.recovery_codes_regenerated',
    userId: user.id,
    request,
    data: {},
  });
  return { codes, generated_at: runtime.now().toISOString() };
}

/** §8.8: a used code emails the user how many are left and logs `mfa.recovery_code_used`. */
export async function verifyRecoveryCode(
  runtime: AuthRuntime,
  user: Account,
  input: string,
  request: RequestInfo,
): Promise<number | null> {
  const remaining = await useRecoveryCode(user.id, input, request.client.ip, runtime.now());
  if (remaining === null) return null;
  await recordSecurityEvent({
    type: 'mfa.recovery_code_used',
    severity: 'warning',
    userId: user.id,
    authMethod: 'recovery_code',
    ip: request.client.ip,
    userAgent: request.client.userAgent,
    actorId: user.id,
    details: { remaining },
  });
  await runtime.mailer.send({
    template: 'recovery_code_used',
    to: user.email,
    locale: user.dashboard_language,
    params: {
      remaining: String(remaining),
      security_url: `${runtime.dashboardBaseUrl}/account/security`,
    },
  });
  return remaining;
}

export { recoveryCodesRemaining };
