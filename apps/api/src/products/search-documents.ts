import { db, sql } from '@commerce/db';
import type { CatalogProduct, CatalogVariant, SearchCatalog } from '../search/projection-ports.js';

// F22 §5.1.1 / §8.1 (slice F22.3): the products a channel lists, read for the search index. Owned
// here because these are the product tables (F07); search reads them only through this port.

type ProductRow = {
  id: string;
  slug: string;
  name: string;
  description_plaintext: string | null;
  seo_keywords: string | null;
  search_keywords: string | null;
  product_type_id: string;
  product_kind: string;
  brand_id: string | null;
  primary_category_id: string | null;
  default_variant_id: string | null;
  created_at: Date | string;
  published_at: Date | string | null;
  available_for_purchase_at: Date | string | null;
  currency: string;
  decimals: number;
  price_min_amount: string | null;
  price_max_amount: string | null;
  discounted_price_min_amount: string | null;
  discounted_price_max_amount: string | null;
  rating_average: string | null;
  rating_count: number;
  search_boost: number;
  t_name: string | null;
  t_slug: string | null;
  t_description: string | null;
};

type VariantRow = {
  id: string;
  product_id: string;
  sku: string | null;
  gtin: string | null;
  mpn: string | null;
  name: string;
  t_name: string | null;
  sort_order: number;
  price_amount: string;
  discounted_price_amount: string | null;
  compare_at_amount: string | null;
};

const date = (value: Date | string | null) => (value === null ? null : new Date(value));

/** §5.1.1: active, not deleted, published and listed now, and a priced variant in the channel. */
const eligibleWhere = (channelId: string, now: Date) => sql`
  p.status = 'active' and p.deleted_at is null
  and l.channel_id = ${channelId} and l.is_published and l.visible_in_listings
  and l.published_at is not null and l.published_at <= ${now}
  and (l.unpublish_at is null or l.unpublish_at > ${now})
  and exists (
    select 1 from variant_channel_listing vl join product_variant v on v.id = vl.variant_id
    where v.product_id = p.id and v.deleted_at is null
      and vl.channel_id = ${channelId} and vl.price_amount is not null)`;

export class DatabaseSearchCatalog implements SearchCatalog {
  async productsOf(variantIds: readonly string[]) {
    if (variantIds.length === 0) return new Map<string, string>();
    const found = await db.execute<{ id: string; product_id: string }>(sql`
      select id, product_id from product_variant
      where id = any(${sql.param([...variantIds])}::uuid[])`);
    return new Map(found.rows.map((row) => [row.id, row.product_id]));
  }

  async transitions(channelId: string, ids: readonly string[], now: Date) {
    if (ids.length === 0) return new Map<string, Date>();
    const found = await db.execute<{ id: string; at: Date | string }>(sql`
      select p.id, least(
          case when l.published_at > ${now} then l.published_at end,
          case when l.unpublish_at > ${now} then l.unpublish_at end) as at
      from product p join product_channel_listing l on l.product_id = p.id
      where p.id = any(${sql.param([...ids])}::uuid[]) and l.channel_id = ${channelId}
        and p.status = 'active' and p.deleted_at is null and l.is_published
        and (l.published_at > ${now} or l.unpublish_at > ${now})`);
    return new Map(found.rows.map((row) => [row.id, new Date(row.at)]));
  }

  async sample(channelId: string, ratio: number, now: Date) {
    const found = await db.execute<{ id: string }>(sql`
      select p.id from product p join product_channel_listing l on l.product_id = p.id
      where ${eligibleWhere(channelId, now)} and random() < ${ratio}
      order by p.id limit 10000`);
    return found.rows.map((row) => row.id);
  }

  async eligible(channelId: string, after: string | null, limit: number, now: Date) {
    const found = await db.execute<{ id: string }>(sql`
      select p.id from product p join product_channel_listing l on l.product_id = p.id
      where ${eligibleWhere(channelId, now)}
        ${after === null ? sql`` : sql`and p.id > ${after}`}
      order by p.id limit ${limit}`);
    return found.rows.map((row) => row.id);
  }

  async countEligible(channelId: string, now: Date) {
    const found = await db.execute<{ n: string }>(sql`
      select count(*)::text as n from product p join product_channel_listing l on l.product_id = p.id
      where ${eligibleWhere(channelId, now)}`);
    return Number(found.rows[0]?.n ?? 0);
  }

  async load(
    channelId: string,
    locale: string,
    ids: readonly string[],
    now: Date,
  ): Promise<CatalogProduct[]> {
    if (ids.length === 0) return [];
    const products = await db.execute<ProductRow>(sql`
      select p.id, p.slug, p.name, p.description_plaintext, p.seo_keywords, p.search_keywords,
        p.product_type_id, pt.kind as product_kind, p.brand_id, p.primary_category_id,
        p.default_variant_id, p.created_at, l.published_at, l.available_for_purchase_at,
        l.currency, coalesce(cur.decimals, 2)::int as decimals,
        l.price_min_amount, l.price_max_amount, l.discounted_price_min_amount,
        l.discounted_price_max_amount, p.rating_average, p.rating_count, p.search_boost,
        t.name as t_name, t.slug as t_slug, t.description_plaintext as t_description
      from product p
      join product_channel_listing l on l.product_id = p.id
      join product_type pt on pt.id = p.product_type_id
      left join currency cur on cur.code = l.currency
      left join product_translation t
        on t.product_id = p.id and t.locale = ${locale} and t.status = 'published'
      where p.id = any(${sql.param([...ids])}::uuid[]) and ${eligibleWhere(channelId, now)}
      order by p.id`);
    if (products.rows.length === 0) return [];
    const variants = await db.execute<VariantRow>(sql`
      select v.id, v.product_id, v.sku, v.gtin, v.mpn, v.name, vt.name as t_name, v.sort_order,
        vl.price_amount, vl.discounted_price_amount, vl.compare_at_amount
      from product_variant v
      join variant_channel_listing vl on vl.variant_id = v.id and vl.channel_id = ${channelId}
      left join product_variant_translation vt
        on vt.variant_id = v.id and vt.locale = ${locale} and vt.status = 'published'
      where v.product_id = any(${sql.param(products.rows.map((row) => row.id))}::uuid[])
        and v.deleted_at is null and vl.price_amount is not null
      order by v.product_id, v.sort_order, v.id`);
    const byProduct = new Map<string, VariantRow[]>();
    for (const row of variants.rows) {
      const list = byProduct.get(row.product_id) ?? [];
      list.push(row);
      byProduct.set(row.product_id, list);
    }
    return products.rows.map((row) => {
      const own = byProduct.get(row.id) ?? [];
      const out: CatalogVariant[] = own.map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        gtin: variant.gtin,
        mpn: variant.mpn,
        name: variant.t_name ?? variant.name,
        is_default: variant.id === row.default_variant_id,
        price: variant.price_amount,
        discounted_price: variant.discounted_price_amount,
        compare_at: variant.compare_at_amount,
      }));
      return {
        id: row.id,
        slug: row.t_slug ?? row.slug,
        name: row.t_name ?? row.name,
        description: row.t_description ?? row.description_plaintext,
        seo_keywords: row.seo_keywords,
        search_keywords: row.search_keywords,
        product_type_id: row.product_type_id,
        product_kind: row.product_kind,
        brand_id: row.brand_id,
        primary_category_id: row.primary_category_id,
        created_at: new Date(row.created_at),
        published_at: date(row.published_at),
        available_for_purchase_at: date(row.available_for_purchase_at),
        currency: row.currency,
        decimals: row.decimals,
        price_min: row.price_min_amount,
        price_max: row.price_max_amount,
        discounted_price_min: row.discounted_price_min_amount,
        discounted_price_max: row.discounted_price_max_amount,
        rating_avg: row.rating_average,
        rating_count: row.rating_count,
        search_boost: row.search_boost,
        variants: out,
      };
    });
  }
}

/** F22.4 fan-out: the live products of a brand (the brand column is a product column). */
export async function brandMembers(brandId: string, after: string | null, limit: number) {
  const found = await db.execute<{ id: string }>(sql`
    select id from product where brand_id = ${brandId} and deleted_at is null
      ${after === null ? sql`` : sql`and id > ${after}`}
    order by id limit ${limit}`);
  return found.rows.map((row) => row.id);
}

/**
 * F22.4 fan-out: the products whose primary category is the category or one of its descendants
 * (`descendants` from the category module); the primary category is a product column.
 */
export async function primaryCategoryMembers(
  categoryIds: readonly string[],
  after: string | null,
  limit: number,
) {
  if (categoryIds.length === 0) return [];
  const found = await db.execute<{ id: string }>(sql`
    select id from product
    where primary_category_id = any(${sql.param([...categoryIds])}::uuid[]) and deleted_at is null
      ${after === null ? sql`` : sql`and id > ${after}`}
    order by id limit ${limit}`);
  return found.rows.map((row) => row.id);
}
