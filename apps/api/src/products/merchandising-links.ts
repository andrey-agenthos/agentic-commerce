import { db, inArray, schema, sql } from '@commerce/db';
import { allowedAttributes } from '../attributes/assignment-store.js';
import { DatabaseCategoryTree } from '../categories/category-tree.js';
import type { MerchandisingProducts, RelationProduct } from '../merchandising/ports.js';
import type { CategoryTree } from './ports.js';

/** What F11 reads of products and variants for relations (F07 owns the rows). */
export class DatabaseMerchandisingProducts implements MerchandisingProducts {
  constructor(private readonly categories: CategoryTree = new DatabaseCategoryTree()) {}

  async find(
    environmentId: string,
    ids: readonly string[],
    options: { includeDeleted?: boolean } = {},
  ): Promise<Map<string, RelationProduct>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({
        id: schema.product.id,
        name: schema.product.name,
        slug: schema.product.slug,
        status: schema.product.status,
        deletedAt: schema.product.deleted_at,
      })
      .from(schema.product)
      .where(
        sql`${schema.product.environment_id} = ${environmentId} and ${inArray(schema.product.id, [...ids])}
          ${options.includeDeleted === true ? sql`` : sql`and ${schema.product.deleted_at} is null`}`,
      );
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          name: row.name,
          slug: row.slug,
          status: row.deletedAt === null ? row.status : 'deleted',
        },
      ]),
    );
  }

  async variantOwners(environmentId: string, ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({ id: schema.productVariant.id, productId: schema.productVariant.product_id })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.environment_id} = ${environmentId}
          and ${inArray(schema.productVariant.id, [...ids])}
          and ${schema.productVariant.deleted_at} is null`,
      );
    return new Map(rows.map((row) => [row.id, row.productId]));
  }

  async variantsOf(
    environmentId: string,
    productIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (productIds.length === 0) return out;
    const rows = await db
      .select({ id: schema.productVariant.id, productId: schema.productVariant.product_id })
      .from(schema.productVariant)
      .innerJoin(schema.product, sql`${schema.product.id} = ${schema.productVariant.product_id}`)
      .where(
        sql`${schema.productVariant.environment_id} = ${environmentId}
          and ${inArray(schema.productVariant.product_id, [...productIds])}
          and ${schema.productVariant.deleted_at} is null`,
      )
      .orderBy(
        sql`(${schema.productVariant.id} = ${schema.product.default_variant_id}) desc`,
        schema.productVariant.sort_order,
        schema.productVariant.id,
      );
    for (const row of rows) {
      const list = out.get(row.productId) ?? [];
      list.push(row.id);
      out.set(row.productId, list);
    }
    return out;
  }

  async publishedAt(
    environmentId: string,
    productIds: readonly string[],
  ): Promise<Map<string, Date>> {
    if (productIds.length === 0) return new Map();
    const rows = await db
      .select({
        id: schema.product.id,
        at: sql<Date>`coalesce(${schema.product.first_published_at}, ${schema.product.created_at})`,
      })
      .from(schema.product)
      .where(
        sql`${schema.product.environment_id} = ${environmentId} and ${inArray(schema.product.id, [...productIds])}`,
      );
    return new Map(rows.map((row) => [row.id, new Date(row.at)]));
  }

  async ratings(
    environmentId: string,
    productIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (productIds.length === 0) return new Map();
    const rows = await db
      .select({ id: schema.product.id, rating: schema.product.rating_average })
      .from(schema.product)
      .where(
        sql`${schema.product.environment_id} = ${environmentId}
          and ${inArray(schema.product.id, [...productIds])}
          and ${schema.product.rating_average} is not null`,
      );
    return new Map(rows.map((row) => [row.id, Number(row.rating)]));
  }

  async margins(
    environmentId: string,
    productIds: readonly string[],
    channelId: string | null,
  ): Promise<Map<string, number>> {
    if (productIds.length === 0) return new Map();
    const listing = schema.variantChannelListing;
    const price = sql`least(${listing.price_amount}, ${listing.discounted_price_amount})`;
    const rows = await db
      .select({
        id: schema.productVariant.product_id,
        margin: sql<number>`(min((${price} - ${listing.cost_amount}) / ${price}) * 100)::float8`,
      })
      .from(listing)
      .innerJoin(schema.productVariant, sql`${schema.productVariant.id} = ${listing.variant_id}`)
      .where(
        sql`${listing.environment_id} = ${environmentId}
          and ${inArray(schema.productVariant.product_id, [...productIds])}
          and ${schema.productVariant.deleted_at} is null
          and ${listing.cost_amount} is not null and ${price} > 0
          ${channelId === null ? sql`` : sql`and ${listing.channel_id} = ${channelId}::uuid`}`,
      )
      .groupBy(schema.productVariant.product_id);
    return new Map(rows.map((row) => [row.id, row.margin]));
  }

  async storefrontAttributes(productTypeIds: readonly string[]): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    for (const typeId of new Set(productTypeIds)) {
      for (const level of ['product', 'variant'] as const) {
        for (const [id, entry] of await allowedAttributes(level, typeId)) {
          if (!entry.attribute.visible_in_storefront) continue;
          out.set(id, entry.keySpec || out.get(id) === true);
        }
      }
    }
    return out;
  }

  async inCategories(
    environmentId: string,
    categoryIds: readonly string[],
    limit: number,
  ): Promise<string[]> {
    if (categoryIds.length === 0) return [];
    const rows = await db
      .select({ id: schema.product.id })
      .from(schema.product)
      .where(
        sql`${schema.product.environment_id} = ${environmentId}
          and ${inArray(schema.product.primary_category_id, [...categoryIds])}
          and ${schema.product.first_published_at} is not null
          and ${schema.product.deleted_at} is null`,
      )
      .orderBy(schema.product.id)
      .limit(limit);
    return rows.map((row) => row.id);
  }

  async active(environmentId: string): Promise<{ id: string; category_id: string | null }[]> {
    return db
      .select({ id: schema.product.id, category_id: schema.product.primary_category_id })
      .from(schema.product)
      .where(
        sql`${schema.product.environment_id} = ${environmentId}
          and ${schema.product.status} = 'active' and ${schema.product.deleted_at} is null`,
      )
      .orderBy(schema.product.id);
  }

  async inCategoryTree(environmentId: string, categoryId: string): Promise<string[]> {
    const categoryIds = await this.categories.descendants([categoryId]);
    const rows = await db
      .select({ id: schema.product.id })
      .from(schema.product)
      .where(
        sql`${schema.product.environment_id} = ${environmentId}
          and ${inArray(schema.product.primary_category_id, categoryIds)}
          and ${schema.product.deleted_at} is null`,
      );
    return rows.map((row) => row.id);
  }

  async kinds(
    environmentId: string,
    ids: readonly string[],
  ): Promise<Map<string, { category_id: string | null; product_type_id: string | null }>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({
        id: schema.product.id,
        categoryId: schema.product.primary_category_id,
        typeId: schema.product.product_type_id,
      })
      .from(schema.product)
      .where(
        sql`${schema.product.environment_id} = ${environmentId} and ${inArray(schema.product.id, [...ids])}
          and ${schema.product.deleted_at} is null`,
      );
    return new Map(
      rows.map((row) => [row.id, { category_id: row.categoryId, product_type_id: row.typeId }]),
    );
  }
}
