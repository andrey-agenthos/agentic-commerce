import { db, runCrossEnv } from './client.js';
import { sql } from 'drizzle-orm';

/**
 * Deletes expired idempotency records of every organization (F04 §5.14, retention 24 h). Run by
 * the worker periodically; an expired record is ignored by the middleware in the meantime.
 */
export function purgeExpiredIdempotency(): Promise<number> {
  return runCrossEnv('idempotency_purge', async () => {
    const result = await db.execute(sql`delete from idempotency_record where expires_at < now()`);
    return result.rowCount ?? 0;
  });
}
