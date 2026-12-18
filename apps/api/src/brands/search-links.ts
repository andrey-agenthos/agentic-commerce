import { db, inArray, schema, sql } from '@commerce/db';
import type { TargetLookup } from '../search/ports.js';

/** F22 merchandising and redirect targets among brands and tags (F08/F07 rows of this module). */
export const searchBrandTargets: { brands: TargetLookup; tags: TargetLookup } = {
  brands: async (environmentId: string, ids: readonly string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: schema.brand.id })
      .from(schema.brand)
      .where(
        sql`${schema.brand.environment_id} = ${environmentId}
          and ${inArray(schema.brand.id, [...ids])}`,
      );
    return new Set(rows.map((row) => row.id));
  },
  tags: async (environmentId: string, ids: readonly string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: schema.tag.id })
      .from(schema.tag)
      .where(
        sql`${schema.tag.environment_id} = ${environmentId}
          and ${inArray(schema.tag.id, [...ids])}`,
      );
    return new Set(rows.map((row) => row.id));
  },
};
