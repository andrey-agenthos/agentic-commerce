import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, eq, schema } from '@commerce/db';
import { channelLink } from '../channels/links.js';
import type { CheckoutRow } from './store.js';

// F15 §8.11 recovery tokens (slice F15.10):
//   rcv1.<base64url(payload)>.<base64url(HMAC-SHA256(environment key, "rcv1." + payload))>
// The environment key is derived from the platform's recovery key (`CHECKOUT_RECOVERY_KEY`; the
// KMS-held per-environment secret of the spec), so a token never verifies in another environment.
// The checkout's `recovery_token` nonce is part of the payload: replacing it revokes every link.

export type RecoverySource = 'email' | 'sms' | 'push' | 'staff_link' | 'other';

export type RecoveryPayload = {
  c: string;
  n: string;
  src: RecoverySource;
  iat: number;
  exp: number;
};

/** Development key; production configures `CHECKOUT_RECOVERY_KEY`. */
export const DEVELOPMENT_RECOVERY_KEY = 'development-only-checkout-recovery-key!!';

const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url');

function keyOf(master: string, environmentId: string): Buffer {
  return createHmac('sha256', master).update(`checkout-recovery:${environmentId}`).digest();
}

export function signRecoveryToken(
  master: string,
  environmentId: string,
  payload: RecoveryPayload,
): string {
  const body = b64(JSON.stringify(payload));
  const mac = createHmac('sha256', keyOf(master, environmentId)).update(`rcv1.${body}`).digest();
  return `rcv1.${body}.${b64(mac)}`;
}

/** The payload of a well-signed token; `expired` when past `exp`; null when invalid. */
export function verifyRecoveryToken(
  master: string,
  environmentId: string,
  token: string,
  now: Date,
): { payload: RecoveryPayload; expired: boolean } | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'rcv1') return null;
  const [, body = '', mac = ''] = parts;
  const expected = createHmac('sha256', keyOf(master, environmentId))
    .update(`rcv1.${body}`)
    .digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload: RecoveryPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as RecoveryPayload;
  } catch {
    return null;
  }
  if (typeof payload.c !== 'string' || typeof payload.n !== 'string') return null;
  return { payload, expired: payload.exp * 1000 <= now.getTime() };
}

/** The checkout's recovery nonce, created on first use. */
export async function ensureRecoveryNonce(row: CheckoutRow): Promise<string> {
  if (row.recovery_token) return row.recovery_token;
  const nonce = randomBytes(16).toString('base64url');
  await db
    .update(schema.checkout)
    .set({ recovery_token: nonce })
    .where(eq(schema.checkout.id, row.id));
  return nonce;
}

/**
 * §8.11 `checkout.recovery_url`: the channel's `cart_recovery` template with a fresh token; null
 * when the channel has no template (the token alone is still valid for `checkout.recover`).
 */
export async function recoveryLink(
  row: CheckoutRow,
  source: RecoverySource,
  options: { master: string; ttlDays: number; now: Date; production: boolean },
): Promise<{ token: string; url: string | null }> {
  const nonce = await ensureRecoveryNonce(row);
  const iat = Math.floor(options.now.getTime() / 1000);
  const token = signRecoveryToken(options.master, row.environment_id, {
    c: row.id,
    n: nonce,
    src: source,
    iat,
    exp: iat + options.ttlDays * 24 * 3600,
  });
  const url = await channelLink(
    row.channel_id,
    'cart_recovery',
    { recovery_token: token },
    { locale: row.locale, production: options.production },
  );
  return { token, url };
}
