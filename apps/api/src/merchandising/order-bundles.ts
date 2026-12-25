import { db, inArray, schema } from '@commerce/db';
import type { OrderBundleRules, OrderBundles } from '../orders/ports.js';

// F11's side of BR-F18-41 and BR-F11-24 (F11.14): how orders may split and take back a bundle. A
// bundle product without a saved definition has the §5.6 defaults.

export class F11OrderBundles implements OrderBundles {
  async rules(productIds: readonly string[]): Promise<Map<string, OrderBundleRules>> {
    const rules = new Map<string, OrderBundleRules>(
      productIds.map((id) => [id, { shipTogether: true, wholeReturnsOnly: false }]),
    );
    if (productIds.length === 0) return rules;
    const rows = await db
      .select({
        product_id: schema.bundleDefinition.product_id,
        ship_together: schema.bundleDefinition.ship_together,
        return_policy: schema.bundleDefinition.return_policy,
      })
      .from(schema.bundleDefinition)
      .where(inArray(schema.bundleDefinition.product_id, [...productIds]));
    for (const row of rows) {
      rules.set(row.product_id, {
        shipTogether: row.ship_together,
        wholeReturnsOnly: row.return_policy === 'whole_bundle_only',
      });
    }
    return rules;
  }
}
