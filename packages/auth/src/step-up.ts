import { db, schema } from '@commerce/db';
import { eq } from 'drizzle-orm';
import { STEP_UP_MAX_AGE_SECONDS } from './constants.js';
import { authError } from './errors.js';
import type { AuthRuntime } from './runtime.js';
import { findCredential } from './users.js';

/**
 * F01 §8.13 for what exists before F01.5/F01.6: a session that authenticated or re-authenticated
 * within `STEP_UP_MAX_AGE` passes. F01.6 adds the second-factor rule, the methods and `me.step_up`
 * behind this same function.
 */
export async function requireStepUp(
  runtime: AuthRuntime,
  session: { id: string; userId: string },
): Promise<void> {
  const [row] = await db
    .select({
      authenticatedAt: schema.userSession.authenticated_at,
      reauthenticatedAt: schema.userSession.reauthenticated_at,
    })
    .from(schema.userSession)
    .where(eq(schema.userSession.id, session.id))
    .limit(1);
  if (!row) throw authError('SESSION_EXPIRED');
  const last = Math.max(row.authenticatedAt.getTime(), row.reauthenticatedAt?.getTime() ?? 0);
  if (runtime.now().getTime() - last <= STEP_UP_MAX_AGE_SECONDS * 1000) return;
  const credential = await findCredential(session.userId);
  throw authError('STEP_UP_REQUIRED', {
    details: {
      max_age_seconds: STEP_UP_MAX_AGE_SECONDS,
      methods: credential?.password_hash ? ['password'] : [],
    },
  });
}
