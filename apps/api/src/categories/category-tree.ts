import { db, sql, type SQL } from '@commerce/db';
import type { CategoryTree } from '../products/ports.js';

/**
 * F07's `CategoryTree` port backed by the F08 tables: a category filter of the product list
 * includes the descendants (via the materialized path) and the additional memberships (BR-F08-06).
 */
export class DatabaseCategoryTree implements CategoryTree {
  async descendants(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await db.execute<{ id: string }>(sql`
      select d.id from category c
      join category d on d.environment_id = c.environment_id and d.path like c.path || '%'
      where c.id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
    return [...new Set([...ids, ...rows.rows.map((row) => row.id)])];
  }

  additionalMembership(productId: SQL, categoryIds: readonly string[]): SQL | null {
    if (categoryIds.length === 0) return null;
    return sql`exists (select 1 from product_category pc where pc.product_id = ${productId}
      and pc.category_id in (${sql.join(
        categoryIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}))`;
  }
}
