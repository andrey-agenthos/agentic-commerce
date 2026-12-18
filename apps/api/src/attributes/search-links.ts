import { db, inArray, schema, sql } from '@commerce/db';
import type { SearchAttribute, TargetLookup } from '../search/ports.js';

/** F22 searchable fields, facets and merchandising selectors over attributes (F06 owns the rows). */
export const searchAttributeTargets: {
  attributes: TargetLookup;
  values: TargetLookup;
  describe(environmentId: string, ids: readonly string[]): Promise<Map<string, SearchAttribute>>;
} = {
  async attributes(environmentId, ids) {
    return new Set((await searchAttributeTargets.describe(environmentId, ids)).keys());
  },
  async values(environmentId, ids) {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: schema.attributeValue.id })
      .from(schema.attributeValue)
      .where(
        sql`${schema.attributeValue.environment_id} = ${environmentId}
          and ${inArray(schema.attributeValue.id, [...ids])}`,
      );
    return new Set(rows.map((row) => row.id));
  },
  async describe(environmentId, ids) {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({
        id: schema.attribute.id,
        inputType: schema.attribute.input_type,
        filterableInStorefront: schema.attribute.filterable_in_storefront,
      })
      .from(schema.attribute)
      .where(
        sql`${schema.attribute.environment_id} = ${environmentId}
          and ${inArray(schema.attribute.id, [...ids])}`,
      );
    return new Map(rows.map((row) => [row.id, row]));
  },
};
