import { db, schema } from '@commerce/db';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { EMAIL_VERIFY_TTL_SECONDS } from './constants.js';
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
