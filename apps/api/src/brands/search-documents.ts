import { db, sql } from '@commerce/db';

// F22 §5.1.1 (slice F22.3): brands and storefront tags of products for the search index. Tags that
// are not public never reach the index (BR-F22-002).

export async function searchBrands(ids: readonly string[], locale: string) {
  const out = new Map<string, { id: string; name: string; slug: string }>();
  if (ids.length === 0) return out;
  const found = await db.execute<{
    id: string;
    name: string;
    slug: string;
    t_name: string | null;
    t_slug: string | null;
  }>(sql`
    select b.id, b.name, b.slug, t.name as t_name, t.slug as t_slug from brand b
    left join brand_translation t on t.brand_id = b.id and t.locale = ${locale} and t.status = 'published'
    where b.id = any(${sql.param([...ids])}::uuid[]) and b.is_visible`);
  for (const row of found.rows) {
    out.set(row.id, { id: row.id, name: row.t_name ?? row.name, slug: row.t_slug ?? row.slug });
  }
  return out;
}

export async function searchTags(productIds: readonly string[]) {
  const out = new Map<string, { id: string; name: string }[]>();
  if (productIds.length === 0) return out;
  const found = await db.execute<{ product_id: string; id: string; name: string }>(sql`
    select pt.product_id, t.id, t.name from product_tag pt join tag t on t.id = pt.tag_id
    where pt.product_id = any(${sql.param([...productIds])}::uuid[]) and t.is_public
    order by pt.product_id, t.name`);
  for (const row of found.rows) {
    const list = out.get(row.product_id) ?? [];
    list.push({ id: row.id, name: row.name });
    out.set(row.product_id, list);
  }
  return out;
}

/** F22.4 fan-out: the products with a tag. */
export async function tagMembers(tagId: string, after: string | null, limit: number) {
  const found = await db.execute<{ id: string }>(sql`
    select product_id as id from product_tag where tag_id = ${tagId}
      ${after === null ? sql`` : sql`and product_id > ${after}`}
    order by product_id limit ${limit}`);
  return found.rows.map((row) => row.id);
}

/** F22.5 facets: the names of public tags (raw ids). */
export async function searchTagNames(ids: readonly string[]) {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const found = await db.execute<{ id: string; name: string }>(
    sql`select id, name from tag where id = any(${sql.param([...ids])}::uuid[]) and is_public`,
  );
  for (const row of found.rows) out.set(row.id, row.name);
  return out;
}
