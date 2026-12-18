import { db, inArray, schema, sql } from '@commerce/db';
import type { TargetLookup } from '../search/ports.js';

/** F22 merchandising and redirect targets among the collections (F08 owns the rows). */
export const searchCollectionTargets: TargetLookup = async (
  environmentId: string,
  ids: readonly string[],
): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: schema.collection.id })
    .from(schema.collection)
    .where(
      sql`${schema.collection.environment_id} = ${environmentId}
          and ${inArray(schema.collection.id, [...ids])}`,
    );
  return new Set(rows.map((row) => row.id));
};
