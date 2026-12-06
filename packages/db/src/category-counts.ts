import { sql } from 'drizzle-orm';
import { db } from './client.js';

/**
 * Refreshes the cached counts of categories (F08 §8.13): `children_count`, `product_count_direct`
 * (non-deleted products with the category as primary or additional category) and
 * `product_count_total` (the same including descendants, each product once). Also refreshes the
 * ancestors, whose totals change with them. Runs in the caller's environment scope, from the API
 * after an assignment and from the worker after product events.
 */
export async function recountCategoryCaches(
  environmentId: string,
  categoryIds: readonly string[],
): Promise<number> {
  const ids = [...new Set(categoryIds)];
  if (ids.length === 0) return 0;
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const result = await db.execute(sql`
    with targets as (
      select distinct a.id
      from category c
      join category a on a.environment_id = c.environment_id and c.path like a.path || '%'
      where c.environment_id = ${environmentId} and c.id in (${idList})
    )
    update category t set
      children_count = (
        select count(*) from category k
        where k.environment_id = t.environment_id and k.parent_id = t.id),
      product_count_direct = (
        select count(*) from product p
        where p.environment_id = t.environment_id and p.deleted_at is null
          and (p.primary_category_id = t.id
               or exists (select 1 from product_category pc
                          where pc.product_id = p.id and pc.category_id = t.id))),
      product_count_total = (
        select count(*) from product p
        where p.environment_id = t.environment_id and p.deleted_at is null
          and (p.primary_category_id in (select d.id from category d
                                          where d.environment_id = t.environment_id and d.path like t.path || '%')
               or exists (select 1 from product_category pc
                          where pc.product_id = p.id
                            and pc.category_id in (select d.id from category d
                                                    where d.environment_id = t.environment_id and d.path like t.path || '%')))),
      counts_refreshed_at = now()
    where t.environment_id = ${environmentId} and t.id in (select id from targets)`);
  return result.rowCount ?? 0;
}

/** Recounts every category of the environment (the nightly full recount). */
export async function recountAllCategories(environmentId: string): Promise<number> {
  const rows = await db.execute<{ id: string }>(
    sql`select id::text from category where environment_id = ${environmentId}`,
  );
  return recountCategoryCaches(
    environmentId,
    rows.rows.map((row) => row.id),
  );
}
