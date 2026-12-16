import { randomUUID } from 'node:crypto';
import { omit } from './util.js';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { enqueueRefresh } from './refresh-queue.js';
import { presentPromotions } from './promotion.handlers.js';
import { voucherSnapshot } from './voucher.handlers.js';

/**
 * The promotion scheduler (F13 §7.1, §8.12.1, BR-F13-01): flips `scheduled` promotions whose start
 * has passed to `active` (`promotion.started`) and `active`/`paused` ones whose end has passed to
 * `ended` with the reason `schedule` (`promotion.ended`). A tick touches only the environments that
 * have something due. Vouchers follow the same rules (`voucher.started`, `voucher.ended`, F13.9).
 */
export function promotionScheduler(now: () => Date = () => new Date()) {
  return {
    async tick(): Promise<number> {
      const at = now();
      const due = await runCrossEnv('discount_schedule', async () => {
        const rows = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct p.environment_id, e.organization_id
          from promotion p join environment e on e.id = p.environment_id
          where (p.status = 'scheduled' and p.starts_at <= ${at})
             or (p.status in ('active','paused') and p.ends_at is not null and p.ends_at <= ${at})
          union
          select distinct v.environment_id, e.organization_id
          from voucher v join environment e on e.id = v.environment_id
          where (v.status = 'scheduled' and v.starts_at <= ${at})
             or (v.status in ('active','paused') and v.ends_at is not null and v.ends_at <= ${at})`);
        return rows.rows;
      });
      let moved = 0;
      for (const item of due) {
        moved += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          async () => {
            const context = {
              requestId: randomUUID(),
              principal: { actor: { type: 'system', id: null } },
            };
            let count = 0;
            const starting = await db
              .update(schema.promotion)
              .set({
                status: 'active',
                started_at: sql`coalesce(${schema.promotion.started_at}, ${at})`,
                version: sql`${schema.promotion.version} + 1`,
                updated_at: at,
              })
              .where(
                sql`${schema.promotion.environment_id} = ${item.environment_id} and ${schema.promotion.status} = 'scheduled' and ${schema.promotion.starts_at} <= ${at}`,
              )
              .returning();
            for (const row of starting) {
              const [presented] = await presentPromotions([row]);
              if (!presented) continue;
              const snapshot = omit(presented, 'private_metadata');
              await emit(context, 'promotion.started', row.id, {
                promotion: snapshot,
                channel_ids: snapshot.channel_ids,
                type: row.type,
              });
              await enqueueRefresh('promotion', [row.id]);
              count += 1;
            }
            const ending = await db
              .update(schema.promotion)
              .set({
                status: 'ended',
                end_reason: 'schedule',
                ended_at: at,
                version: sql`${schema.promotion.version} + 1`,
                updated_at: at,
              })
              .where(
                sql`${schema.promotion.environment_id} = ${item.environment_id} and ${schema.promotion.status} in ('active','paused') and ${schema.promotion.ends_at} <= ${at}`,
              )
              .returning();
            for (const row of ending) {
              const [presented] = await presentPromotions([row]);
              if (!presented) continue;
              const snapshot = omit(presented, 'private_metadata');
              await emit(context, 'promotion.ended', row.id, {
                promotion: snapshot,
                end_reason: 'schedule',
                channel_ids: snapshot.channel_ids,
              });
              await enqueueRefresh('promotion', [row.id]);
              count += 1;
            }
            const vStarting = await db
              .update(schema.voucher)
              .set({
                status: 'active',
                started_at: sql`coalesce(${schema.voucher.started_at}, ${at})`,
                version: sql`${schema.voucher.version} + 1`,
                updated_at: at,
              })
              .where(
                sql`${schema.voucher.environment_id} = ${item.environment_id} and ${schema.voucher.status} = 'scheduled' and ${schema.voucher.starts_at} <= ${at}`,
              )
              .returning();
            for (const row of vStarting) {
              await emit(context, 'voucher.started', row.id, await voucherSnapshot(row));
              count += 1;
            }
            const vEnding = await db
              .update(schema.voucher)
              .set({
                status: 'ended',
                end_reason: 'schedule',
                ended_at: at,
                version: sql`${schema.voucher.version} + 1`,
                updated_at: at,
              })
              .where(
                sql`${schema.voucher.environment_id} = ${item.environment_id} and ${schema.voucher.status} in ('active','paused') and ${schema.voucher.ends_at} <= ${at}`,
              )
              .returning();
            for (const row of vEnding) {
              await emit(context, 'voucher.ended', row.id, {
                voucher: await voucherSnapshot(row),
                end_reason: 'schedule',
              });
              count += 1;
            }
            return count;
          },
        );
      }
      return moved;
    },
  };
}
