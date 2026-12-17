import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { environmentKey } from './consent-tokens.js';

// F19 §8.12.3–8.12.4 tracking links of one message (slice F19.11): the open pixel
// `/o/{token}.gif`, the click redirect `/c/{token}` and the view-in-browser page `/v/{token}`.
// Compact so a rewritten link stays short: base64url of
//   kind (1 byte: o|c|v) · environment uuid (16) · message uuid (16) · link index (1) · HMAC (16)
// The HMAC key is derived per environment like the consent tokens (§8.11.2), so the token names
// its environment and never verifies in another one. No expiry: links in old emails keep working
// (the body of `/v/` is gone after the retention).

export type MessageTokenKind = 'o' | 'c' | 'v';
export type MessageTokenPayload = {
  kind: MessageTokenKind;
  environmentId: string;
  messageId: string;
  /** Link index of a click token (0 otherwise). */
  index: number;
};

const KINDS: Record<MessageTokenKind, number> = { o: 1, c: 2, v: 3 };
const uuidBytes = (uuid: string) => Buffer.from(uuid.replaceAll('-', ''), 'hex');
const uuidOf = (bytes: Buffer) => {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

function mac(master: string, environmentId: string, body: Buffer): Buffer {
  return createHmac('sha256', environmentKey(master, environmentId, 'message-token'))
    .update(body)
    .digest()
    .subarray(0, 16);
}

export function signMessageToken(master: string, payload: MessageTokenPayload): string {
  const body = Buffer.concat([
    Buffer.from([KINDS[payload.kind]]),
    uuidBytes(payload.environmentId),
    uuidBytes(payload.messageId),
    Buffer.from([payload.index & 0xff]),
  ]);
  return Buffer.concat([body, mac(master, payload.environmentId, body)]).toString('base64url');
}

/** The payload of a valid token of `kind`; undefined otherwise. */
export function verifyMessageToken(
  master: string,
  token: string,
  kind: MessageTokenKind,
): MessageTokenPayload | undefined {
  if (!/^[A-Za-z0-9_-]{60,80}$/.test(token)) return undefined;
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.length !== 50 || bytes[0] !== KINDS[kind]) return undefined;
  const body = bytes.subarray(0, 34);
  const environmentId = uuidOf(bytes.subarray(1, 17));
  const expected = mac(master, environmentId, body);
  const given = bytes.subarray(34);
  if (!timingSafeEqual(given, expected)) return undefined;
  return {
    kind,
    environmentId,
    messageId: uuidOf(bytes.subarray(17, 33)),
    index: bytes[33] ?? 0,
  };
}

// ---------------------------------------------------------------------------------------------
// §5.21 `to_address` is PII and stored encrypted (AES-256-GCM, key per environment).

export function sealAddress(master: string, environmentId: string, address: string): string {
  const key = environmentKey(master, environmentId, 'message-address');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(address, 'utf8'), cipher.final()]);
  return `a1.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')}`;
}

export function openAddress(
  master: string,
  environmentId: string,
  sealed: string | null,
): string | null {
  if (!sealed?.startsWith('a1.')) return null;
  try {
    const bytes = Buffer.from(sealed.slice(3), 'base64url');
    const key = environmentKey(master, environmentId, 'message-address');
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
