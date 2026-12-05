import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError, type SortKey } from '@commerce/contracts';

/**
 * Pagination cursors (F04 §8.7): `base64url(payload).base64url(hmac)`. Signed with a platform
 * key so a client cannot forge a sort position, and bound to the operation, filter and sort it
 * was issued for, so it cannot be replayed on another query (AC-F04-15).
 */

export const CURSOR_TTL_SECONDS = 24 * 60 * 60;

export type CursorPayload = {
  v: 1;
  /** Operation name. */
  op: string;
  filter_hash: string;
  sort_hash: string;
  /** Sort values of the boundary row, in sort order; the last is the id. */
  keys: (string | number | boolean | null)[];
  exp: number;
};

/** What a cursor is bound to. */
export type CursorQuery = {
  op: string;
  filter: unknown;
  search?: string | undefined;
  channel?: string | undefined;
  sort: readonly SortKey[];
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function hash(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('base64url').slice(0, 22);
}

export function queryHashes(query: CursorQuery): { filter_hash: string; sort_hash: string } {
  return {
    filter_hash: hash({ filter: query.filter, search: query.search, channel: query.channel }),
    sort_hash: hash(query.sort),
  };
}

function signature(body: string, key: string): Buffer {
  return createHmac('sha256', key).update(body).digest();
}

export function signCursor(
  query: CursorQuery,
  keys: CursorPayload['keys'],
  secret: string,
  now: Date = new Date(),
): string {
  const payload: CursorPayload = {
    v: 1,
    op: query.op,
    ...queryHashes(query),
    keys,
    exp: Math.floor(now.getTime() / 1000) + CURSOR_TTL_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${signature(body, secret).toString('base64url')}`;
}

const invalid = (reason: string): ApiError =>
  new ApiError({ code: 'INVALID_CURSOR', field: 'after', details: { reason } });

/** Verifies a cursor for this query and returns the boundary keys. Throws `INVALID_CURSOR`. */
export function verifyCursor(
  cursor: string,
  query: CursorQuery,
  secret: string,
  now: Date = new Date(),
): CursorPayload['keys'] {
  const [body, mac, extra] = cursor.split('.');
  if (!body || !mac || extra !== undefined) throw invalid('malformed');
  const expected = signature(body, secret);
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw invalid('bad_signature');
  }
  let payload: CursorPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as CursorPayload;
  } catch {
    throw invalid('malformed');
  }
  // A payload the key signed can still come from an older format.
  if ((payload.v as number) !== 1 || !Array.isArray(payload.keys)) throw invalid('malformed');
  if (payload.exp < Math.floor(now.getTime() / 1000)) throw invalid('expired');
  const hashes = queryHashes(query);
  if (
    payload.op !== query.op ||
    payload.filter_hash !== hashes.filter_hash ||
    payload.sort_hash !== hashes.sort_hash ||
    payload.keys.length !== query.sort.length
  ) {
    throw invalid('different_query');
  }
  return payload.keys;
}

/** The cursor functions bound to the deployment's key; handlers get it as `context.cursors`. */
export type CursorCodec = {
  sign: (query: CursorQuery, keys: CursorPayload['keys']) => string;
  verify: (cursor: string, query: CursorQuery) => CursorPayload['keys'];
};

export function createCursorCodec(secret: string): CursorCodec {
  return {
    sign: (query, keys) => signCursor(query, keys, secret),
    verify: (cursor, query) => verifyCursor(cursor, query, secret),
  };
}
