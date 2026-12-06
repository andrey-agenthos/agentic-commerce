import { createHash } from 'node:crypto';

/**
 * Canonical JSON: object keys sorted, `undefined` dropped, nulls and numbers as JSON.stringify
 * writes them. A copy of `apps/api/src/canonical.ts`: the audit hash must not change when either is edited.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * The tamper-evidence chain of F02 §8.12 and BR-F02-92: every entry carries
 * `hash = SHA-256(canonical entry ∥ hash_prev)`, and `hash_prev` is the hash of the entry before
 * it in the same (organization, region, month). Editing, removing or reordering an entry breaks
 * every hash after it.
 */

/** The columns the hash covers: everything but the two hashes themselves. */
export type HashedEntry = {
  id: string;
  organization_id: string;
  store_id: string | null;
  environment_id: string | null;
  region_code: string;
  occurred_at: Date;
  category: string;
  operation: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  resource_display: string | null;
  parent_resource_type: string | null;
  parent_resource_id: string | null;
  outcome: string;
  error_code: string | null;
  changes: Record<string, unknown> | null;
  context: Record<string, unknown>;
  actor_type: string;
  actor_id: string | null;
  actor_display: string | null;
  impersonator_user_id: string | null;
  support_access_grant_id: string | null;
  session_id: string | null;
  api_key_id: string | null;
  personal_access_token_id: string | null;
  app_id: string | null;
  oauth_client_id: string | null;
  mcp_session_id: string | null;
  channel_id: string | null;
  ip: string | null;
  user_agent: string | null;
  geo_country: string | null;
  request_id: string | null;
};

/** `hash_prev` is null for the first entry of a chain; the digest then covers the entry alone. */
export function entryHash(entry: HashedEntry, previous: Buffer | null): Buffer {
  const hash = createHash('sha256');
  hash.update(canonicalJson({ ...entry, occurred_at: entry.occurred_at.toISOString() }));
  if (previous) hash.update(previous);
  return hash.digest();
}

/** First and last millisecond of the UTC month of `at`: the chain's window. */
export function monthWindow(at: Date): { from: Date; to: Date } {
  return {
    from: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)),
    to: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)),
  };
}

export type ChainRow = HashedEntry & { hash_prev: Buffer | null; hash: Buffer };

export type ChainVerdict = { ok: true } | { ok: false; brokenAt: string; reason: string };

/** Checks one chain: rows of one (organization, region, month), oldest first. `truncatedHead`: the oldest entries were purged. */
export function verifyChain(
  rows: readonly ChainRow[],
  options: { truncatedHead?: boolean } = {},
): ChainVerdict {
  let previous: Buffer | null = null;
  for (const [index, row] of rows.entries()) {
    // Retention (BR-F02-93) deletes the oldest entries of a month: the first one left points at a
    // hash that is gone, so only its own hash can be checked.
    if (index === 0 && options.truncatedHead) previous = row.hash_prev;
    const { hash_prev: prev, hash, ...entry } = row;
    if ((prev === null) !== (previous === null) || (prev && previous && !prev.equals(previous))) {
      return { ok: false, brokenAt: row.id, reason: 'hash_prev does not match the entry before' };
    }
    if (!entryHash(entry, prev).equals(hash)) {
      return { ok: false, brokenAt: row.id, reason: 'hash does not match the entry' };
    }
    previous = hash;
  }
  return { ok: true };
}
