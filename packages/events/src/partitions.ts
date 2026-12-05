import { db, runCrossEnv, sql } from '@commerce/db';

/** Months of `domain_event` partitions kept ahead of today. An insert with no partition fails. */
export const PARTITION_MONTHS_AHEAD = 12;

/**
 * Makes sure the partitions from last month to `monthsAhead` months from now exist. Safe to run
 * repeatedly; the worker runs it daily. Returns the partition names in the window.
 */
export function ensureEventPartitions(
  monthsAhead: number = PARTITION_MONTHS_AHEAD,
  now: Date = new Date(),
): Promise<string[]> {
  return runCrossEnv('event_partitions', async () => {
    const names: string[] = [];
    for (let offset = -1; offset <= monthsAhead; offset += 1) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      const result = await db.execute<{ name: string }>(
        sql`select create_domain_event_partition(${month.toISOString().slice(0, 10)}::date) as name`,
      );
      const name = result.rows[0]?.name;
      if (name) names.push(name);
    }
    return names;
  });
}
