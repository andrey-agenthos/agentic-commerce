import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { db, schema } from '@commerce/db';
import { and, eq } from 'drizzle-orm';
import { WEBAUTHN_CHALLENGE_TTL_SECONDS } from './constants.js';
import { authError } from './errors.js';
import type { AuthRuntime } from './runtime.js';
import { recordSecurityEvent } from './security-events.js';
import { issueUserToken, useToken } from './users.js';
import { ApiError } from '@commerce/contracts';

// F01 §8.7 and BR-F01-31: relying party = the platform auth domain, attestation `none`, algorithms
// ES256 (-7), EdDSA (-8) and RS256 (-257). The ceremony state is a `webauthn_challenge` token whose
// raw value is the `challenge_id`; it works once and for five minutes.
export const WEBAUTHN_ALGORITHMS = [-7, -8, -257];

type Factor = typeof schema.userMfaFactor.$inferSelect;

export function toB64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

/** A random-looking but stable handle is not needed: 32 random bytes per user, reused (§5.4). */
export async function userHandleOf(userId: string): Promise<Buffer> {
  const [existing] = await db
    .select({ handle: schema.userMfaFactor.webauthn_user_handle })
    .from(schema.userMfaFactor)
    .where(
      and(
        eq(schema.userMfaFactor.user_account_id, userId),
        eq(schema.userMfaFactor.type, 'webauthn'),
      ),
    )
    .limit(1);
  if (existing?.handle) return existing.handle;
  const { randomBytes } = await import('node:crypto');
  return randomBytes(32);
}

export async function activeWebauthnFactors(userId: string): Promise<Factor[]> {
  return db
    .select()
    .from(schema.userMfaFactor)
    .where(
      and(
        eq(schema.userMfaFactor.user_account_id, userId),
        eq(schema.userMfaFactor.type, 'webauthn'),
        eq(schema.userMfaFactor.status, 'active'),
      ),
    );
}

/** The `challenge_id` the browser sends back: the raw token. */
export async function beginRegistration(
  runtime: AuthRuntime,
  input: {
    userId: string;
    email: string;
    displayName: string | null;
    kind: 'security_key' | 'passkey';
    ip: string;
  },
) {
  const existing = await activeWebauthnFactors(input.userId);
  const handle = await userHandleOf(input.userId);
  const options = await generateRegistrationOptions({
    rpName: runtime.webauthn.rpName,
    rpID: runtime.webauthn.rpId,
    userName: input.email,
    userDisplayName: input.displayName ?? input.email,
    userID: new Uint8Array(handle),
    attestationType: 'none',
    timeout: WEBAUTHN_CHALLENGE_TTL_SECONDS * 1000,
    supportedAlgorithmIDs: WEBAUTHN_ALGORITHMS,
    excludeCredentials: existing.flatMap((f) =>
      f.webauthn_credential_id
        ? [
            {
              id: toB64(f.webauthn_credential_id),
              ...(f.webauthn_transports ? { transports: f.webauthn_transports } : {}),
            },
          ]
        : [],
    ),
    authenticatorSelection:
      input.kind === 'passkey'
        ? { residentKey: 'required', userVerification: 'required' }
        : { residentKey: 'discouraged', userVerification: 'preferred' },
  });
  const { token } = await issueUserToken(runtime, {
    userId: input.userId,
    purpose: 'webauthn_challenge',
    ttlSeconds: WEBAUTHN_CHALLENGE_TTL_SECONDS,
    ip: input.ip,
    payload: {
      type: 'registration',
      kind: input.kind,
      challenge: options.challenge,
      user_handle: toB64(handle),
    },
  });
  return { challengeId: token, options };
}

export type VerifiedRegistration = {
  credentialId: Buffer;
  publicKey: Buffer;
  counter: number;
  aaguid: string | null;
  transports: string[] | null;
  backupEligible: boolean;
  backedUp: boolean;
  userHandle: Buffer;
  kind: 'security_key' | 'passkey';
};

export async function finishRegistration(
  runtime: AuthRuntime,
  input: { userId: string; challengeId: string; credential: unknown },
): Promise<VerifiedRegistration> {
  const token = await findChallenge(runtime, input.challengeId);
  if (token.user_account_id !== input.userId || token.payload['type'] !== 'registration') {
    throw authError('TOKEN_INVALID', { field: 'challenge_id' });
  }
  await useToken(runtime, token.id);
  const kind = token.payload['kind'] === 'passkey' ? 'passkey' : 'security_key';
  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response: input.credential as RegistrationResponseJSON,
      expectedChallenge: String(token.payload['challenge']),
      expectedOrigin: [...runtime.webauthn.origins],
      expectedRPID: runtime.webauthn.rpId,
      requireUserVerification: kind === 'passkey',
    });
  } catch {
    throw new ApiError({ code: 'INVALID', field: 'credential', details: { reason: 'webauthn' } });
  }
  if (!verified.verified)
    throw new ApiError({ code: 'INVALID', field: 'credential', details: { reason: 'webauthn' } });
  const { credential, aaguid, credentialDeviceType, credentialBackedUp } =
    verified.registrationInfo;
  return {
    credentialId: Buffer.from(credential.id, 'base64url'),
    publicKey: Buffer.from(credential.publicKey),
    counter: credential.counter,
    aaguid:
      /^[0-9a-f-]{36}$/i.test(aaguid) && aaguid !== '00000000-0000-0000-0000-000000000000'
        ? aaguid
        : null,
    transports: credential.transports ?? null,
    backupEligible: credentialDeviceType === 'multiDevice',
    backedUp: credentialBackedUp,
    userHandle: Buffer.from(String(token.payload['user_handle']), 'base64url'),
    kind,
  };
}

/** A challenge for authentication: 2FA / step-up (the user's credentials) or passwordless (discoverable). */
export async function beginAuthentication(
  runtime: AuthRuntime,
  input: { userId: string | null; ip: string; passwordless: boolean },
) {
  const factors = input.userId === null ? [] : await activeWebauthnFactors(input.userId);
  const options = await generateAuthenticationOptions({
    rpID: runtime.webauthn.rpId,
    timeout: WEBAUTHN_CHALLENGE_TTL_SECONDS * 1000,
    userVerification: input.passwordless ? 'required' : 'preferred',
    allowCredentials: input.passwordless
      ? []
      : factors.flatMap((f) =>
          f.webauthn_credential_id
            ? [
                {
                  id: toB64(f.webauthn_credential_id),
                  ...(f.webauthn_transports ? { transports: f.webauthn_transports } : {}),
                },
              ]
            : [],
        ),
  });
  // A passwordless challenge belongs to nobody yet; the token still needs an owner column value.
  const { createHash, randomBytes } = await import('node:crypto');
  const raw = randomBytes(32).toString('base64url');
  await db.insert(schema.userToken).values({
    user_account_id: input.userId,
    purpose: 'webauthn_challenge',
    token_hash: createHash('sha256').update(raw).digest(),
    payload: {
      type: 'authentication',
      passwordless: input.passwordless,
      challenge: options.challenge,
    },
    requested_ip: input.ip,
    expires_at: new Date(runtime.now().getTime() + WEBAUTHN_CHALLENGE_TTL_SECONDS * 1000),
  });
  return { challengeId: raw, options };
}

/**
 * §8.7 `webauthn_auth_finish`: uses the challenge up, finds the credential, verifies the assertion
 * and the signature counter. Throws `MFA_INVALID_CODE` for anything wrong; a counter that does not
 * advance logs `mfa.clone_suspected`. Returns the factor and its user.
 */
export async function verifyAssertion(
  runtime: AuthRuntime,
  input: {
    challengeId: string;
    assertion: unknown;
    /** Set for second-factor and step-up use: the credential must belong to this user. */
    userId: string | null;
    passwordless: boolean;
    ip: string;
  },
): Promise<{ factor: Factor; userId: string; userVerified: boolean }> {
  const token = await findChallenge(runtime, input.challengeId);
  if (token.payload['type'] !== 'authentication')
    throw authError('TOKEN_INVALID', { field: 'challenge_id' });
  if (token.payload['passwordless'] !== input.passwordless) {
    throw authError('TOKEN_INVALID', { field: 'challenge_id' });
  }
  if (input.userId !== null && token.user_account_id !== input.userId) {
    throw authError('TOKEN_INVALID', { field: 'challenge_id' });
  }
  await useToken(runtime, token.id);

  const response = input.assertion as AuthenticationResponseJSON;
  const credentialId =
    typeof response?.id === 'string' ? Buffer.from(response.id, 'base64url') : undefined;
  if (!credentialId) throw authError('MFA_INVALID_CODE');
  const [factor] = await db
    .select()
    .from(schema.userMfaFactor)
    .where(
      and(
        eq(schema.userMfaFactor.webauthn_credential_id, credentialId),
        eq(schema.userMfaFactor.status, 'active'),
      ),
    )
    .limit(1);
  if (!factor?.webauthn_public_key) throw authError('MFA_INVALID_CODE');
  if (input.userId !== null && factor.user_account_id !== input.userId)
    throw authError('MFA_INVALID_CODE');
  if (input.passwordless) {
    if (!factor.is_passwordless) throw authError('MFA_INVALID_CODE');
    const handle = response.response?.userHandle;
    if (
      typeof handle !== 'string' ||
      factor.webauthn_user_handle === null ||
      toB64(factor.webauthn_user_handle) !== handle
    ) {
      throw authError('MFA_INVALID_CODE');
    }
  }

  let verified;
  try {
    verified = await verifyAuthenticationResponse({
      response,
      expectedChallenge: String(token.payload['challenge']),
      expectedOrigin: [...runtime.webauthn.origins],
      expectedRPID: runtime.webauthn.rpId,
      requireUserVerification: input.passwordless,
      credential: {
        id: toB64(factor.webauthn_credential_id as Buffer),
        publicKey: new Uint8Array(factor.webauthn_public_key),
        counter: factor.webauthn_sign_count ?? 0,
        ...(factor.webauthn_transports ? { transports: factor.webauthn_transports as never } : {}),
      },
    });
  } catch {
    // A counter that did not advance is how a cloned authenticator shows (BR-F01-31).
    await recordSecurityEvent({
      type: 'mfa.clone_suspected',
      severity: 'critical',
      outcome: 'failure',
      userId: factor.user_account_id,
      authMethod: 'webauthn',
      ip: input.ip,
      actorId: factor.user_account_id,
      details: { factor_id: factor.id },
    });
    throw authError('MFA_INVALID_CODE');
  }
  if (!verified.verified) throw authError('MFA_INVALID_CODE');

  const now = runtime.now();
  await db
    .update(schema.userMfaFactor)
    .set({
      webauthn_sign_count: verified.authenticationInfo.newCounter,
      webauthn_backed_up: verified.authenticationInfo.credentialBackedUp,
      last_used_at: now,
      last_used_ip: input.ip,
    })
    .where(eq(schema.userMfaFactor.id, factor.id));
  return {
    factor,
    userId: factor.user_account_id,
    userVerified: verified.authenticationInfo.userVerified,
  };
}

/** A challenge token, with or without an owner (a passwordless sign-in has none yet). */
async function findChallenge(runtime: AuthRuntime, raw: string) {
  const { createHash } = await import('node:crypto');
  const [row] = await db
    .select()
    .from(schema.userToken)
    .where(
      and(
        eq(schema.userToken.token_hash, createHash('sha256').update(raw).digest()),
        eq(schema.userToken.purpose, 'webauthn_challenge'),
      ),
    )
    .limit(1);
  if (!row || row.consumed_at !== null) throw authError('TOKEN_INVALID', { field: 'challenge_id' });
  if (row.expires_at <= runtime.now()) throw authError('TOKEN_EXPIRED', { field: 'challenge_id' });
  return row;
}
