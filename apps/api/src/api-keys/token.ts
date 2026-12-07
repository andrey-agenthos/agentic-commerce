import { createHmac, randomBytes } from 'node:crypto';

/**
 * Token format and hashing (F04 §8.3, BR-F04-03). The body is 32 random bytes in base64url (256
 * bits); the database keeps only `HMAC-SHA256(pepper, token)`, so a leaked table cannot be used to
 * call the API, and a secret cannot be recovered from it. The pepper lives in configuration, not
 * in the database, and carries a version (`hash_key_id`) so it can be rotated.
 */

type ApiKeyKind = 'org_secret' | 'personal' | 'secret' | 'publishable' | 'restricted';
export type KeyMode = 'live' | 'test';
export type EnvironmentKeyKind = Exclude<ApiKeyKind, 'org_secret' | 'personal'>;

const PREFIX_BY_KIND: Record<EnvironmentKeyKind, string> = {
  secret: 'sk',
  publishable: 'pk',
  restricted: 'rk',
};

const TOKEN_PATTERN = /^(osk_|upt_|(?:sk|pk|rk)_(?:live|test)_)([A-Za-z0-9_-]{43})$/;
const KIND_BY_PREFIX: Record<string, ApiKeyKind> = {
  osk_: 'org_secret',
  upt_: 'personal',
  sk: 'secret',
  pk: 'publishable',
  rk: 'restricted',
};

export type GeneratedToken = {
  token: string;
  prefix: string;
  /** Last four characters, shown after creation as `prefix…hint`. */
  hint: string;
};

/** An organization key (`osk_`, F04.4) or a personal access token (`upt_`): no mode, one fixed prefix. */
export function generateUnscopedToken(kind: 'org_secret' | 'personal'): GeneratedToken {
  const prefix = kind === 'org_secret' ? 'osk_' : 'upt_';
  const token = `${prefix}${randomBytes(32).toString('base64url')}`;
  return { token, prefix, hint: token.slice(-4) };
}

export function generateToken(kind: EnvironmentKeyKind, mode: KeyMode): GeneratedToken {
  const prefix = `${PREFIX_BY_KIND[kind]}_${mode}_`;
  const body = randomBytes(32).toString('base64url');
  const token = `${prefix}${body}`;
  return { token, prefix, hint: token.slice(-4) };
}

export type ParsedToken = { kind: ApiKeyKind; mode: KeyMode | null; prefix: string };

/** The kind and mode a presented token claims, or undefined when it is not shaped like one of ours. */
export function parseToken(token: string): ParsedToken | undefined {
  const match = TOKEN_PATTERN.exec(token);
  if (!match) return undefined;
  const prefix = match[1] as string;
  if (prefix === 'osk_') return { kind: 'org_secret', mode: null, prefix };
  if (prefix === 'upt_') return { kind: 'personal', mode: null, prefix };
  const [family, mode] = prefix.split('_') as [string, KeyMode];
  const kind = KIND_BY_PREFIX[family];
  return kind ? { kind, mode, prefix } : undefined;
}

export function hashToken(token: string, pepper: string): Buffer {
  return createHmac('sha256', pepper).update(token).digest();
}
