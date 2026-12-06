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

/**
 * BR-F08-23: removes the pins of products that are in neither their category nor one of its
 * descendants and closes the gaps (positions stay dense, BR-F08-21). Returns what is left of each
 * category that lost a pin, for its `category.pins_changed` event.
 */
export async function removeStaleCategoryPins(
  environmentId: string,
): Promise<{ categoryId: string; pins: { productId: string; position: number }[] }[]> {
  const inCategory = sql`coalesce(
    p.primary_category_id in (select id from category
                              where environment_id = ${environmentId} and path like c.path || '%')
    or exists (select 1 from product_category pc
               where pc.product_id = p.id
                 and pc.category_id in (select id from category
                                        where environment_id = ${environmentId}
                                          and path like c.path || '%')), false)`;
  const stale = await db.execute<{ category_id: string }>(sql`
    select distinct pin.category_id::text as category_id
    from category_product_pin pin
    join category c on c.id = pin.category_id
    join product p on p.id = pin.product_id
    where pin.environment_id = ${environmentId} and not ${inCategory}`);
  const changed: { categoryId: string; pins: { productId: string; position: number }[] }[] = [];
  for (const { category_id: categoryId } of stale.rows) {
    await db.execute(sql`
      delete from category_product_pin pin using category c, product p
      where pin.category_id = ${categoryId}::uuid and c.id = pin.category_id
        and p.id = pin.product_id and not ${inCategory}`);
    // The unique position index forbids a shifting update, so the remaining pins are rewritten.
    const kept = await db.execute<{
      product_id: string;
      pinned_at: string;
      pinned_by_type: string | null;
      pinned_by_id: string | null;
    }>(sql`
      select product_id::text, pinned_at::text, pinned_by_type, pinned_by_id::text
      from category_product_pin where category_id = ${categoryId}::uuid order by position`);
    await db.execute(sql`delete from category_product_pin where category_id = ${categoryId}::uuid`);
    for (const [index, row] of kept.rows.entries()) {
      await db.execute(sql`
        insert into category_product_pin
          (environment_id, category_id, product_id, position, pinned_at, pinned_by_type, pinned_by_id)
        values (${environmentId}::uuid, ${categoryId}::uuid, ${row.product_id}::uuid, ${index + 1},
                ${row.pinned_at}::timestamptz, ${row.pinned_by_type}, ${row.pinned_by_id}::uuid)`);
    }
    changed.push({
      categoryId,
      pins: kept.rows.map((row, index) => ({ productId: row.product_id, position: index + 1 })),
    });
  }
  return changed;
}
