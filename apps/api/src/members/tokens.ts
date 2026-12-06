import { createHash, randomBytes } from 'node:crypto';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** 32 random bytes as base62 (BR-F02-21, §5.1 ownership transfer). Only `hashToken(token)` is stored. */
export function generateToken(): string {
  let value = BigInt(`0x${randomBytes(32).toString('hex')}`);
  let out = '';
  while (value > 0n) {
    out = BASE62.charAt(Number(value % 62n)) + out;
    value /= 62n;
  }
  return out.padStart(43, '0');
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}
