import { db, sql } from '@commerce/db';

// F22 §5.1.1 (slice F22.3): the collections a product shows in, in a channel: published there
// now, the product a member (not excluded), with its position for the `featured` sort.

export async function searchCollections(
  productIds: readonly string[],
  channelId: string,
  locale: string,
  now: Date,
) {
  const out = new Map<
    string,
    { id: string; name: string; slug: string; position: number | null }[]
  >();
  if (productIds.length === 0) return out;
  const found = await db.execute<{
    product_id: string;
    id: string;
    name: string;
    slug: string;
    t_name: string | null;
    t_slug: string | null;
    position: number | null;
  }>(sql`
    select distinct on (cp.product_id, c.id) cp.product_id, c.id, c.name, c.slug,
      t.name as t_name, t.slug as t_slug, cp.position
    from collection_product cp
    join collection c on c.id = cp.collection_id
    join collection_channel_listing cl on cl.collection_id = c.id and cl.channel_id = ${channelId}
    left join collection_translation t
      on t.collection_id = c.id and t.locale = ${locale} and t.status = 'published'
    where cp.product_id = any(${sql.param([...productIds])}::uuid[])
      and not cp.is_excluded
      and (cp.channel_id is null or cp.channel_id = ${channelId})
      and cl.is_published and (cl.published_at is null or cl.published_at <= ${now})
      and (cl.unpublish_at is null or cl.unpublish_at > ${now})
    order by cp.product_id, c.id, (cp.channel_id is null)`);
  for (const row of found.rows) {
    const list = out.get(row.product_id) ?? [];
    list.push({
      id: row.id,
      name: row.t_name ?? row.name,
      slug: row.t_slug ?? row.slug,
      position: row.position,
    });
    out.set(row.product_id, list);
  }
  return out;
}

/** F22.4 fan-out: the member products of a collection (any channel). */
export async function collectionMembers(collectionId: string, after: string | null, limit: number) {
  const found = await db.execute<{ id: string }>(sql`
    select distinct product_id as id from collection_product where collection_id = ${collectionId}
      ${after === null ? sql`` : sql`and product_id > ${after}`}
    order by product_id limit ${limit}`);
  return found.rows.map((row) => row.id);
}

/** F22.5 facets: the names of collections (raw ids) in a locale. */
export async function searchCollectionNames(ids: readonly string[], locale: string) {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const found = await db.execute<{ id: string; name: string; t_name: string | null }>(sql`
    select c.id, c.name, t.name as t_name from collection c
    left join collection_translation t
      on t.collection_id = c.id and t.locale = ${locale} and t.status = 'published'
    where c.id = any(${sql.param([...ids])}::uuid[])`);
  for (const row of found.rows) out.set(row.id, row.t_name ?? row.name);
  return out;
}
