import { db, inArray, schema, sql } from '@commerce/db';
import type { MerchandisingCategories } from '../merchandising/ports.js';

/** What F11 reads of categories for the merchandising overview (F08 owns the rows). */
export class DatabaseMerchandisingCategories implements MerchandisingCategories {
  async names(environmentId: string, ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({ id: schema.category.id, name: schema.category.name })
      .from(schema.category)
      .where(
        sql`${schema.category.environment_id} = ${environmentId} and ${inArray(schema.category.id, [...ids])}`,
      );
    return new Map(rows.map((row) => [row.id, row.name]));
  }
}
