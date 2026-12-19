import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { BundleComponents } from '../inventory/ports.js';

/**
 * F10's view of F11 bundles (§8.10.3): the required fixed components of bundle variants and the
 * bundles that use a variant. Choice-group components need the shopper's selection, so a bundle
 * with one is computed from its fixed components only.
 */
export class F11BundleComponents implements BundleComponents {
  async components(variantIds: readonly string[]) {
    const found = new Map<string, { variantId: string; quantity: number }[]>();
    if (variantIds.length === 0) return found;
    const rows = await db
      .select({
        bundle: schema.bundleComponent.bundle_variant_id,
        component: schema.bundleComponent.component_variant_id,
        quantity: schema.bundleComponent.quantity,
      })
      .from(schema.bundleComponent)
      .where(
        and(
          inArray(schema.bundleComponent.bundle_variant_id, [...variantIds]),
          sql`${schema.bundleComponent.component_variant_id} is not null`,
          eq(schema.bundleComponent.is_optional, false),
        ),
      );
    for (const row of rows) {
      if (row.component === null) continue;
      const list = found.get(row.bundle) ?? [];
      list.push({ variantId: row.component, quantity: row.quantity });
      found.set(row.bundle, list);
    }
    return found;
  }

  async containing(variantIds: readonly string[]) {
    if (variantIds.length === 0) return [];
    const rows = await db
      .selectDistinct({ bundle: schema.bundleComponent.bundle_variant_id })
      .from(schema.bundleComponent)
      .where(inArray(schema.bundleComponent.component_variant_id, [...variantIds]));
    return rows.map((row) => row.bundle);
  }
}
