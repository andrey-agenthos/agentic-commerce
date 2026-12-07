import { randomUUID } from 'node:crypto';
import { db, runCrossEnv, runInScope, sql } from '@commerce/db';
import type { IntegrationService } from './service.js';

/**
 * The health scan (F24 §8.8): every minute it finds active connections whose provider check is due
 * (`health_check.interval_seconds` since the last check, default 15 minutes) and runs it, one
 * environment scope per connection. Connections without a `health_check` method are skipped by the runtime.
 */
export function healthScanner(service: IntegrationService, now: () => Date = () => new Date()) {
  return {
    async tick(limit = 200): Promise<number> {
      const at = now();
      const due = await runCrossEnv('integration_health_scan', async () => {
        const rows = await db.execute<{
          id: string;
          environment_id: string;
          organization_id: string;
        }>(sql`
          select c.id, c.environment_id, e.organization_id
          from integration_connection c
          join integration_definition d on d.id = c.integration_definition_id
          join environment e on e.id = c.environment_id
          where c.status = 'active' and c.deleted_at is null
            and (c.health_checked_at is null
                 or c.health_checked_at + make_interval(secs => coalesce((d.health_check->>'interval_seconds')::int, 900)) <= ${at})
          order by c.health_checked_at nulls first
          limit ${limit}`);
        return rows.rows;
      });
      let checked = 0;
      for (const item of due) {
        try {
          await runInScope(
            {
              kind: 'environment',
              organizationId: item.organization_id,
              environmentId: item.environment_id,
            },
            async () => {
              await service.runHealthCheck(item.id, { requestId: randomUUID() });
            },
          );
          checked += 1;
        } catch {
          // One connection's failure must not stop the scan; the runtime already logged the outcome.
        }
      }
      return checked;
    },
  };
}
