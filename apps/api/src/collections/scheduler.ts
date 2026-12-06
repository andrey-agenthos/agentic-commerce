import { randomUUID } from 'node:crypto';
import { encodePublicId } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';

/**
 * The visibility scheduler of collections (F08 §7.1, BR-F08-39): flips the channel listings whose
 * publish or unpublish time has passed and emits `collection.published` / `collection.unpublished`
 * with the reason `scheduled`. A job tick touches only the environments that have something due.
 */
export function collectionVisibilityScheduler(now: () => Date = () => new Date()) {
  return {
    async tick(): Promise<number> {
      const at = now();
      const due = await runCrossEnv('collection_visibility_schedule', async () => {
        const rows = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct l.environment_id, e.organization_id
          from collection_channel_listing l join environment e on e.id = l.environment_id
          where (l.is_published and not l.last_visibility and (l.published_at is null or l.published_at <= ${at})
                 and (l.unpublish_at is null or l.unpublish_at > ${at}))
             or (l.last_visibility and (not l.is_published or (l.unpublish_at is not null and l.unpublish_at <= ${at})))`);
        return rows.rows;
      });
      let flips = 0;
      for (const item of due) {
        flips += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          async () => {
            const changed = await db.execute<{
              collection_id: string;
              channel_id: string;
              visible: boolean;
              name: string;
              slug: string;
              published_at: Date | null;
              unpublish_at: Date | null;
            }>(sql`
              with next as (
                select l.collection_id, l.channel_id,
                  (l.is_published and (l.published_at is null or l.published_at <= ${at})
                    and (l.unpublish_at is null or l.unpublish_at > ${at})) as visible
                from collection_channel_listing l
                where l.environment_id = ${item.environment_id})
              update collection_channel_listing l set last_visibility = next.visible, updated_at = ${at}
              from next join collection c on c.id = next.collection_id
              where l.collection_id = next.collection_id and l.channel_id = next.channel_id
                and l.last_visibility is distinct from next.visible
              returning l.collection_id, l.channel_id, next.visible, c.name, c.slug, l.published_at, l.unpublish_at`);
            const context = {
              requestId: randomUUID(),
              principal: { actor: { type: 'system', id: null } },
            };
            for (const row of changed.rows) {
              await emit(
                context,
                row.visible ? 'collection.published' : 'collection.unpublished',
                row.collection_id,
                {
                  collection: {
                    id: encodePublicId('col', row.collection_id),
                    name: row.name,
                    slug: row.slug,
                  },
                  channel_id: encodePublicId('chn', row.channel_id),
                  published_at: row.published_at ? new Date(row.published_at).toISOString() : null,
                  unpublish_at: row.unpublish_at ? new Date(row.unpublish_at).toISOString() : null,
                  reason: 'scheduled',
                },
              );
            }
            return changed.rows.length;
          },
        );
      }
      return flips;
    },
  };
}
