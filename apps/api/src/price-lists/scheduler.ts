import { randomUUID } from 'node:crypto';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { effectiveState } from './engine.js';
import type { OmnibusHook } from './omnibus.js';
import { invalidatePriceCache } from './resolver.js';
import { listPublicId } from './support.js';

/**
 * The price list scheduler (F12 §7.2, §8.6.5): validity windows are evaluated at resolution time,
 * so a list goes live or ends on its own; this tick only announces each boundary once with
 * `price_list.activated` / `price_list.expired` and drops the cached lists. `announced_state`
 * remembers what was announced. A tick touches only the environments that have something due.
 */
export function priceListScheduler(
  now: () => Date = () => new Date(),
  /** §8.11: consumer-facing lists record their prices per audience at each boundary (F12.9). */
  omnibus?: OmnibusHook,
) {
  return {
    async tick(): Promise<number> {
      const at = now();
      const due = await runCrossEnv('price_list_schedule', async () => {
        const rows = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct l.environment_id, e.organization_id
          from price_list l join environment e on e.id = l.environment_id
          where l.status = 'active' and (
            (l.valid_until is not null and l.valid_until <= ${at} and l.announced_state is distinct from 'ended')
            or ((l.valid_until is null or l.valid_until > ${at})
                and (l.valid_from is null or l.valid_from <= ${at})
                and l.announced_state is distinct from 'live'))`);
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
            const rows = await db
              .select()
              .from(schema.priceList)
              .where(
                sql`${schema.priceList.environment_id} = ${item.environment_id} and ${schema.priceList.status} = 'active'`,
              )
              .for('update', { skipLocked: true });
            let count = 0;
            for (const row of rows) {
              const state = effectiveState(row, at);
              if (state !== 'live' && state !== 'ended') continue;
              if (row.announced_state === state) continue;
              await db
                .update(schema.priceList)
                .set({ announced_state: state })
                .where(sql`${schema.priceList.id} = ${row.id}`);
              await emit(
                context,
                state === 'live' ? 'price_list.activated' : 'price_list.expired',
                row.id,
                { price_list_id: listPublicId(row.id), effective_state: state },
              );
              await omnibus?.record(row, { ended: state === 'ended' });
              count += 1;
            }
            if (count > 0) invalidatePriceCache(item.environment_id);
            return count;
          },
        );
      }
      return moved;
    },
  };
}
