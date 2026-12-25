import { createHmac, timingSafeEqual } from 'node:crypto';
import { layoutError } from './errors.js';

// F27 §9.1 preview tokens (slice F27.4), also of F21 page previews:
// base64url(entity_id | exp | channel | locale | HMAC_SHA256(env_preview_key ‖ preview_secret, payload)).
// `env_preview_key` is derived per environment from the platform's preview signing key, so one
// environment's tokens never verify in another. Rotating the layout's `preview_secret` revokes
// every token of that layout (BR-F27-33).

/** Used when PREVIEW_SIGNING_KEY is unset; production refuses to start without a real one. */
export const DEVELOPMENT_PREVIEW_SIGNING_KEY = 'development-only-preview-signing-key!!';

export const PREVIEW_TTL = { min: 60, max: 86_400, default: 3_600 } as const;

/** Supplies `env_preview_key`. */
export interface PreviewKeys {
  environmentKey(environmentId: string): Buffer;
}

export class DerivedPreviewKeys implements PreviewKeys {
  constructor(private readonly signingKey: string = DEVELOPMENT_PREVIEW_SIGNING_KEY) {}

  environmentKey(environmentId: string): Buffer {
    return createHmac('sha256', this.signingKey).update(`preview:${environmentId}`).digest();
  }
}

export type PreviewClaims = {
  /** `lay_…` (F27) or `pag_…` (F21) */
  entityId: string;
  /** Unix seconds. */
  expiresAt: number;
  /** `chn_…` */
  channelId: string;
  locale: string | null;
};

const payloadOf = (claims: PreviewClaims) =>
  [claims.entityId, String(claims.expiresAt), claims.channelId, claims.locale ?? ''].join('|');

function signature(envKey: Buffer, previewSecret: string, payload: string): string {
  const key = Buffer.concat([envKey, Buffer.from(previewSecret, 'utf8')]);
  return createHmac('sha256', key).update(payload).digest('base64url');
}

export function signPreviewToken(
  claims: PreviewClaims,
  envKey: Buffer,
  previewSecret: string,
): string {
  const payload = payloadOf(claims);
  return Buffer.from(`${payload}|${signature(envKey, previewSecret, payload)}`, 'utf8').toString(
    'base64url',
  );
}

const invalid = (reason: string) =>
  layoutError('INVALID_PREVIEW_TOKEN', 'preview_token', { reason });

/**
 * Reads the claims of a token without trusting them: the caller loads the named layout or page and then
 * calls `verifyPreviewToken` with its secret.
 */
export function readPreviewToken(token: string): PreviewClaims {
  let text: string;
  try {
    text = Buffer.from(token, 'base64url').toString('utf8');
  } catch {
    throw invalid('malformed');
  }
  const parts = text.split('|');
  if (parts.length !== 5) throw invalid('malformed');
  const [entityId = '', exp = '', channelId = '', locale = ''] = parts;
  const expiresAt = Number(exp);
  if (!entityId || !channelId || !Number.isInteger(expiresAt)) throw invalid('malformed');
  return { entityId, expiresAt, channelId, locale: locale === '' ? null : locale };
}

/** Checks the signature and expiry of a token for its entity; returns its claims. */
export function verifyPreviewToken(
  token: string,
  envKey: Buffer,
  previewSecret: string,
  now: Date = new Date(),
): PreviewClaims {
  const claims = readPreviewToken(token);
  const text = Buffer.from(token, 'base64url').toString('utf8');
  const given = Buffer.from(text.slice(text.lastIndexOf('|') + 1), 'utf8');
  const expected = Buffer.from(signature(envKey, previewSecret, payloadOf(claims)), 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw invalid('signature');
  }
  if (claims.expiresAt * 1000 <= now.getTime()) throw invalid('expired');
  return claims;
}
