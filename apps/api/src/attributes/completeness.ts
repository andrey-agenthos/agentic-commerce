import { db, schema, sql } from '@commerce/db';
import type { MissingAttribute } from '../products/ports.js';
import { uuidArray, type OwnerKind } from './assignment-store.js';
import { missingRequiredOf } from './assignments.js';

/**
 * F06 §8.5 `CompletenessService`: which effectively required attributes products and variants
 * lack. The publish gate itself is F07's (`publishGate` calls `AttributeAssignments.missingRequired`);
 * this is the set-based read the dashboard and `catalog.completeness` use.
 */
export class CompletenessService {
  /** `missing_required` of each owner, by `kind:id`. */
  async evaluate(
    owners: readonly { kind: OwnerKind; id: string }[],
  ): Promise<Map<string, MissingAttribute[]>> {
    const out = new Map<string, MissingAttribute[]>(owners.map((owner) => [key(owner), []]));
    for (const kind of ['product', 'variant'] as const) {
      const ids = owners.filter((owner) => owner.kind === kind).map((owner) => owner.id);
      if (ids.length === 0) continue;
      for (const item of await missingRequiredOf(kind, ids)) out.get(key(item.owner))?.push(item);
    }
    return out;
  }

  /** `has_missing_required_attributes`: the product or one of its live variants lacks a value. */
  async incompleteProducts(productIds: readonly string[]): Promise<Set<string>> {
    const incomplete = new Set<string>();
    if (productIds.length === 0) return incomplete;
    for (const item of await missingRequiredOf('product', productIds))
      incomplete.add(item.owner.id);
    const variants = await db
      .select({ id: schema.productVariant.id, productId: schema.productVariant.product_id })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.product_id} = any(${uuidArray(productIds)}) and ${schema.productVariant.deleted_at} is null`,
      );
    const productOf = new Map(variants.map((variant) => [variant.id, variant.productId]));
    for (const item of await missingRequiredOf(
      'variant',
      variants.map((variant) => variant.id),
    )) {
      const productId = productOf.get(item.owner.id);
      if (productId) incomplete.add(productId);
    }
    return incomplete;
  }

  /** Recounts `product.missing_required_count` (the cache F07 lists read, OQ-F06-06). */
  async refreshProducts(productIds: readonly string[]): Promise<void> {
    if (productIds.length === 0) return;
    const counts = new Map<string, number>(productIds.map((id) => [id, 0]));
    for (const item of await missingRequiredOf('product', productIds)) {
      counts.set(item.owner.id, (counts.get(item.owner.id) ?? 0) + 1);
    }
    const variants = await db
      .select({ id: schema.productVariant.id, productId: schema.productVariant.product_id })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.product_id} = any(${uuidArray(productIds)}) and ${schema.productVariant.deleted_at} is null`,
      );
    const productOf = new Map(variants.map((variant) => [variant.id, variant.productId]));
    for (const item of await missingRequiredOf(
      'variant',
      variants.map((variant) => variant.id),
    )) {
      const productId = productOf.get(item.owner.id);
      if (productId) counts.set(productId, (counts.get(productId) ?? 0) + 1);
    }
    for (const [id, count] of counts) {
      await db
        .update(schema.product)
        .set({ missing_required_count: count })
        .where(sql`${schema.product.id} = ${id}`);
    }
  }
}

const key = (owner: { kind: OwnerKind; id: string }) => `${owner.kind}:${owner.id}`;
