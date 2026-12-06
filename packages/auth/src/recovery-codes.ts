import { randomInt, randomUUID } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { db, schema } from '@commerce/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { RECOVERY_CODE_COUNT } from './constants.js';

// BR-F01-32, §5.5, §8.8. Codes are `xxxxx-xxxxx` over the Crockford base32 alphabet; the table
// holds argon2id hashes of the normalized code at low cost (m = 19 MiB, t = 2), because a code
// carries 50 bits of entropy and the attempt limits do the rest.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ARGON2_LOW = { algorithm: 2 as never, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function generateRecoveryCode(): string {
  let code = '';
  for (let i = 0; i < 10; i += 1) code += ALPHABET[randomInt(0, ALPHABET.length)] ?? '';
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

/** Uppercase, no spaces or hyphens, and Crockford's look-alikes folded: O to 0, I and L to 1. */
export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

/** Replaces the user's codes with a new batch and returns the plain codes, once. */
export async function replaceRecoveryCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  const batch = randomUUID();
  const rows = await Promise.all(
    codes.map(async (code) => ({
      user_account_id: userId,
      batch_id: batch,
      code_hash: await hash(normalizeRecoveryCode(code), ARGON2_LOW),
    })),
  );
  await db
    .delete(schema.userRecoveryCode)
    .where(eq(schema.userRecoveryCode.user_account_id, userId));
  await db.insert(schema.userRecoveryCode).values(rows);
  return codes;
}

export async function deleteRecoveryCodes(userId: string): Promise<void> {
  await db
    .delete(schema.userRecoveryCode)
    .where(eq(schema.userRecoveryCode.user_account_id, userId));
}

export async function recoveryCodesRemaining(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.userRecoveryCode)
    .where(
      and(
        eq(schema.userRecoveryCode.user_account_id, userId),
        isNull(schema.userRecoveryCode.used_at),
      ),
    );
  return row?.n ?? 0;
}

export async function hasRecoveryCodes(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.userRecoveryCode.id })
    .from(schema.userRecoveryCode)
    .where(eq(schema.userRecoveryCode.user_account_id, userId))
    .limit(1);
  return row !== undefined;
}

/**
 * §8.8: finds the unused code that matches and uses it with a compare-and-set, so two requests
 * cannot spend one code twice. Returns the number of codes left, or null for no match.
 */
export async function useRecoveryCode(
  userId: string,
  input: string,
  ip: string,
  now: Date,
): Promise<number | null> {
  const normalized = normalizeRecoveryCode(input);
  if (!/^[0-9A-Z]{10}$/.test(normalized)) return null;
  const unused = await db
    .select()
    .from(schema.userRecoveryCode)
    .where(
      and(
        eq(schema.userRecoveryCode.user_account_id, userId),
        isNull(schema.userRecoveryCode.used_at),
      ),
    );
  for (const code of unused) {
    let matches: boolean;
    try {
      matches = await verify(code.code_hash, normalized);
    } catch {
      matches = false;
    }
    if (!matches) continue;
    const used = await db
      .update(schema.userRecoveryCode)
      .set({ used_at: now, used_ip: ip })
      .where(and(eq(schema.userRecoveryCode.id, code.id), isNull(schema.userRecoveryCode.used_at)))
      .returning({ id: schema.userRecoveryCode.id });
    if (used.length === 0) return null;
    return unused.length - 1;
  }
  return null;
}
