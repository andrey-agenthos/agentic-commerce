import { db, inArray, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { encodePublicId } from '@commerce/contracts';
import type { ProductCategoryLinks, ProductMembershipFacts } from '../categories/ports.js';
import { emit } from './support.js';
import { resolveProductDependencies } from './products.module.js';
import { productService } from './service.js';

/**
 * What F08 asks of products (F08 §8.5): the count of products whose primary category is deleted,
 * and their reassignment through the product service so `product.updated` and the audit entry
 * come from F07, not from the category module. F08 never writes the product table itself.
 */
export class DatabaseProductCategoryLinks implements ProductCategoryLinks {
  async find(productIds: readonly string[]): Promise<Map<string, ProductMembershipFacts>> {
    if (productIds.length === 0) return new Map();
    const rows = await db
      .select({
        id: schema.product.id,
        name: schema.product.name,
        primaryCategoryId: schema.product.primary_category_id,
      })
      .from(schema.product)
      .where(
        sql`${inArray(schema.product.id, [...productIds])} and ${schema.product.deleted_at} is null`,
      );
    return new Map(rows.map((row) => [row.id, row]));
  }

  async applyChange(
    productId: string,
    change: {
      primary?: { from: string | null; to: string | null };
      additional?: { from: readonly string[]; to: readonly string[] };
    },
    context: OperationContext,
  ): Promise<void> {
    const service = productService(resolveProductDependencies());
    const [product] = await db
      .select()
      .from(schema.product)
      .where(sql`${schema.product.id} = ${productId} and ${schema.product.deleted_at} is null`)
      .for('update');
    if (!product) return;
    const ids = (values: readonly string[]) => values.map((id) => encodePublicId('cat', id));
    const extra: Record<string, [unknown, unknown]> = {};
    if (change.additional) {
      extra['additional_category_ids'] = [ids(change.additional.from), ids(change.additional.to)];
    }
    if (change.primary) {
      await service.patchProduct(
        context,
        product,
        { primary_category_id: change.primary.to },
        { audit: 'product.update', extraChanges: extra },
      );
      return;
    }
    if (Object.keys(extra).length > 0) {
      await emit(context, 'product.updated', product.id, await service.snapshot(product), extra);
    }
  }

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
