import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
} from 'node:crypto';
import { CHARSETS } from './codes.js';

// F13 §8.11.1 gift card codes: generation (CSPRNG, Crockford base32, ≥ 80 bits), normalization of
// typed codes, the per-environment lookup hash (HMAC-SHA256 with a pepper) and the encrypted copy
// that lets staff reveal or resend a code (BR-F13-34).

/** Where the code pepper and encryption key of an environment come from (F04 KMS stand-in). */
export interface GiftCardKeys {
  /** HMAC-SHA256 of the normalized code with the environment's pepper: the lookup key. */
  hash(environmentId: string, normalized: string): Buffer;
  /** The display code, encrypted with the environment's key. */
  seal(environmentId: string, code: string): Buffer;
  open(environmentId: string, sealed: Buffer): string;
}

/** Used when GIFT_CARD_SECRET_KEY is unset; production refuses to start without a real one. */
export const DEVELOPMENT_GIFT_CARD_KEY = 'development-only-gift-card-secret-key!';

const VERSION = 1;

/**
 * Keys derived (HKDF-SHA-256) per environment from one platform secret: AES-256-GCM for the stored
 * code, HMAC for the lookup. A KMS adapter replaces this behind the same three methods; a pepper
 * rotation keeps the old pepper for lookups until a re-hash job finishes (§8.11.1).
 */
export class DerivedGiftCardKeys implements GiftCardKeys {
  readonly #secret: string;
  readonly #cache = new Map<string, { pepper: Buffer; key: Buffer }>();

  constructor(secret: string = DEVELOPMENT_GIFT_CARD_KEY) {
    this.#secret = secret;
  }

  #keys(environmentId: string) {
    let keys = this.#cache.get(environmentId);
    if (!keys) {
      keys = {
        pepper: Buffer.from(
          hkdfSync('sha256', this.#secret, environmentId, 'gift_card.code_hash', 32),
        ),
        key: Buffer.from(
          hkdfSync('sha256', this.#secret, environmentId, 'gift_card.code_ciphertext', 32),
        ),
      };
      this.#cache.set(environmentId, keys);
    }
    return keys;
  }

  hash(environmentId: string, normalized: string): Buffer {
    return createHmac('sha256', this.#keys(environmentId).pepper).update(normalized).digest();
  }

  seal(environmentId: string, code: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#keys(environmentId).key, iv);
    const body = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
  }

  open(environmentId: string, sealed: Buffer): string {
    if (sealed[0] !== VERSION) throw new Error('Unknown gift card code envelope.');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.#keys(environmentId).key,
      sealed.subarray(1, 13),
    );
    decipher.setAuthTag(sealed.subarray(13, 29));
    return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString('utf8');
  }
}

/** A custom code needs at least this many characters (BR-F13-33). */
export const MIN_CUSTOM_CODE_LENGTH = 10;

/** `raw` grouped with `-` every `size` characters (0: no grouping). */
function group(raw: string, size: number): string {
  if (size <= 0) return raw;
  const parts: string[] = [];
  for (let at = 0; at < raw.length; at += size) parts.push(raw.slice(at, at + size));
  return parts.join('-');
}

export type GeneratedCode = { display: string; normalized: string; last4: string };

/** §8.11.1: `length` Crockford base32 characters (16 → 80 bits), grouped, with the store prefix. */
export function generateGiftCardCode(settings: {
  gift_card_code_length: number;
  gift_card_code_prefix: string | null;
  gift_card_code_group_size: number;
}): GeneratedCode {
  const alphabet = CHARSETS.crockford32;
  let raw = '';
  for (let i = 0; i < settings.gift_card_code_length; i += 1)
    raw += alphabet[randomInt(alphabet.length)] ?? '0';
  const grouped = group(raw, settings.gift_card_code_group_size);
  const prefix = settings.gift_card_code_prefix;
  return {
    display: prefix ? `${prefix}-${grouped}` : grouped,
    normalized: raw,
    last4: raw.slice(-4),
  };
}

/** Upper case without spaces and dashes, Crockford decoding (O→0, I/L→1, U→V); null when another character remains. */
function crockford(input: string): string | null {
  const s = input
    .toUpperCase()
    .replaceAll(/[\s-]+/g, '')
    .replaceAll('O', '0')
    .replaceAll(/[IL]/g, '1')
    .replaceAll('U', 'V');
  return /^[0-9A-Z]+$/.test(s) ? s : null;
}

/**
 * The forms a typed code may be stored under (§8.11.1): normalized, and normalized after stripping
 * a known prefix (the card's or the store's). Lookups hash each and match any.
 */
export function codeCandidates(input: string, prefixes: readonly (string | null)[]): string[] {
  const s = crockford(input);
  if (s === null) return [];
  const out = new Set<string>([s]);
  for (const prefix of prefixes) {
    if (!prefix) continue;
    const p = crockford(prefix);
    if (p && s.startsWith(p) && s.length - p.length >= MIN_CUSTOM_CODE_LENGTH)
      out.add(s.slice(p.length));
  }
  return [...out];
}

/** A custom code as stored: normalized without the store prefix, display kept as entered (trimmed, upper case). */
export function customCode(
  input: string,
  prefix: string | null,
): { display: string; normalized: string; last4: string } | null {
  const candidates = codeCandidates(input, [prefix]);
  const normalized = candidates.at(-1);
  if (normalized === undefined) return null;
  return {
    display: input.trim().toUpperCase().replaceAll(/\s+/g, '-'),
    normalized,
    last4: normalized.slice(-4),
  };
}

export const maskCode = (last4: string) => `•••• •••• •••• ${last4}`;

/** A 4-digit PIN for physical cards (CSPRNG). */
export const generatePin = () => String(randomInt(10_000)).padStart(4, '0');
