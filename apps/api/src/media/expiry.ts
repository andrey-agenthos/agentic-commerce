import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { abandonSession } from './uploads.js';
import type { MediaStorage } from './ports.js';

/**
 * The expiry job (F09 §7.2): closes upload sessions past `expires_at` that never finished,
 * aborts their multipart uploads, removes staging objects and trashes provisional assets. The
 * worker calls it on its maintenance tick once it has an object-store adapter (F09.2 note).
 * Returns the number of sessions closed.
 */
export async function expireUploadSessions(
  deps: { storage: MediaStorage; now?: () => Date },
  limit = 200,
): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const due = await runCrossEnv('upload_session_expiry', async () => {
    const result = await db.execute<{
      id: string;
      environment_id: string;
      organization_id: string;
    }>(sql`
      select s.id, s.environment_id, e.organization_id
        from upload_session s join environment e on e.id = s.environment_id
       where s.status in ('created', 'uploading', 'awaiting_app') and s.expires_at < ${now}
       order by s.expires_at
       limit ${limit}`);
    return result.rows;
  });
  let closed = 0;
  for (const item of due) {
    closed += await runInScope(
      {
        kind: 'environment',
        organizationId: item.organization_id,
        environmentId: item.environment_id,
      },
      async () => {
        const [row] = await db
          .select()
          .from(schema.uploadSession)
          .where(sql`${schema.uploadSession.id} = ${item.id}`)
          .for('update')
          .limit(1);
        if (!row || !['created', 'uploading', 'awaiting_app'].includes(row.status)) return 0;
        await abandonSession(
          row,
          { status: 'expired', errorCode: 'EXPIRED', failureCode: 'upload_expired' },
          deps,
        );
        return 1;
      },
    );
  }
  return closed;
}
