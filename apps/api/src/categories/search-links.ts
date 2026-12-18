import { db, inArray, schema, sql } from '@commerce/db';
import type { TargetLookup } from '../search/ports.js';

/** F22 merchandising and redirect targets among the categories (F07 owns the rows). */
export const searchCategoryTargets: TargetLookup = async (
  environmentId: string,
  ids: readonly string[],
): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: schema.category.id })
    .from(schema.category)
    .where(
      sql`${schema.category.environment_id} = ${environmentId}
          and ${inArray(schema.category.id, [...ids])}`,
    );
  return new Set(rows.map((row) => row.id));
};
