import { db, sql, type SQL } from '@commerce/db';
import type {
  CatalogListing,
  CatalogProduct,
  CatalogVariant,
  PriceListCatalog,
  ScopeFacts,
  StorefrontFacts,
} from '../price-lists/ports.js';

// F07's internal read model for F12 price lists (F12 §2: variants, products, channel listings) and
// the F08 memberships `adjust_scope` is evaluated against (F12 §5.7.1). F12 reads the catalog only
// through this port; it runs in the caller's scope and transaction.

const uuids = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

type VariantRow = {
  variant_id: string;
  product_id: string;
  sku: string | null;
  name: string | null;
  product_name: string;
  product_type_id: string;
  brand_id: string | null;
  kind: string;
};

const VARIANT_SELECT = sql`
  select v.id as variant_id, v.product_id, v.sku::text as sku, v.name, p.name as product_name,
         p.product_type_id, p.brand_id, t.kind
  from product_variant v
  join product p on p.id = v.product_id
  join product_type t on t.id = p.product_type_id`;

const toVariant = (row: VariantRow): CatalogVariant => ({
  variant_id: row.variant_id,
  product_id: row.product_id,
  sku: row.sku,
  name: row.name,
  product_name: row.product_name,
  product_type_id: row.product_type_id,
  brand_id: row.brand_id,
  is_gift_card: row.kind === 'gift_card',
});

type ProductRow = {
  product_id: string;
  name: string;
  kind: string;
  external_reference: string | null;
};

const PRODUCT_SELECT = sql`
  select p.id as product_id, p.name, t.kind, p.external_reference
  from product p join product_type t on t.id = p.product_type_id`;

const toProduct = (row: ProductRow): CatalogProduct => ({
  product_id: row.product_id,
  name: row.name,
  is_gift_card: row.kind === 'gift_card',
  external_reference: row.external_reference,
});

export class DbPriceListCatalog implements PriceListCatalog {
  async variants(ids: readonly string[]): Promise<Map<string, CatalogVariant>> {
    if (ids.length === 0) return new Map();
    const rows = await db.execute<VariantRow>(
      sql`${VARIANT_SELECT} where v.id in (${uuids(ids)}) and v.deleted_at is null and p.deleted_at is null`,
    );
    return new Map(rows.rows.map((row) => [row.variant_id, toVariant(row)]));
  }

  async variantsBySku(skus: readonly string[]): Promise<Map<string, CatalogVariant>> {
    if (skus.length === 0) return new Map();
    const rows = await db.execute<VariantRow>(
      sql`${VARIANT_SELECT} where v.sku in (${sql.join(
        skus.map((sku) => sql`${sku}::citext`),
        sql`, `,
      )}) and v.deleted_at is null and p.deleted_at is null`,
    );
    const bySku = new Map(rows.rows.map((row) => [(row.sku ?? '').toLowerCase(), toVariant(row)]));
    const out = new Map<string, CatalogVariant>();
    for (const sku of skus) {
      const found = bySku.get(sku.toLowerCase());
      if (found) out.set(sku, found);
    }
    return out;
  }

  async products(ids: readonly string[]): Promise<Map<string, CatalogProduct>> {
    if (ids.length === 0) return new Map();
    const rows = await db.execute<ProductRow>(
      sql`${PRODUCT_SELECT} where p.id in (${uuids(ids)}) and p.deleted_at is null`,
    );
    return new Map(rows.rows.map((row) => [row.product_id, toProduct(row)]));
  }

  async productsByExternalReference(refs: readonly string[]): Promise<Map<string, CatalogProduct>> {
    if (refs.length === 0) return new Map();
    const rows = await db.execute<ProductRow>(
      sql`${PRODUCT_SELECT} where p.external_reference in (${sql.join(
        refs.map((ref) => sql`${ref}`),
        sql`, `,
      )}) and p.deleted_at is null`,
    );
    return new Map(rows.rows.map((row) => [row.external_reference ?? '', toProduct(row)]));
  }

  async variantsOfProducts(productIds: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (productIds.length === 0) return out;
    const rows = await db.execute<{ id: string; product_id: string }>(
      sql`select id, product_id from product_variant where product_id in (${uuids(productIds)}) and deleted_at is null`,
    );
    for (const row of rows.rows) {
      const list = out.get(row.product_id) ?? [];
      list.push(row.id);
      out.set(row.product_id, list);
    }
    return out;
  }

  async listings(
    channelId: string,
    variantIds: readonly string[],
  ): Promise<Map<string, CatalogListing>> {
    if (variantIds.length === 0) return new Map();
    const rows = await db.execute<{
      variant_id: string;
      price_amount: string | null;
      compare_at_amount: string | null;
      cost_amount: string | null;
      currency: string;
    }>(sql`
      select variant_id, price_amount::text, compare_at_amount::text, cost_amount::text, currency
      from variant_channel_listing
      where channel_id = ${channelId}::uuid and variant_id in (${uuids(variantIds)})`);
    return new Map(
      rows.rows.map((row) => [
        row.variant_id,
        {
          price: row.price_amount,
          compare_at: row.compare_at_amount,
          cost: row.cost_amount,
          currency: row.currency,
        },
      ]),
    );
  }

  async listedInCurrency(currency: string, variantIds: readonly string[]): Promise<Set<string>> {
    if (variantIds.length === 0) return new Set();
    const rows = await db.execute<{ variant_id: string }>(sql`
      select distinct variant_id from variant_channel_listing
      where currency = ${currency} and price_amount is not null and variant_id in (${uuids(variantIds)})`);
    return new Set(rows.rows.map((row) => row.variant_id));
  }

  async scopeFacts(variantIds: readonly string[]): Promise<Map<string, ScopeFacts>> {
    const out = new Map<string, ScopeFacts>();
    if (variantIds.length === 0) return out;
    const rows = await db.execute<{
      variant_id: string;
      category_ids: string[] | null;
      category_paths: string[] | null;
      collection_ids: string[] | null;
    }>(sql`
      select v.id as variant_id,
        (select array_agg(pc.category_id::text) from product_category pc where pc.product_id = v.product_id) as category_ids,
        (select array_agg(c.path) from product_category pc join category c on c.id = pc.category_id
          where pc.product_id = v.product_id) as category_paths,
        (select array_agg(distinct cp.collection_id::text) from collection_product cp
          where cp.product_id = v.product_id and not cp.is_excluded) as collection_ids
      from product_variant v where v.id in (${uuids(variantIds)})`);
    for (const row of rows.rows) {
      const ancestors = new Set<string>();
      for (const path of row.category_paths ?? []) {
        for (const part of path.split('/')) if (part) ancestors.add(part);
      }
      out.set(row.variant_id, {
        category_ids: row.category_ids ?? [],
        category_paths: [...ancestors],
        collection_ids: row.collection_ids ?? [],
      });
    }
    return out;
  }

  async storefrontFacts(
    channelId: string,
    variantIds: readonly string[],
    now: Date,
  ): Promise<Map<string, StorefrontFacts>> {
    if (variantIds.length === 0) return new Map();
    // The visibility of the storefront product read (§8.8) and its Omnibus prior price (§8.6).
    const rows = await db.execute<{ variant_id: string; prior_price: string | null }>(sql`
      select v.id as variant_id,
        case when coalesce((select s.catalog_settings->>'omnibus_mode' from store_settings s limit 1), 'eu') <> 'off'
               and t.kind <> 'gift_card' and l.reduction_started_at is not null
             then coalesce(l.prior_price_override_amount, l.prior_price_amount)::text end as prior_price
      from product_variant v
      join product p on p.id = v.product_id
      join product_type t on t.id = p.product_type_id
      join product_channel_listing c on c.product_id = p.id and c.channel_id = ${channelId}::uuid
      join variant_channel_listing l on l.variant_id = v.id and l.channel_id = ${channelId}::uuid
      where v.id in (${uuids(variantIds)}) and v.deleted_at is null
        and p.deleted_at is null and p.status = 'active' and c.is_visible_cached
        and (c.unpublish_at is null or c.unpublish_at > ${now}) and l.price_amount is not null`);
    return new Map(rows.rows.map((row) => [row.variant_id, { prior_price: row.prior_price }]));
  }

  async search(
    text: string,
    limit: number,
  ): Promise<{ variant_ids: string[]; product_ids: string[] }> {
    const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await db.execute<{ variant_id: string; product_id: string }>(sql`
      select v.id as variant_id, v.product_id from product_variant v join product p on p.id = v.product_id
      where v.deleted_at is null and p.deleted_at is null and (v.sku::text ilike ${like} or p.name ilike ${like})
      limit ${limit}`);
    return {
      variant_ids: rows.rows.map((row) => row.variant_id),
      product_ids: [...new Set(rows.rows.map((row) => row.product_id))],
    };
  }

  async pricedVariants(channelId: string): Promise<string[]> {
    const rows = await db.execute<{ variant_id: string }>(sql`
      select l.variant_id from variant_channel_listing l
      join product_variant v on v.id = l.variant_id
      join product p on p.id = v.product_id
      where l.channel_id = ${channelId}::uuid and l.price_amount is not null
        and v.deleted_at is null and p.deleted_at is null
      order by l.variant_id`);
    return rows.rows.map((row) => row.variant_id);
  }
}
