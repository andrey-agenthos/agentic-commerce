import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding: the form authenticator apps ask for. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31] ?? '';
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31] ?? '';
  return out;
}

export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text.replace(/[\s=-]/g, '').toUpperCase()) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error('Not a base32 string.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 160-bit secret (BR-F01-30). */
export function generateTotpSecret(): Buffer {
  return randomBytes(20);
}

export type TotpParams = {
  algorithm?: 'sha1' | 'sha256';
  digits?: number;
  periodSeconds?: number;
};

/** RFC 4226 HOTP. */
export function hotp(
  secret: Buffer,
  counter: number,
  algorithm: 'sha1' | 'sha256' = 'sha1',
  digits = 6,
): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac(algorithm, secret).update(message).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 15;
  const binary =
    (((hmac[offset] ?? 0) & 127) << 24) |
    ((hmac[offset + 1] ?? 0) << 16) |
    ((hmac[offset + 2] ?? 0) << 8) |
    (hmac[offset + 3] ?? 0);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The RFC 6238 time step of an instant. */
export function totpStep(now: Date, periodSeconds = 30): number {
  return Math.floor(now.getTime() / 1000 / periodSeconds);
}

/**
 * The time step `code` matches within one step of drift either way (BR-F01-30: t-1, t, t+1), or
 * null. The caller records the step and rejects any step at or below the last accepted one.
 */
export function matchTotp(
  secret: Buffer,
  code: string,
  now: Date,
  params: TotpParams = {},
): number | null {
  const digits = params.digits ?? 6;
  if (!new RegExp(`^[0-9]{${String(digits)}}$`).test(code)) return null;
  const step = totpStep(now, params.periodSeconds ?? 30);
  let found: number | null = null;
  for (const candidate of [step - 1, step, step + 1]) {
    const expected = Buffer.from(hotp(secret, candidate, params.algorithm ?? 'sha1', digits));
    // Every candidate is compared, so the time taken does not tell which step matched.
    if (timingSafeEqual(expected, Buffer.from(code)) && found === null) found = candidate;
  }
  return found;
}

/** `otpauth://totp/Commerce:<email>?secret=…&issuer=Commerce` (BR-F01-30). */
export function otpauthUri(input: {
  issuer: string;
  account: string;
  secretBase32: string;
}): string {
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  return `otpauth://totp/${label}?secret=${input.secretBase32}&issuer=${encodeURIComponent(input.issuer)}`;
}
