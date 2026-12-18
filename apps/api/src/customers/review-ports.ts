// Ports of F14 reviews (slice F14.12). F18 owns orders and F07 owns products: reviews read them
// through these, never from their tables. Adapters: apps/api/src/orders/review-purchases.ts,
// apps/api/src/products/review-links.ts.

/** The order line that makes a review a verified purchase (§8.12). */
export type VerifiedLine = { orderLineId: string; variantId: string | null };

export type PurchaseRules = {
  /** Only lines with a fulfilled quantity count (`verified_requires_fulfillment`). */
  requiresFulfillment: boolean;
  /** Fully refunded or returned lines do not count (`verified_excludes_refunded`). */
  excludesRefunded: boolean;
};

export interface ReviewPurchases {
  /**
   * §8.12: the most recent qualifying line of `productId` in an order of the author (by customer
   * or by order email), placed and not cancelled or expired. With `orderLineId`, only that line;
   * `'invalid_order_line'` when it is not one of the author's lines of the product.
   */
  verify(
    environmentId: string,
    author: { customerId: string | null; email: string | null },
    productId: string,
    rules: PurchaseRules,
    orderLineId?: string,
  ): Promise<VerifiedLine | null | 'invalid_order_line'>;
}

/** Without F18 wired nobody has bought anything. */
export class NoReviewPurchases implements ReviewPurchases {
  verify(
    ...args: Parameters<ReviewPurchases['verify']>
  ): Promise<VerifiedLine | null | 'invalid_order_line'> {
    return Promise.resolve(args[4] === undefined ? null : 'invalid_order_line');
  }
}

export type ReviewedProduct = {
  id: string;
  name: string;
  slug: string;
  /** Active, not deleted and visible in at least one channel (BR-F14-41). */
  published: boolean;
};

export interface ReviewCatalog {
  /** Products of the environment among `ids`, deleted ones left out. */
  products(environmentId: string, ids: readonly string[]): Promise<Map<string, ReviewedProduct>>;
  /** The product of a slug (any locale), or undefined. */
  productBySlug(environmentId: string, slug: string): Promise<ReviewedProduct | undefined>;
  /** variant id → product id, for the non-deleted variants among `ids`. */
  variantOwners(environmentId: string, ids: readonly string[]): Promise<Map<string, string>>;
  /** F07 `product.set_rating_cache` (F07 §9, internal): the product's rating average and count. */
  setRatingCache(
    environmentId: string,
    productId: string,
    average: string | null,
    count: number,
  ): Promise<void>;
}
