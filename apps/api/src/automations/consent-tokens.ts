import { createHmac, timingSafeEqual } from 'node:crypto';

// F19 §8.11 signed links of the consent flows (slice F19.8). One format for the three kinds:
//   u: unsubscribe link and List-Unsubscribe (BR-F19-76: no expiry)
//   p: preference center (90 days)
//   c: double opt-in confirmation (7 days)
// `v1.<base64url(json)>.<base64url(hmac)>`. The HMAC key is derived per environment from the
// platform key, so a token of one environment never verifies in another. The token carries the
// environment because the tracking host serves every environment (§9.11).

export type TokenKind = 'u' | 'p' | 'c';

export type ConsentTokenPayload = {
  k: TokenKind;
  /** Environment uuid. */
  e: string;
  /** Customer uuid. */
  c: string;
  /** Channel. */
  ch: string;
  /** Topic uuid (unsubscribe link of a topic message). */
  t?: string;
  /** Topic uuids of a confirmation. */
  ts?: string[];
  /** Message uuid (F19.11). */
  m?: string;
  /** Expiry, epoch seconds. */
  x?: number;
};

export const PREFERENCE_TOKEN_TTL_S = 90 * 24 * 3600;
export const CONFIRM_TOKEN_TTL_S = 7 * 24 * 3600;

/** Development key; production configures `MESSAGING_TOKEN_KEY`. */
export const DEVELOPMENT_MESSAGING_TOKEN_KEY = 'development-only-messaging-token-key!!';

const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url');

export function environmentKey(master: string, environmentId: string, purpose: string): Buffer {
  return createHmac('sha256', master).update(`${purpose}:${environmentId}`).digest();
}

export function signConsentToken(master: string, payload: ConsentTokenPayload): string {
  const body = b64(JSON.stringify(payload));
  const mac = createHmac('sha256', environmentKey(master, payload.e, 'consent-token'))
    .update(`v1.${body}`)
    .digest();
  return `v1.${body}.${b64(mac)}`;
}

/** The payload of a valid token of `kind` that has not expired; undefined otherwise. */
export function verifyConsentToken(
  master: string,
  token: string,
  kind: TokenKind,
  now: Date,
): ConsentTokenPayload | undefined {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return undefined;
  let payload: ConsentTokenPayload;
  try {
    payload = JSON.parse(
      Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'),
    ) as ConsentTokenPayload;
  } catch {
    return undefined;
  }
  if (typeof payload !== 'object' || typeof payload.e !== 'string' || typeof payload.c !== 'string')
    return undefined;
  if (!/^[0-9a-f-]{36}$/.test(payload.e) || !/^[0-9a-f-]{36}$/.test(payload.c)) return undefined;
  const expected = createHmac('sha256', environmentKey(master, payload.e, 'consent-token'))
    .update(`v1.${parts[1] ?? ''}`)
    .digest();
  const given = Buffer.from(parts[2] ?? '', 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  if (payload.k !== kind) return undefined;
  if (payload.x !== undefined && payload.x * 1000 < now.getTime()) return undefined;
  return payload;
}

/** The environment a token claims, before verification (to open its scope). */
export function tokenEnvironment(token: string): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as {
      e?: unknown;
    };
    return typeof payload.e === 'string' && /^[0-9a-f-]{36}$/.test(payload.e)
      ? payload.e
      : undefined;
  } catch {
    return undefined;
  }
}

/** BR-F19-75 / §5.26: HMAC of the normalised address, per environment. */
export function addressHash(master: string, environmentId: string, normalized: string): string {
  return createHmac('sha256', environmentKey(master, environmentId, 'address'))
    .update(normalized)
    .digest('hex');
}

/** `a***@gmail.com` / `+387 *** *** 456`. */
export function maskAddress(channel: string, normalized: string): string {
  if (channel === 'email') {
    const at = normalized.lastIndexOf('@');
    if (at <= 0) return '***';
    return `${normalized.slice(0, 1)}***${normalized.slice(at)}`;
  }
  if (normalized.length < 8) return '***';
  return `${normalized.slice(0, 4)} *** *** ${normalized.slice(-3)}`;
}
