import { decodePublicId } from '@commerce/contracts';
import { db, sql, type SQL } from '@commerce/db';

// F08's side of the F07 product list and the storefront product: the `collections` and `tags`
// catalog filters (F07 §9.2.1) and the tags and collections a storefront product shows.

/** Product ids of the collections (`col_…` or slug), any of them: members that are not excluded. */
export async function collectionFilter(
  environmentId: string,
  refs: readonly string[],
): Promise<SQL | null> {
  const ids: string[] = [];
  const slugs: string[] = [];
  for (const ref of refs) {
    const id = decodePublicId('col', ref);
    if (id === undefined) slugs.push(ref);
    else ids.push(id);
  }
  const rows = await db.execute<{ id: string }>(sql`
    select id from collection where environment_id = ${environmentId}
      and (${
        ids.length > 0
          ? sql`id in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`
          : sql`false`
      }
        or ${
          slugs.length > 0
            ? sql`slug in (${sql.join(
                slugs.map((slug) => sql`${slug}`),
                sql`, `,
              )})`
            : sql`false`
        })`);
  if (rows.rows.length === 0) return null;
  return sql`p.id in (
    select cp.product_id from collection_product cp
    where cp.environment_id = ${environmentId}
      and cp.collection_id in (${sql.join(
        rows.rows.map((row) => sql`${row.id}::uuid`),
        sql`, `,
      )})
    group by cp.collection_id, cp.product_id having not bool_or(cp.is_excluded))`;
}

/** Tags by `tag_…` id or slug; `all` needs every tag. `null`: no tag matched, so no product does. */
export async function tagFilter(
  environmentId: string,
  refs: readonly string[],
  match: 'any' | 'all',
): Promise<SQL | null> {
  const ids: string[] = [];
  const slugs: string[] = [];
  for (const ref of refs) {
    const id = decodePublicId('tag', ref);
    if (id === undefined) slugs.push(ref);
    else ids.push(id);
  }
  const rows = await db.execute<{ id: string }>(sql`
    select id from tag where environment_id = ${environmentId}
      and (${
        ids.length > 0
          ? sql`id in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`
          : sql`false`
      }
        or ${
          slugs.length > 0
            ? sql`slug in (${sql.join(
                slugs.map((slug) => sql`${slug}`),
                sql`, `,
              )})`
            : sql`false`
        })`);
  if (rows.rows.length === 0 || (match === 'all' && rows.rows.length < new Set(refs).size))
    return null;
  const list = sql.join(
    rows.rows.map((row) => sql`${row.id}::uuid`),
    sql`, `,
  );
  return match === 'any'
    ? sql`p.id in (select pt.product_id from product_tag pt where pt.environment_id = ${environmentId} and pt.tag_id in (${list}))`
    : sql`p.id in (select pt.product_id from product_tag pt where pt.environment_id = ${environmentId}
        and pt.tag_id in (${list}) group by pt.product_id having count(distinct pt.tag_id) = ${rows.rows.length})`;
}

/** The public tags and the collections live in `channelId` of a product (storefront). */
export async function storefrontLabels(
  environmentId: string,
  productId: string,
  channelId: string,
): Promise<{
  tags: { name: string; slug: string }[];
  collections: { name: string; slug: string }[];
}> {
  const [tags, collections] = await Promise.all([
    db.execute<{ name: string; slug: string }>(sql`
      select t.name, t.slug from product_tag pt join tag t on t.id = pt.tag_id
      where pt.environment_id = ${environmentId} and pt.product_id = ${productId} and t.is_public
      order by lower(t.name)`),
    db.execute<{ name: string; slug: string }>(sql`
      select c.name, c.slug from collection c
      join collection_channel_listing l on l.collection_id = c.id and l.channel_id = ${channelId}
        and l.is_published and (l.published_at is null or l.published_at <= now())
        and (l.unpublish_at is null or l.unpublish_at > now())
      where c.environment_id = ${environmentId}
        and c.id in (select cp.collection_id from collection_product cp
          where cp.environment_id = ${environmentId} and cp.product_id = ${productId}
          group by cp.collection_id having not bool_or(cp.is_excluded))
      order by lower(c.name)`),
  ]);
  return { tags: tags.rows, collections: collections.rows };
}
