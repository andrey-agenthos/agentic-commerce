import { SeoAuditConfigSchema } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, sql } from '@commerce/db';

// The nightly SEO audit (F21 §8.9.1 `audit_config.schedule`): the worker ticks every 15 minutes,
// and an environment is audited once a day, at the first tick after its time of day in the
// store's timezone.

export const SEO_AUDIT_JOB = 'content.seo_audit';
const DEFAULT_TIME = '03:00';

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type Row = Environment & {
  audit_config: unknown;
  /** The time of day in the store's timezone, `HH:MM`. */
  local_time: string;
};

export function isDue(config: unknown, localTime: string): boolean {
  const schedule = SeoAuditConfigSchema.catch({}).parse(config ?? {}).schedule ?? {};
  return schedule.enabled !== false && localTime >= (schedule.time ?? DEFAULT_TIME);
}

/** Audits every environment that is due; one that fails does not stop the others. */
export async function seoAuditTick(
  audit: (environment: Environment) => Promise<void>,
  options: { now?: () => Date; onError?: (error: unknown) => void } = {},
): Promise<number> {
  const now = (options.now ?? (() => new Date()))().toISOString();
  const environments = await runCrossEnv('seo_audit_scan', async () => {
    const found = await db.execute<Row>(sql`
      select e.id, e.organization_id, e.store_id, e.type, s.audit_config,
             to_char(${now}::timestamptz at time zone coalesce(t.timezone, 'UTC'), 'HH24:MI')
               as local_time
        from environment e
        left join seo_settings s on s.environment_id = e.id
        left join store_settings t on t.environment_id = e.id
       where e.status in ('active', 'maintenance')
         and not exists (
           select 1 from seo_audit_run r
            where r.environment_id = e.id and r.trigger = 'schedule'
              and (r.created_at at time zone coalesce(t.timezone, 'UTC'))::date
                = (${now}::timestamptz at time zone coalesce(t.timezone, 'UTC'))::date)
       order by e.id`);
    return found.rows;
  });
  let audited = 0;
  for (const environment of environments) {
    if (!isDue(environment.audit_config, environment.local_time)) continue;
    try {
      await runInScope(
        {
          kind: 'environment',
          organizationId: environment.organization_id,
          environmentId: environment.id,
        },
        () => audit(environment),
      );
      audited += 1;
    } catch (error) {
      options.onError?.(error);
    }
  }
  return audited;
}
