import { hash, verify } from '@node-rs/argon2';
import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import * as common from '@zxcvbn-ts/language-common';
import * as english from '@zxcvbn-ts/language-en';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './constants.js';

/** BR-F01-11: argon2id, 64 MiB, three passes, one lane, 16-byte salt (the library's default). */
// `Algorithm` is an ambient const enum, which verbatimModuleSyntax cannot import: 2 is Argon2id.
const ARGON2 = { algorithm: 2 as never, memoryCost: 65_536, timeCost: 3, parallelism: 1 };

/** BR-F01-10: NFKC before hashing and before every check. */
export function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}

export function hashPassword(password: string): Promise<string> {
  return hash(normalizePassword(password), ARGON2);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, normalizePassword(password));
  } catch {
    // A hash this library cannot parse (legacy import, F14) is not a match.
    return false;
  }
}

/**
 * Better Auth's `emailAndPassword.password` option (06 AU-07): all hashing and verification goes
 * through our argon2id functions. Sign-up and password change validate the policy before they
 * reach the library, so `hash` never sees a password that was not checked.
 */
export const passwordHasher = {
  hash: (password: string) => hashPassword(password),
  verify: ({ hash: passwordHash, password }: { hash: string; password: string }) =>
    verifyPassword(passwordHash, password),
};

let zxcvbn: ZxcvbnFactory | undefined;
function strength(): ZxcvbnFactory {
  zxcvbn ??= new ZxcvbnFactory({
    dictionary: { ...common.dictionary, ...english.dictionary },
    graphs: common.adjacencyGraphs,
    translations: english.translations,
  });
  return zxcvbn;
}

export const PASSWORD_POLICY_REASONS = [
  'too_short',
  'too_long',
  'too_weak',
  'reused',
  'contains_email',
] as const;
export type PasswordPolicyReason = (typeof PASSWORD_POLICY_REASONS)[number];

export type PasswordPolicyInput = {
  password: string;
  email: string;
  fullName?: string | null;
  /** Argon2id hashes of the previous passwords (`user_account.password_history`). */
  history?: readonly string[];
};

/** Minimum zxcvbn score (BR-F01-10). */
export const PASSWORD_MIN_SCORE = 3;

/** The password rules of BR-F01-10 that need no network: length, strength, reuse, own email. */
export async function checkPasswordPolicy(
  input: PasswordPolicyInput,
): Promise<PasswordPolicyReason[]> {
  const password = normalizePassword(input.password);
  const reasons: PasswordPolicyReason[] = [];
  // Code points, not UTF-16 units (BR-F01-10).
  // eslint-disable-next-line @typescript-eslint/no-misused-spread -- BR-F01-10 counts code points on purpose
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) reasons.push('too_short');
  if (length > PASSWORD_MAX_LENGTH) reasons.push('too_long');

  const email = input.email.toLowerCase();
  const localPart = email.split('@')[0] ?? '';
  const lowered = password.toLowerCase();
  if (lowered.includes(email) || (localPart.length >= 4 && lowered.includes(localPart))) {
    reasons.push('contains_email');
  }

  if (length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH) {
    // zxcvbn is quadratic in the length; it only ever sees the permitted range.
    const userInputs = ['commerce', localPart, ...(input.fullName?.split(/\s+/) ?? [])].filter(
      (word) => word.length > 0,
    );
    if (strength().check(password, userInputs).score < PASSWORD_MIN_SCORE) reasons.push('too_weak');
  }

  for (const previous of input.history ?? []) {
    if (await verifyPassword(previous, input.password)) {
      reasons.push('reused');
      break;
    }
  }
  return reasons;
}
