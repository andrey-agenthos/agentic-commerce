import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** 32 random bytes, base64url: the raw one-time token that only exists in the emailed link (F01 §5.6). */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What `user_token.token_hash` stores. */
export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/**
 * The CSRF token of a cookie session (06 AU-13, F04 §9.2.1): an HMAC of the session token, so it
 * needs no storage. The dashboard receives it with the sign-in response and sends it back in
 * `X-CSRF-Token` on every state-changing request.
 */
export function csrfTokenFor(sessionToken: string, secret: string): string {
  return createHmac('sha256', secret).update(`csrf:${sessionToken}`).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
