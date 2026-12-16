import { randomInt } from 'node:crypto';

// F13 §5.9, §7.2, §8.8.1, §8.9: code normalization, the random code alphabets, pattern rendering
// with a CSPRNG and the derived code state.

export const CHARSETS = {
  /** 0-9 A-Z without I L O U. */
  crockford32: '0123456789ABCDEFGHJKMNPQRSTVWXYZ',
  /** A-Z 0-9 without 0 O 1 I. */
  alnum_upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
  digits: '0123456789',
} as const;
export type Charset = keyof typeof CHARSETS;

/** §8.8.1: trimmed, internal spaces removed, upper-case; null when a character is not allowed. */
export function normalizeCode(raw: string): string | null {
  const code = raw.trim().replaceAll(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9_-]+$/.test(code)) return null;
  return code;
}

export const validCodeLength = (code: string) => code.length >= 4 && code.length <= 64;

/** The pattern of `prefix + random(length) + suffix` when no explicit pattern is given. */
export function patternOf(params: {
  pattern?: string | null | undefined;
  prefix?: string | null | undefined;
  suffix?: string | null | undefined;
  length?: number | null | undefined;
}): string {
  if (params.pattern) return params.pattern;
  return `${params.prefix ?? ''}${'#'.repeat(params.length ?? 10)}${params.suffix ?? ''}`;
}

export const randomSlots = (pattern: string) => Array.from(pattern.matchAll(/#/g)).length;

/** |charset| ^ slots; the space must hold 100 × quantity (§8.9, CODE_SPACE_TOO_SMALL). */
export function codeSpace(charset: Charset, slots: number): bigint {
  return BigInt(CHARSETS[charset].length) ** BigInt(slots);
}

/** The fewest random characters whose space holds 100 × quantity. */
export function minRandomChars(charset: Charset, quantity: number): number {
  const need = 100n * BigInt(quantity);
  let slots = 1;
  while (codeSpace(charset, slots) < need) slots += 1;
  return slots;
}

/** One code: every `#` a random character of the charset (crypto.randomInt). */
export function renderCode(pattern: string, charset: Charset): string {
  const alphabet = CHARSETS[charset];
  let out = '';
  for (const char of pattern)
    out += char === '#' ? (alphabet[randomInt(alphabet.length)] ?? '') : char;
  return out;
}

export type CodeState = 'inactive' | 'not_started' | 'expired' | 'used_up' | 'available';

/** §7.2: inactive → not_started → expired → used_up → available. */
export function codeState(
  code: {
    is_active: boolean;
    starts_at: Date | null;
    expires_at: Date | null;
    max_uses: number | null;
    use_count: number;
  },
  voucher: { status: string; starts_at: Date | null; ends_at: Date | null },
  now: Date,
): CodeState {
  if (!code.is_active) return 'inactive';
  const starts = code.starts_at ?? voucher.starts_at;
  if (starts !== null && new Date(starts).getTime() > now.getTime()) return 'not_started';
  const ends = code.expires_at ?? voucher.ends_at;
  if (
    voucher.status === 'ended' ||
    voucher.status === 'archived' ||
    (ends !== null && new Date(ends).getTime() <= now.getTime())
  ) {
    return 'expired';
  }
  if (code.max_uses !== null && code.use_count >= code.max_uses) return 'used_up';
  return 'available';
}
