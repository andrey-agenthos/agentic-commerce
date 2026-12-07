import { db, runCrossEnv, runInScope, sql } from '@commerce/db';

/** F27 §5.4, BR-F27-22: revisions of the last 365 days stay, and always the last 20 per layout. */
export const LAYOUT_REVISION_RETENTION = { days: 365, keepLast: 20 } as const;

/**
 * Deletes layout revisions past retention. The current revision of a layout is never deleted;
 * a restored draft that pointed at a deleted revision loses the pointer (FK set null).
 * Returns how many revisions went.
 */
export async function purgeLayoutRevisions(): Promise<number> {
  const due = await runCrossEnv('layout_revision_retention', () =>
    db.execute<{ organization_id: string; environment_id: string }>(sql`
      select distinct e.organization_id, r.environment_id
        from storefront_layout_revision r join environment e on e.id = r.environment_id
       where r.published_at < now() - make_interval(days => ${LAYOUT_REVISION_RETENTION.days})`),
  );
  let deleted = 0;
  for (const { organization_id: organizationId, environment_id: environmentId } of due.rows) {
    deleted += await runInScope(
      { kind: 'environment', organizationId, environmentId },
      async () => {
        const result = await db.execute(sql`
        delete from storefront_layout_revision r
         using storefront_layout l
         where l.id = r.storefront_layout_id
           and r.published_at < now() - make_interval(days => ${LAYOUT_REVISION_RETENTION.days})
           and r.id is distinct from l.published_revision_id
           and r.number <= (select max(x.number) from storefront_layout_revision x
                             where x.storefront_layout_id = r.storefront_layout_id)
                           - ${LAYOUT_REVISION_RETENTION.keepLast}`);
        return result.rowCount ?? 0;
      },
    );
  }
  return deleted;
}
