import { attributeIntegration } from './attribute-integration.js';
import { listingService } from './listings.js';
import type { DiscountedPriceResult, DiscountedPriceRow } from './price-ledger.js';
import { resolveProductDependencies, type ProductsModuleOptions } from './products.module.js';
import { productService } from './service.js';
import type { EventContext } from '../attributes/support.js';

/**
 * The internal price operations other modules call (F07 §8.7). They run in the caller's
 * transaction and scope: F13 calls `setDiscountedPrices` from its recompute job, inside
 * `runInScope`, with a system context.
 */
export function productPricing(options: ProductsModuleOptions = {}) {
  const deps = resolveProductDependencies(options);
  const listings = () => listingService(deps, productService(deps), attributeIntegration(deps));
  return {
    /** `variant_channel_listing.set_discounted_prices` (≤ 1 000 rows per call). */
    setDiscountedPrices(
      context: EventContext,
      rows: readonly DiscountedPriceRow[],
    ): Promise<DiscountedPriceResult[]> {
      return listings().ledger.setDiscountedPrices(context, rows);
    },
  };
}
export type ProductPricing = ReturnType<typeof productPricing>;
