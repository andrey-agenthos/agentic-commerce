import { db, sql } from '@commerce/db';
import type { TaxonomyCategory } from '../search/projection-ports.js';

// F22 §5.1.1 (slice F22.3): the categories of products for the search index, primary first, each
// with its ancestor ids (`path_ids`) for hierarchical filters. Hidden categories are left out.

type CategoryRow = {
  product_id: string;
  id: string;
  name: string;
  slug: string;
  path: string;
  depth: number;
  t_name: string | null;
  t_slug: string | null;
  rank: number;
  sort_order: number;
};

export async function searchCategories(
  products: readonly { id: string; primary_category_id: string | null }[],
  locale: string,
): Promise<Map<string, TaxonomyCategory[]>> {
  const out = new Map<string, TaxonomyCategory[]>();
  if (products.length === 0) return out;
  const primary = products.filter((product) => product.primary_category_id !== null);
  const found = await db.execute<CategoryRow>(sql`
    with links as (
      select pc.product_id, pc.category_id, 1 as rank, pc.sort_order from product_category pc
      where pc.product_id = any(${sql.param(products.map((product) => product.id))}::uuid[])
      union all
      select x.product_id, x.category_id, 0, 0
      from unnest(${sql.param(primary.map((product) => product.id))}::uuid[],
                  ${sql.param(primary.map((product) => product.primary_category_id))}::uuid[])
        as x(product_id, category_id)
    )
    select distinct on (l.product_id, c.id) l.product_id, c.id, c.name, c.slug, c.path, c.depth,
      t.name as t_name, t.slug as t_slug, l.rank, l.sort_order
    from links l join category c on c.id = l.category_id
    left join category_translation t
      on t.category_id = c.id and t.locale = ${locale} and t.status = 'published'
    where c.is_visible
    order by l.product_id, c.id, l.rank, l.sort_order`);
  const ranked = [...found.rows].sort(
    (a, b) =>
      a.product_id.localeCompare(b.product_id) || a.rank - b.rank || a.sort_order - b.sort_order,
  );
  for (const row of ranked) {
    const list = out.get(row.product_id) ?? [];
    list.push({
      id: row.id,
      name: row.t_name ?? row.name,
      slug: row.t_slug ?? row.slug,
      path_ids: row.path.split('/').filter((part) => part.length > 0),
      depth: row.depth,
    });
    out.set(row.product_id, list);
  }
  return out;
}

/** F22.4 fan-out: the products in a category or one of its descendants. */
export async function categoryMembers(categoryId: string, after: string | null, limit: number) {
  const found = await db.execute<{ id: string }>(sql`
    select distinct pc.product_id as id from product_category pc
    join category c on c.id = pc.category_id
    join category root on root.id = ${categoryId}
    where c.path like root.path || '%'
      ${after === null ? sql`` : sql`and pc.product_id > ${after}`}
    order by pc.product_id limit ${limit}`);
  return found.rows.map((row) => row.id);
}

/** F22.4 fan-out: the category and its descendants. */
export async function categorySubtree(categoryId: string) {
  const found = await db.execute<{ id: string }>(sql`
    select c.id from category c join category root on root.id = ${categoryId}
    where c.path like root.path || '%'`);
  return found.rows.map((row) => row.id);
}

/** F22 facets: the names and id paths (root first, itself last) of visible categories (raw ids). */
export async function searchCategoryNodes(ids: readonly string[], locale: string) {
  const out = new Map<string, { name: string; path: string[] }>();
  if (ids.length === 0) return out;
  const found = await db.execute<{
    id: string;
    name: string;
    path: string;
    t_name: string | null;
  }>(sql`
    select c.id, c.name, c.path, t.name as t_name from category c
    left join category_translation t
      on t.category_id = c.id and t.locale = ${locale} and t.status = 'published'
    where c.id = any(${sql.param([...ids])}::uuid[]) and c.is_visible`);
  for (const row of found.rows) {
    out.set(row.id, {
      name: row.t_name ?? row.name,
      path: row.path.split('/').filter((part) => part.length > 0),
    });
  }
  return out;
}
