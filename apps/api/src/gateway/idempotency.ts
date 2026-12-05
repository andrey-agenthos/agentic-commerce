import { createHash } from 'node:crypto';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { ApiError } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, sql, type Scope } from '@commerce/db';
import { canonicalJson } from '../canonical.js';

/**
 * Idempotency (F04 §8.6, BR-F04-42). A mutation sent with `Idempotency-Key` runs once per
 * (organization, environment, credential, key): a repeat with the same input replays the stored
 * response, a repeat with other input is `IDEMPOTENCY_KEY_REUSED`, and a repeat while the first
 * is still running is `IDEMPOTENCY_IN_PROGRESS`.
 *
 * The record is claimed in its own transaction, so a concurrent request sees it at once. A
 * success is stored in the handler's own transaction: the effects and the stored response commit
 * together, which makes taking over an abandoned claim safe (the effects never happened).
 */

export const IDEMPOTENCY_LOCK_SECONDS = 60;
export const MAX_STORED_RESPONSE_BYTES = 1024 * 1024;
const NO_ENVIRONMENT = '00000000-0000-0000-0000-000000000000';
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

/** A key is 1–255 printable ASCII characters without spaces. */
export function validateIdempotencyKey(key: string): void {
  if (!KEY_PATTERN.test(key)) {
    throw new ApiError({
      code: 'INVALID',
      field: 'Idempotency-Key',
      details: { reason: 'must_be_1_to_255_printable_ascii_characters' },
    });
  }
}

export type IdempotencyClaim = {
  organizationId: string;
  environmentId: string | null;
  /** `<credential_type>:<credential_id>`. */
  fingerprint: string;
  key: string;
  operation: string;
  /** SHA-256 of the canonical JSON of the operation and its parsed input. */
  hash: Buffer;
};

export function requestHash(operation: string, input: unknown): Buffer {
  return createHash('sha256').update(canonicalJson({ operation, input })).digest();
}

export type StoredResponse = { status: number; body: Buffer };
export type Decision = { state: 'execute' } | ({ state: 'replay' } & StoredResponse);

type RecordRow = {
  operation: string;
  request_hash: Buffer;
  status: 'in_progress' | 'completed';
  locked_until_passed: boolean;
  response_status: number | null;
  response_body: Buffer | null;
};

const identity = (claim: IdempotencyClaim) => sql`
  organization_id = ${claim.organizationId}::uuid
  and coalesce(environment_id, ${NO_ENVIRONMENT}::uuid) = coalesce(${claim.environmentId}::uuid, ${NO_ENVIRONMENT}::uuid)
  and credential_fingerprint = ${claim.fingerprint}
  and key = ${claim.key}`;

/** Stores a response compressed, or nothing when it is too large to keep (8.6: ≤ 1 MB). */
function pack(body: Buffer): Buffer | null {
  const packed = zstdCompressSync(body);
  return packed.length <= MAX_STORED_RESPONSE_BYTES ? packed : null;
}

/**
 * Claims the key, or says what to do with a repeat. Runs in its own transaction in `scope`.
 * Throws `IDEMPOTENCY_KEY_REUSED` and `IDEMPOTENCY_IN_PROGRESS`.
 */
export function beginIdempotent(scope: Scope, claim: IdempotencyClaim): Promise<Decision> {
  return runInScope(scope, async (): Promise<Decision> => {
    // An expired record no longer counts (24 h retention); the purge job removes the rest.
    await db.execute(
      sql`delete from idempotency_record where ${identity(claim)} and expires_at < now()`,
    );
    const inserted = await db.execute(sql`
      insert into idempotency_record
        (organization_id, environment_id, credential_fingerprint, key, operation, request_hash)
      values (${claim.organizationId}::uuid, ${claim.environmentId}::uuid, ${claim.fingerprint},
              ${claim.key}, ${claim.operation}, ${claim.hash})
      on conflict (organization_id, coalesce(environment_id, '00000000-0000-0000-0000-000000000000'::uuid), credential_fingerprint, key)
      do nothing
      returning 1`);
    if (inserted.rows.length > 0) return { state: 'execute' };

    const existing = await db.execute<RecordRow>(sql`
      select operation, request_hash, status, response_status, response_body,
             locked_until < now() as locked_until_passed
        from idempotency_record where ${identity(claim)} for update`);
    const row = existing.rows[0];
    if (!row) return { state: 'execute' }; // deleted between the two statements: try the next request
    if (row.operation !== claim.operation || !row.request_hash.equals(claim.hash)) {
      throw new ApiError({ code: 'IDEMPOTENCY_KEY_REUSED' });
    }
    if (row.status === 'completed' && row.response_status !== null && row.response_body) {
      return {
        state: 'replay',
        status: row.response_status,
        body: zstdDecompressSync(row.response_body),
      };
    }
    if (!row.locked_until_passed) {
      throw new ApiError({ code: 'IDEMPOTENCY_IN_PROGRESS' }, { headers: { 'Retry-After': '1' } });
    }
    // The first request died without finishing (crash recovery): take the lock over.
    await db.execute(sql`
      update idempotency_record
         set locked_until = now() + ${IDEMPOTENCY_LOCK_SECONDS} * interval '1 second'
       where ${identity(claim)}`);
    return { state: 'execute' };
  });
}

/**
 * Records the response of a finished request. Call it inside the handler's scope, so the stored
 * response commits with the handler's effects. A response over the size limit cannot be replayed:
 * its record is removed and a repeat runs again.
 */
export async function completeIdempotent(
  claim: IdempotencyClaim,
  status: number,
  body: Buffer,
  resourceRef: string | null,
): Promise<void> {
  const packed = pack(body);
  if (packed === null) {
    await db.execute(sql`delete from idempotency_record where ${identity(claim)}`);
    return;
  }
  await db.execute(sql`
    update idempotency_record
       set status = 'completed', response_status = ${status}, response_body = ${packed},
           resource_ref = ${resourceRef}
     where ${identity(claim)}`);
}

/** Stores a 4xx result (own transaction: the handler's was rolled back). */
export function storeIdempotentError(
  scope: Scope,
  claim: IdempotencyClaim,
  status: number,
  body: Buffer,
): Promise<void> {
  return runInScope(scope, () => completeIdempotent(claim, status, body, null));
}

/** Forgets a claim, so the client may retry with the same key (5xx, RATE_LIMITED, crashes). */
export function releaseIdempotent(scope: Scope, claim: IdempotencyClaim): Promise<void> {
  return runInScope(scope, async () => {
    await db.execute(
      sql`delete from idempotency_record where ${identity(claim)} and status = 'in_progress'`,
    );
  });
}

/** Deletes expired records of every organization. The worker (F04.8) runs it periodically. */
export function purgeExpiredIdempotency(): Promise<number> {
  return runCrossEnv('idempotency_purge', async () => {
    const result = await db.execute(sql`delete from idempotency_record where expires_at < now()`);
    return result.rowCount ?? 0;
  });
}
