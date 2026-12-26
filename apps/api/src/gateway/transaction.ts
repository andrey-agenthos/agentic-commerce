import { setTimeout as sleep } from 'node:timers/promises';
import type { Operation } from '@commerce/contracts';
import { isRetryableConflict, runInScope, type Scope } from '@commerce/db';

const ATTEMPTS = 3;

/**
 * Runs an operation's transaction. When Postgres picks it as the victim of a deadlock, nothing was
 * saved and the other transaction goes on, so the same work runs again: two people saving at the
 * same moment both succeed. Operations that reach outside the database run once, because a message
 * or a charge does not roll back; their caller gets CONFLICT and decides.
 */
export async function runTransaction<T>(
  operation: Operation,
  scope: Scope,
  fn: () => Promise<T>,
): Promise<T> {
  const repeatable = !operation.externalEffects && !operation.moneyMoving && operation.mcp.dryRun;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await runInScope(scope, fn);
    } catch (error) {
      if (!repeatable || attempt === ATTEMPTS || !isRetryableConflict(error)) throw error;
      await sleep(attempt * 20 + Math.random() * 30);
    }
  }
}
