import { db, sql } from '@commerce/db';
import type {
  ReviewCatalog,
  ReviewCatalogDisplays,
  ReviewedProduct,
} from '../customers/review-ports.js';

// What F14 reviews read of products (F07 owns the rows), and F07's internal
// `product.set_rating_cache` (F07 §9; slice F14.12).

const ids = (list: readonly string[]) =>
  sql.join(
    list.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

type Row = { id: string; name: string; slug: string; published: boolean };

const SELECT = sql`
  select p.id::text, p.name, p.slug,
         (p.status = 'active' and exists (
            select 1 from product_channel_listing l
             where l.product_id = p.id and l.is_visible_cached)) as published
    from product p`;

const present = (row: Row): ReviewedProduct => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  published: row.published,
});

export class DatabaseReviewCatalog implements ReviewCatalog {
  async products(environmentId: string, list: readonly string[]) {
    if (list.length === 0) return new Map<string, ReviewedProduct>();
    const rows = await db.execute<Row>(sql`${SELECT}
      where p.environment_id = ${environmentId}::uuid and p.id in (${ids(list)})
        and p.deleted_at is null`);
    return new Map(rows.rows.map((row) => [row.id, present(row)]));
  }

  async productBySlug(environmentId: string, slug: string) {
    const rows = await db.execute<Row>(sql`${SELECT}
      where p.environment_id = ${environmentId}::uuid and p.deleted_at is null
        and (p.slug = ${slug} or exists (
              select 1 from product_translation t where t.product_id = p.id and t.slug = ${slug}))
      limit 1`);
    const row = rows.rows[0];
    return row ? present(row) : undefined;
  }

  async displays(
    environmentId: string,
    productIds: readonly string[],
    variantIds: readonly string[],
  ): Promise<ReviewCatalogDisplays> {
    const out: ReviewCatalogDisplays = { products: new Map(), variants: new Map() };
    if (productIds.length > 0) {
      const rows = await db.execute<{
        id: string;
        name: string;
        slug: string;
        thumbnail_asset_id: string | null;
      }>(sql`
        select p.id::text, p.name, p.slug,
               (select m.asset_id::text from product_media m where m.product_id = p.id
                 order by (m.role = 'thumbnail') desc, m.sort_order limit 1) as thumbnail_asset_id
          from product p
         where p.environment_id = ${environmentId}::uuid and p.id in (${ids(productIds)})`);
      for (const row of rows.rows) {
        out.products.set(row.id, {
          name: row.name,
          slug: row.slug,
          thumbnailAssetId: row.thumbnail_asset_id,
        });
      }
    }
    if (variantIds.length > 0) {
      const rows = await db.execute<{ id: string; name: string | null }>(sql`
        select id::text, name from product_variant
         where environment_id = ${environmentId}::uuid and id in (${ids(variantIds)})`);
      for (const row of rows.rows) out.variants.set(row.id, { name: row.name });
    }
    return out;
  }

  async variantOwners(environmentId: string, list: readonly string[]) {
    if (list.length === 0) return new Map<string, string>();
    const rows = await db.execute<{ id: string; product_id: string }>(sql`
      select id::text, product_id::text from product_variant
       where environment_id = ${environmentId}::uuid and id in (${ids(list)})
         and deleted_at is null`);
    return new Map(rows.rows.map((row) => [row.id, row.product_id]));
  }

  async setRatingCache(
    environmentId: string,
    productId: string,
    average: string | null,
    count: number,
  ): Promise<void> {
    await db.execute(sql`
      update product set rating_average = ${average}::numeric, rating_count = ${count}
       where environment_id = ${environmentId}::uuid and id = ${productId}::uuid
         and (rating_average is distinct from ${average}::numeric or rating_count <> ${count})`);
  }
}
