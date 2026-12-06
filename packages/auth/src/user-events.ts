import { encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { RequestInfo } from './flows.js';
import type { AuthRuntime } from './runtime.js';

/** The organizations a user belongs to: what the per-org copies of F01 events (§10.1) fan out to. */
export async function organizationIdsOf(userId: string): Promise<string[]> {
  const rows = await db.execute<{ organization_id: string }>(
    sql`select organization_id from scope_resolution.memberships_of_user(${userId}::uuid)`,
  );
  return rows.rows.map((row) => row.organization_id);
}

/**
 * Publishes a user event (§10.1). `perOrg` events also go out once for each organization the user
 * belongs to, so organization admins and audit streams see them; the platform copy (no
 * organization) is the one only the platform consumes.
 */
export async function publishUserEvent(
  runtime: AuthRuntime,
  input: {
    type: string;
    userId: string;
    data: Readonly<Record<string, unknown>>;
    request: Pick<RequestInfo, 'requestId'>;
    actorId?: string | null;
    perOrg?: boolean;
  },
): Promise<void> {
  const base = {
    type: input.type,
    actor: { type: 'user' as const, id: input.actorId ?? input.userId },
    subject: { type: 'user', id: input.userId },
    data: { user_id: encodePublicId('usr', input.userId), ...input.data },
    correlationId: input.request.requestId,
  };
  await runtime.events.publish({ ...base, organizationId: null });
  if (input.perOrg !== true) return;
  for (const organizationId of await organizationIdsOf(input.userId)) {
    await runtime.events.publish({ ...base, organizationId });
  }
}
