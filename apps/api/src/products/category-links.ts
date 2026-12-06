import { db, inArray, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type { ProductCategoryLinks } from '../categories/ports.js';
import { resolveProductDependencies } from './products.module.js';
import { productService } from './service.js';

/**
 * What F08 asks of products (F08 §8.5): the count of products whose primary category is deleted,
 * and their reassignment through the product service so `product.updated` and the audit entry
 * come from F07, not from the category module. F08 never writes the product table itself.
 */
export class DatabaseProductCategoryLinks implements ProductCategoryLinks {
  async countPrimary(categoryIds: readonly string[]): Promise<number> {
    if (categoryIds.length === 0) return 0;
    const [row] = await db
      .select({ n: sql<string>`count(*)::text` })
      .from(schema.product)
      .where(
        sql`${inArray(schema.product.primary_category_id, [...categoryIds])} and ${schema.product.deleted_at} is null`,
      );
    return Number(row?.n ?? 0);
  }

  async reassignPrimary(
    categoryIds: readonly string[],
    targetId: string | null,
    context: OperationContext,
  ): Promise<string[]> {
    if (categoryIds.length === 0) return [];
    const service = productService(resolveProductDependencies());
    const done: string[] = [];
    for (;;) {
      const batch = await db
        .select()
        .from(schema.product)
        .where(
          sql`${inArray(schema.product.primary_category_id, [...categoryIds])} and ${schema.product.deleted_at} is null`,
        )
        .orderBy(schema.product.id)
        .limit(500)
        .for('update');
      if (batch.length === 0) break;
      for (const product of batch) {
        await service.patchProduct(
          context,
          product,
          { primary_category_id: targetId },
          { audit: 'product.update' },
        );
        done.push(product.id);
      }
    }
    // Soft-deleted products keep a dangling reference otherwise; the foreign key would null it.
    await db
      .update(schema.product)
      .set({ primary_category_id: targetId })
      .where(inArray(schema.product.primary_category_id, [...categoryIds]));
    return done;
  }
}
