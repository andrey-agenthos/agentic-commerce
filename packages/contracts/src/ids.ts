import { v7 as uuidv7 } from 'uuid';

// ASCII order (digits, upper, lower), so fixed-width encodings sort like the UUIDs they encode.
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** 62^22 > 2^128 > 62^21, so 22 characters hold any UUID. */
const BASE62_WIDTH = 22;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A UUID as 22 base62 characters (01 §3). */
export function encodeBase62(uuid: string): string {
  if (!UUID_PATTERN.test(uuid)) throw new TypeError(`Not a UUID: "${uuid}"`);
  let rest = BigInt(`0x${uuid.replaceAll('-', '')}`);
  let out = '';
  while (rest > 0n) {
    out = ALPHABET.charAt(Number(rest % 62n)) + out;
    rest /= 62n;
  }
  return out.padStart(BASE62_WIDTH, '0');
}

/** The UUID behind 22 base62 characters, or undefined when the text is not one. */
export function decodeBase62(text: string): string | undefined {
  if (text.length !== BASE62_WIDTH) return undefined;
  let value = 0n;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return undefined;
    value = value * 62n + BigInt(digit);
  }
  if (value >= 1n << 128n) return undefined;
  const hex = value.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The public form of a primary key: `<prefix>_<base62 uuid>` (prefixes: 02-entity-registry.md). */
export function encodePublicId(prefix: string, uuid: string): string {
  return `${prefix}_${encodeBase62(uuid)}`;
}

/** The raw UUID behind a public id of the given prefix, or undefined for any other text. */
export function decodePublicId(prefix: string, publicId: string): string | undefined {
  const head = `${prefix}_`;
  return publicId.startsWith(head) ? decodeBase62(publicId.slice(head.length)) : undefined;
}

/** `req_<base62 uuidv7>`, returned in X-Request-Id and used as the events' correlation id (BR-F04-40). */
export function newRequestId(): string {
  return encodePublicId('req', uuidv7());
}

const CLIENT_REQUEST_ID_PATTERN = /^[ -~]{1,128}$/;

/** A client-supplied X-Request-Id: 1 to 128 printable ASCII characters (BR-F04-40). */
export function isValidClientRequestId(value: string): boolean {
  return CLIENT_REQUEST_ID_PATTERN.test(value);
}
