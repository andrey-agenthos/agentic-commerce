import { encodePublicId } from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type { ProductCatalogLinks, ProductFacts } from '../brands/ports.js';
import { emit } from './support.js';
import { resolveProductDependencies } from './products.module.js';
import { productService } from './service.js';

/**
 * What F08 asks of products for brands, tags and collections: the brand of a product is written
 * through the product service (`product.updated`, audit entry from F07); tag and manual
 * collection changes are reported in `product.updated` (`tag_ids`, `manual_collection_ids`).
 * F08 never writes the product table itself.
 */
export class DatabaseProductCatalogLinks implements ProductCatalogLinks {
  async find(productIds: readonly string[]): Promise<Map<string, ProductFacts>> {
    if (productIds.length === 0) return new Map();
    const rows = await db
      .select({
        id: schema.product.id,
        name: schema.product.name,
        brandId: schema.product.brand_id,
      })
      .from(schema.product)
      .where(
        sql`${inArray(schema.product.id, [...productIds])} and ${schema.product.deleted_at} is null`,
      );
    return new Map(rows.map((row) => [row.id, row]));
  }

  async setBrand(
    productIds: readonly string[],
    brandId: string | null,
    context: OperationContext,
  ): Promise<string[]> {
    if (productIds.length === 0) return [];
    const service = productService(resolveProductDependencies());
    const rows = await db
      .select()
      .from(schema.product)
      .where(
        sql`${inArray(schema.product.id, [...productIds])} and ${schema.product.deleted_at} is null`,
      )
      .orderBy(schema.product.id)
      .for('update');
    const changed: string[] = [];
    for (const product of rows) {
      if (product.brand_id === brandId) continue;
      await service.patchProduct(
        context,
        product,
        { brand_id: brandId },
        { audit: 'product.update' },
      );
      changed.push(product.id);
    }
    return changed;
  }

  async repointBrand(
    from: readonly string[],
    to: string | null,
    context: OperationContext,
  ): Promise<string[]> {
    if (from.length === 0) return [];
    const service = productService(resolveProductDependencies());
    const done: string[] = [];
    for (;;) {
      const batch = await db
        .select()
        .from(schema.product)
        .where(
          sql`${inArray(schema.product.brand_id, [...from])} and ${schema.product.deleted_at} is null`,
        )
        .orderBy(schema.product.id)
        .limit(500)
        .for('update');
      if (batch.length === 0) break;
      for (const product of batch) {
        await service.patchProduct(context, product, { brand_id: to }, { audit: 'product.update' });
        done.push(product.id);
      }
    }
    // Soft-deleted products keep the reference otherwise; the foreign key would refuse the delete.
    await db
      .update(schema.product)
      .set({ brand_id: to })
      .where(inArray(schema.product.brand_id, [...from]));
    return done;
  }

  private async report(
    productId: string,
    key: string,
    prefix: string,
    change: { from: readonly string[]; to: readonly string[] },
    context: OperationContext,
  ): Promise<void> {
    const service = productService(resolveProductDependencies());
    const [product] = await db
      .select()
      .from(schema.product)
      .where(sql`${schema.product.id} = ${productId} and ${schema.product.deleted_at} is null`)
      .for('update');
    if (!product) return;
    const ids = (values: readonly string[]) => values.map((id) => encodePublicId(prefix, id));
    await emit(context, 'product.updated', product.id, await service.snapshot(product), {
      [key]: [ids(change.from), ids(change.to)],
    });
  }

  reportTags(
    productId: string,
    change: { from: readonly string[]; to: readonly string[] },
    context: OperationContext,
  ): Promise<void> {
    return this.report(productId, 'tag_ids', 'tag', change, context);
  }

  reportCollections(
    productId: string,
    change: { from: readonly string[]; to: readonly string[] },
    context: OperationContext,
  ): Promise<void> {
    return this.report(productId, 'manual_collection_ids', 'col', change, context);
  }
}
