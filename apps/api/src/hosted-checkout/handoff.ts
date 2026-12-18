import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { customerError } from '@commerce/contracts';
import type { Redis } from 'ioredis';

// F30 §8.2, §8.3 handoff tokens: `hco1.` + base64url(claims) + `.` + base64url(HMAC-SHA256)
// with a per-environment key derived from the platform secret. Stateless; single use through
// the `jti` (§5.4).

export const TOKEN_PREFIX = 'hco1.';
export const HANDOFF_TTL_MS = 10 * 60_000;
/** Longer than the token, so a replay inside its validity is always caught. */
export const NONCE_TTL_SECONDS = 15 * 60;

export type HandoffClaims = {
  v: number;
  env: string;
  ch: string;
  c: string;
  cu: string | null;
  vid: string | null;
  sid: string | null;
  cn: string | null;
  rt: string | null;
  lc: string | null;
  jti: string;
  iat: number;
  exp: number;
};

const b64 = (value: Buffer | string) => Buffer.from(value).toString('base64url');

export function handoffKey(secret: string, environmentId: string): Buffer {
  return createHmac('sha256', secret).update(`hosted-checkout-handoff:${environmentId}`).digest();
}

export function newJti(): string {
  return randomBytes(16).toString('base64url');
}

export function signHandoff(key: Buffer, claims: HandoffClaims): string {
  const body = b64(JSON.stringify(claims));
  return `${TOKEN_PREFIX}${body}.${b64(createHmac('sha256', key).update(body).digest())}`;
}

const tokenError = (code: 'INVALID_TOKEN' | 'TOKEN_EXPIRED') => customerError(code, 'token');

/** Verifies signature, version and expiry; the caller checks environment and checkout. */
export function verifyHandoff(key: Buffer, token: string, now: Date): HandoffClaims {
  if (!token.startsWith(TOKEN_PREFIX)) throw tokenError('INVALID_TOKEN');
  const [body, signature, extra] = token.slice(TOKEN_PREFIX.length).split('.');
  if (!body || !signature || extra !== undefined) throw tokenError('INVALID_TOKEN');
  const expected = createHmac('sha256', key).update(body).digest();
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw tokenError('INVALID_TOKEN');
  }
  let claims: HandoffClaims;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as HandoffClaims;
  } catch {
    throw tokenError('INVALID_TOKEN');
  }
  if (claims.v !== 1) throw tokenError('INVALID_TOKEN');
  if (claims.exp * 1000 <= now.getTime()) throw tokenError('TOKEN_EXPIRED');
  return claims;
}

/** Remembers used `jti`s: true the first time, false on a replay. */
export interface HandoffNonces {
  claim(jti: string): Promise<boolean>;
}

export class RedisHandoffNonces implements HandoffNonces {
  constructor(private readonly redis: Redis) {}
  async claim(jti: string): Promise<boolean> {
    const set = await this.redis.set(`handoff:${jti}`, '1', 'EX', NONCE_TTL_SECONDS, 'NX');
    return set === 'OK';
  }
}

/** One process (development, tests); entries expire with the token. */
export class MemoryHandoffNonces implements HandoffNonces {
  private readonly used = new Map<string, number>();
  constructor(private readonly now: () => Date = () => new Date()) {}
  claim(jti: string): Promise<boolean> {
    const at = this.now().getTime();
    for (const [key, until] of this.used) if (until <= at) this.used.delete(key);
    if (this.used.has(jti)) return Promise.resolve(false);
    this.used.set(jti, at + NONCE_TTL_SECONDS * 1000);
    return Promise.resolve(true);
  }
}
