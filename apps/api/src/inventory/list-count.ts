import { db, sql, type SQL } from '@commerce/db';

/** Rows behind a list's `from … where …`, for `include_total`. */
export async function countOf(base: SQL): Promise<number> {
  const counted = await db.execute<{ n: string }>(sql`select count(*)::text as n ${base}`);
  return Number(counted.rows[0]?.n ?? 0);
}
