import { db, inArray, schema, sql } from '@commerce/db';
import type { TargetLookup } from '../search/ports.js';

/** F22 merchandising and redirect targets among the pages (F21 owns the rows). */
export const searchPageTargets: TargetLookup = async (
  environmentId: string,
  ids: readonly string[],
): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: schema.page.id })
    .from(schema.page)
    .where(
      sql`${schema.page.environment_id} = ${environmentId}
          and ${inArray(schema.page.id, [...ids])} and ${schema.page.deleted_at} is null`,
    );
  return new Set(rows.map((row) => row.id));
};
