import { db, schema } from '@commerce/db';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { EMAIL_VERIFY_TTL_SECONDS } from './constants.js';
import { authError } from './errors.js';
import type { AuthRuntime } from './runtime.js';
import { generateToken, hashToken } from './tokens.js';

/** The user holding an email, if any. Deleted users do not hold their email any more (BR-F01-01). */
export async function findUserByEmail(email: string) {
  const [user] = await db
    .select()
    .from(schema.userAccount)
    .where(and(eq(schema.userAccount.email, email), ne(schema.userAccount.status, 'deleted')))
    .limit(1);
  return user;
}

export async function findCredential(userId: string) {
  const [credential] = await db
    .select()
    .from(schema.userIdentity)
    .where(
      and(
        eq(schema.userIdentity.user_account_id, userId),
        eq(schema.userIdentity.provider, 'credential'),
      ),
    )
    .limit(1);
  return credential;
}

/**
 * Issues an email verification token and returns the raw value for the emailed link. A new token
 * ends the unconsumed ones of the same purpose (F01 §5.6). `deviceId` binds the later automatic
 * sign-in to the browser that signed up (`auth.verify_email`).
 */
export async function issueVerificationToken(
  runtime: AuthRuntime,
  input: { userId: string; email: string; deviceId: string; ip: string },
): Promise<string> {
  const now = runtime.now();
  await db
    .update(schema.userToken)
    .set({ consumed_at: now })
    .where(
      and(
        eq(schema.userToken.user_account_id, input.userId),
        eq(schema.userToken.purpose, 'email_verification'),
        isNull(schema.userToken.consumed_at),
      ),
    );
  const token = generateToken();
  await db.insert(schema.userToken).values({
    user_account_id: input.userId,
    purpose: 'email_verification',
    token_hash: hashToken(token),
    email: input.email,
    payload: { device_id: input.deviceId },
    requested_ip: input.ip,
    expires_at: new Date(now.getTime() + EMAIL_VERIFY_TTL_SECONDS * 1000),
  });
  return token;
}

export function verificationLink(runtime: AuthRuntime, token: string): string {
  return `${runtime.dashboardBaseUrl}/verify-email?token=${encodeURIComponent(token)}`;
}

/** Purposes whose newest token replaces the unconsumed older ones (F01 §5.6). */
const SUPERSEDING_PURPOSES: ReadonlySet<string> = new Set([
  'password_reset',
  'magic_link',
  'email_verification',
  'email_change',
]);

/** Issues a one-time token of any purpose; returns the raw value for the emailed link and the row id. */
export async function issueUserToken(
  runtime: AuthRuntime,
  input: {
    userId: string;
    purpose: schema.UserTokenPurpose;
    ttlSeconds: number;
    ip: string;
    email?: string;
    payload?: Record<string, unknown>;
    sessionId?: string;
  },
): Promise<{ token: string; id: string }> {
  const now = runtime.now();
  if (SUPERSEDING_PURPOSES.has(input.purpose)) {
    await supersedeTokens(runtime, input.userId, input.purpose);
  }
  const token = generateToken();
  const [row] = await db
    .insert(schema.userToken)
    .values({
      user_account_id: input.userId,
      purpose: input.purpose,
      token_hash: hashToken(token),
      email: input.email ?? null,
      payload: input.payload ?? {},
      session_id: input.sessionId ?? null,
      requested_ip: input.ip,
      expires_at: new Date(now.getTime() + input.ttlSeconds * 1000),
    })
    .returning({ id: schema.userToken.id });
  if (!row) throw new Error('The token was not stored.');
  return { token, id: row.id };
}

/** Ends the unconsumed tokens of one purpose for a user (F01 §5.6). */
export async function supersedeTokens(
  runtime: AuthRuntime,
  userId: string,
  purpose: schema.UserTokenPurpose,
): Promise<void> {
  await db
    .update(schema.userToken)
    .set({ consumed_at: runtime.now() })
    .where(
      and(
        eq(schema.userToken.user_account_id, userId),
        eq(schema.userToken.purpose, purpose),
        isNull(schema.userToken.consumed_at),
      ),
    );
}

export type UsableToken = typeof schema.userToken.$inferSelect & { user_account_id: string };

/**
 * Finds a token that can still be used without using it up: for flows that validate the rest of
 * the request first (a password policy, say) and must not burn the link on a typo. Unknown,
 * wrong-purpose, used and ownerless tokens are `TOKEN_INVALID`, an old one is `TOKEN_EXPIRED`.
 */
export async function findUsableToken(
  runtime: AuthRuntime,
  purpose: schema.UserTokenPurpose,
  rawToken: string,
): Promise<UsableToken> {
  const [token] = await db
    .select()
    .from(schema.userToken)
    .where(
      and(
        eq(schema.userToken.token_hash, hashToken(rawToken)),
        eq(schema.userToken.purpose, purpose),
      ),
    )
    .limit(1);
  if (!token || token.consumed_at !== null || token.user_account_id === null) {
    throw authError('TOKEN_INVALID', { field: 'token' });
  }
  if (token.expires_at <= runtime.now()) throw authError('TOKEN_EXPIRED', { field: 'token' });
  return { ...token, user_account_id: token.user_account_id };
}

/** Uses a token up exactly once (compare-and-set on `consumed_at`); a lost race is `TOKEN_INVALID`. */
export async function useToken(runtime: AuthRuntime, tokenId: string): Promise<void> {
  const consumed = await db
    .update(schema.userToken)
    .set({ consumed_at: runtime.now() })
    .where(and(eq(schema.userToken.id, tokenId), isNull(schema.userToken.consumed_at)))
    .returning({ id: schema.userToken.id });
  if (consumed.length === 0) throw authError('TOKEN_INVALID', { field: 'token' });
}

/** `findUsableToken` and `useToken` in one step. */
export async function consumeUserToken(
  runtime: AuthRuntime,
  purpose: schema.UserTokenPurpose,
  rawToken: string,
): Promise<UsableToken> {
  const token = await findUsableToken(runtime, purpose, rawToken);
  await useToken(runtime, token.id);
  return token;
}
