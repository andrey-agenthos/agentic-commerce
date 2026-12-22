// The products of categories, for callers that may not read F08's tables (03 C-27). Used by the
// F18 purchase lookup of audiences (03 C-28).
import { db, sql } from '@commerce/db';

/** Raw product ids of the categories (primary and additional), with their subcategories. */
export async function productIdsInCategories(
  categoryIds: readonly string[],
  includeDescendants: boolean,
): Promise<string[]> {
  if (categoryIds.length === 0) return [];
  const roots = sql`array[${sql.join(
    categoryIds.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;
  const tree = includeDescendants
    ? sql`with recursive tree as (
        select id from category where id = any(${roots})
        union select c.id from category c join tree t on c.parent_id = t.id)`
    : sql`with tree as (select id from category where id = any(${roots}))`;
  const found = await db.execute<{ id: string }>(sql`
    ${tree}
    select p.id::text as id from product p where p.primary_category_id in (select id from tree)
    union
    select pc.product_id::text from product_category pc
     where pc.category_id in (select id from tree)`);
  return found.rows.map((row) => row.id);
}
