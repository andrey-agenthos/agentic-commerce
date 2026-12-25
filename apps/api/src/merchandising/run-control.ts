import { ApiError, MAX_ENVIRONMENT_EDGES } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';

// Checks a merchandising run makes while it works. The run is one transaction, so stopping it
// rolls back everything it wrote.

/** Thrown inside a run that `merchandising_job.cancel` stopped; the run row stays `cancelled`. */
export class RunCancelled extends Error {}

/** Stops the run when it was cancelled meanwhile (another transaction, read committed). */
export async function checkRunning(runId: string): Promise<void> {
  const [run] = await db
    .select({ status: schema.relationRuleRun.status })
    .from(schema.relationRuleRun)
    .where(sql`id = ${runId}`);
  if (run?.status !== 'running') throw new RunCancelled();
}

/** §5.1: refuses new edges of an automated run above the limit of the environment. */
export async function assertEdgeRoom(
  environmentId: string,
  adding: number,
  limit = MAX_ENVIRONMENT_EDGES,
): Promise<void> {
  if (adding <= 0) return;
  const { rows } = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from product_relation where environment_id = ${environmentId}`);
  if ((rows[0]?.n ?? 0) + adding > limit) {
    throw new ApiError({
      code: 'PLAN_LIMIT_EXCEEDED',
      details: { limit, reason: 'environment_edges' },
    });
  }
}
