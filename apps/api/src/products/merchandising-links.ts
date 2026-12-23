import { db, inArray, schema, sql } from '@commerce/db';
import type { MerchandisingProducts, RelationProduct } from '../merchandising/ports.js';

/** What F11 reads of products and variants for relations (F07 owns the rows). */
export class DatabaseMerchandisingProducts implements MerchandisingProducts {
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
