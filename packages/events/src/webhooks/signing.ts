import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Standard Webhooks signing (F04 §8.13). */

export function generateWebhookSecret(): { secret: string; hint: string } {
  const secret = `whsec_${randomBytes(32).toString('base64')}`;
  return { secret, hint: secret.slice(-4) };
}

function secretBytes(secret: string): Buffer {
  return Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
}

export function signPayload(
  secret: string,
  webhookId: string,
  timestamp: number,
  body: string,
): string {
  const mac = createHmac('sha256', secretBytes(secret))
    .update(`${webhookId}.${String(timestamp)}.${body}`)
    .digest('base64');
  return `v1,${mac}`;
}

/** The `webhook-signature` header: one `v1,` signature per secret (two during a rotation overlap). */
export function signatureHeader(
  secrets: readonly string[],
  webhookId: string,
  timestamp: number,
  body: string,
): string {
  return secrets.map((secret) => signPayload(secret, webhookId, timestamp, body)).join(' ');
}

/** The receiver's check, documented in §8.13; used by the test sender and the tests. */
export function verifySignature(
  secrets: readonly string[],
  headers: { id: string; timestamp: string; signature: string },
  body: string,
  now: number = Math.floor(Date.now() / 1000),
): boolean {
  const timestamp = Number.parseInt(headers.timestamp, 10);
  if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > 300) return false;
  for (const secret of secrets) {
    const expected = Buffer.from(signPayload(secret, headers.id, timestamp, body));
    for (const candidate of headers.signature.split(' ')) {
      const given = Buffer.from(candidate);
      if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
    }
  }
  return false;
}

/** The signature as stored in `request_headers`: `v1,…<last 6>` (§5.12). */
export function redactSignature(header: string): string {
  return header
    .split(' ')
    .map((part) => `v1,…${part.slice(-6)}`)
    .join(' ');
}
