import { db, schema } from '@commerce/db';
import { eq } from 'drizzle-orm';
import { PASSWORD_HISTORY } from './constants.js';
import { hashPassword } from './password.js';
import { findCredential } from './users.js';

type Account = typeof schema.userAccount.$inferSelect;

/** The hashes the no-reuse rule compares a new password with: the current one and the history (BR-F01-10). */
export async function passwordHistoryOf(user: Account): Promise<string[]> {
  const credential = await findCredential(user.id);
  return [
    ...(credential?.password_hash ? [credential.password_hash] : []),
    ...user.password_history,
  ];
}

/**
 * Stores a new password (already checked against the policy): argon2id into the `credential`
 * identity, which is created for users that had none ("Set a password", BR-F01-15), the old hash
 * into `password_history` (newest last, at most 5), and the flags a new password clears.
 */
export async function storePassword(user: Account, password: string, now: Date): Promise<void> {
  const hash = await hashPassword(password);
  const credential = await findCredential(user.id);
  const history = [
    ...user.password_history,
    ...(credential?.password_hash ? [credential.password_hash] : []),
  ].slice(-PASSWORD_HISTORY);

  if (credential) {
    await db
      .update(schema.userIdentity)
      .set({ password_hash: hash })
      .where(eq(schema.userIdentity.id, credential.id));
  } else {
    await db.insert(schema.userIdentity).values({
      user_account_id: user.id,
      provider: 'credential',
      provider_subject: user.id,
      password_hash: hash,
    });
  }
  await db
    .update(schema.userAccount)
    .set({
      password_set_at: now,
      password_history: history,
      must_change_password: false,
      failed_login_count: 0,
      locked_until: null,
    })
    .where(eq(schema.userAccount.id, user.id));
}

/**
 * Makes the password unusable without deleting the login method: a compromised password must not
 * work any more, and the user sets a new one through the reset flow (BR-F01-04 revert).
 */
export async function invalidatePassword(userId: string): Promise<void> {
  const credential = await findCredential(userId);
  if (!credential) return;
  await db
    .update(schema.userIdentity)
    .set({ password_hash: null })
    .where(eq(schema.userIdentity.id, credential.id));
}

/** `203.0.113.77` → `203.0.113.0/24`: what an email or a per-org event may show of an address. */
export function maskIp(ip: string): string {
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}::/48`;
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.0/24` : 'unknown';
}
