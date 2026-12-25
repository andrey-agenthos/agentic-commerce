import type { Redis } from 'ioredis';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { F22MerchandisingSales } from '../analytics/merchandising-links.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DatabaseMerchandisingCategories } from '../categories/merchandising-links.js';
import { DatabaseMerchandisingChannels } from '../channels/merchandising-links.js';
import { F13MerchandisingCatalogue } from '../discounts/merchandising-links.js';
import { DatabaseMerchandisingProducts } from '../products/merchandising-links.js';
import type { BrowsingSession } from './copurchase.js';

// Ports of the merchandising module (F11). F07 owns products and variants and F05 channels: F11
// reads them through these, never from their tables.

export type RelationProduct = {
  id: string;
  name: string;
  slug: string;
  status: string;
};

export interface MerchandisingProducts {
  /** The products among `ids` (raw uuids) of the environment; deleted ones only when asked. */
  find(
    environmentId: string,
    ids: readonly string[],
    options?: { includeDeleted?: boolean },
  ): Promise<Map<string, RelationProduct>>;
  /** variant id → product id, for the non-deleted variants among `ids`. */
  variantOwners(environmentId: string, ids: readonly string[]): Promise<Map<string, string>>;
  /** product id → its non-deleted variants, the default first, then by sort order (§8.8.5). */
  variantsOf(environmentId: string, productIds: readonly string[]): Promise<Map<string, string[]>>;
  /** product id → when it was first published (its creation when never), for rule ranking `newest`. */
  publishedAt(environmentId: string, productIds: readonly string[]): Promise<Map<string, Date>>;
  /** The average rating of the products that have one, for rule ranking `rating`. */
  ratings(environmentId: string, productIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * product id → its lowest margin in percent, `(price − cost) / price`, over its variants with a
   * price and a cost, in the channel or in any when null. A product without a cost is missing.
   */
  margins(
    environmentId: string,
    productIds: readonly string[],
    channelId: string | null,
  ): Promise<Map<string, number>>;
  /** Published products with one of these primary categories, at most `limit`, by id. */
  inCategories(
    environmentId: string,
    categoryIds: readonly string[],
    limit: number,
  ): Promise<string[]>;
  /** Every active product (raw id) with its primary category. */
  active(environmentId: string): Promise<{ id: string; category_id: string | null }[]>;
  /** Products whose primary category is `categoryId` or one below it, deleted ones left out. */
  inCategoryTree(environmentId: string, categoryId: string): Promise<string[]>;
  /**
   * F11.16 §8.9.2: the attributes these product types show on the storefront, by raw id; true for
   * a key specification of a type (F06 §5.8).
   */
  storefrontAttributes(productTypeIds: readonly string[]): Promise<Map<string, boolean>>;
  /**
   * F11.6 §8.5.2 `same_kind`: the leaf (primary) category and product type of the non-deleted
   * products among `ids`; a product that is missing is deleted.
   */
  kinds(
    environmentId: string,
    ids: readonly string[],
  ): Promise<Map<string, { category_id: string | null; product_type_id: string | null }>>;
}

/** F13 §8.1.1 catalogue facts of one variant, as relation rules read them (raw ids). */
export type CatalogueVariant = {
  variant_id: string;
  product_id: string;
  sku: string | null;
  product_type_id: string;
  product_kind: string;
  brand_id: string | null;
  tag_ids: string[];
  category_ids: string[];
  category_tree_ids: string[];
  primary_category_id: string | null;
  primary_tree_ids: string[];
  collection_ids: string[];
  attributes: {
    attribute_id: string;
    attribute_slug: string;
    level: 'product' | 'variant';
    value_ids: string[];
    value_slugs: string[];
    numbers: number[];
    booleans: boolean[];
  }[];
  channels: Record<
    string,
    { currency: string; price: string | null; compare_at: string | null; is_published: boolean }
  >;
};

export type SelectorCheck = {
  /** The selector with public ids replaced by raw uuids; null when invalid. */
  normalized: Record<string, unknown> | null;
  errors: { path: string; reason: string }[];
};

/**
 * F13's catalogue predicates (F13 §8.2.2) and catalogue facts, which relation rule selectors use
 * (F11 §5.2). F13 owns the grammar, the evaluator and the facts loader; F11 reads them here.
 */
export interface MerchandisingCatalogue {
  /** Validates a selector (`kind: catalogue`) and checks that the ids it names exist. */
  validateSelector(value: unknown, field: string): Promise<SelectorCheck>;
  /** A stored selector with its raw ids shown as public ids again. */
  publicSelector(selector: Record<string, unknown>): Record<string, unknown>;
  /** Three-valued evaluation of a stored selector for one variant, in a channel when given. */
  evaluate(
    selector: Record<string, unknown>,
    variant: CatalogueVariant,
    channel?: { id: string; currency: string },
  ): 'true' | 'false' | 'unknown';
  /** Facts of every live variant of the given products. */
  forProducts(productIds: readonly string[]): Promise<CatalogueVariant[]>;
  /** Live products of the environment in scope after `after` (keyset paging by id). */
  productIds(after: string | null, limit: number): Promise<string[]>;
}

/** F22 sales of the last 30 store-local days: units and net sales per product that sold. */
export interface MerchandisingSales {
  recent(
    productIds: readonly string[],
    channelId: string | null,
  ): Promise<Map<string, { units: number; revenue: number }>>;
}

/** F08 owns categories. */
export interface MerchandisingCategories {
  /** category id → its name, for the categories among `ids` that exist. */
  names(environmentId: string, ids: readonly string[]): Promise<Map<string, string>>;
}

export interface MerchandisingChannels {
  /** The channel ids among `ids` that exist in the environment. */
  existing(environmentId: string, ids: readonly string[]): Promise<Set<string>>;
}

/** F10 §9.10 availability as the shopper sees it, per variant (raw ids). */
export interface MerchandisingStock {
  describe(
    variantIds: readonly string[],
    channelId: string,
    country: string | undefined,
  ): Promise<Map<string, { is_available: boolean }>>;
}

/** Without F10 wired every variant counts as available. */
export class NoMerchandisingStock implements MerchandisingStock {
  describe(variantIds: readonly string[]): Promise<Map<string, { is_available: boolean }>> {
    return Promise.resolve(new Map(variantIds.map((id) => [id, { is_available: true }])));
  }
}

/**
 * F11.6 §8.5.1 co-view source: the browsing sessions F19 tracked since `since` (F19 sessions,
 * R-25), each with the products viewed and added to cart and those bought within 24 h after.
 */
export interface MerchandisingSessions {
  since(environmentId: string, since: Date): Promise<BrowsingSession[]>;
}

/**
 * F19 tracked event ingestion (`product_viewed`, `added_to_cart`) is not built yet (91 rule 3):
 * no sessions, so co-view, co-cart and view-then-buy statistics stay empty until F19 adds its
 * adapter.
 */
export class NoMerchandisingSessions implements MerchandisingSessions {
  since(): Promise<BrowsingSession[]> {
    return Promise.resolve([]);
  }
}

/** F11.16 `buy_again`: a product the signed-in customer bought, with the latest purchase. */
export type Purchase = { productId: string; purchasedAt: Date };

/**
 * F11.16 §8.8.2 `buy_again` and the customer context (§8.8.1): the customer's past purchases,
 * newest first (raw ids). F18 owns orders; the default adapter (`F18MerchandisingPurchases` in
 * commerce-links.ts) reads them through `order.list` and `order.get`.
 */
export interface MerchandisingPurchases {
  recent(customerId: string, context: OperationContext): Promise<Purchase[]>;
}

export type MerchandisingDependencies = {
  audit: AuditWriter;
  products: MerchandisingProducts;
  categories: MerchandisingCategories;
  channels: MerchandisingChannels;
  stock: MerchandisingStock;
  catalogue: MerchandisingCatalogue;
  sessions: MerchandisingSessions;
  sales: MerchandisingSales;
  /** F11.16; by default F18 operations through the gateway handlers (bound in recommend.ts). */
  purchases?: MerchandisingPurchases;
  /**
   * Redis of the scheduled jobs (§8.13: rules F11.4, co-purchase mining F11.6); without it runs
   * stay queued until drained.
   */
  jobsConnection?: Redis;
};

export type MerchandisingModuleOptions = Partial<MerchandisingDependencies>;

export function resolveMerchandisingDependencies(
  options: MerchandisingModuleOptions = {},
): MerchandisingDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    products: options.products ?? new DatabaseMerchandisingProducts(),
    categories: options.categories ?? new DatabaseMerchandisingCategories(),
    channels: options.channels ?? new DatabaseMerchandisingChannels(),
    stock: options.stock ?? new NoMerchandisingStock(),
    catalogue: options.catalogue ?? new F13MerchandisingCatalogue(),
    sessions: options.sessions ?? new NoMerchandisingSessions(),
    sales: options.sales ?? new F22MerchandisingSales(),
    ...(options.purchases && { purchases: options.purchases }),
    ...(options.jobsConnection && { jobsConnection: options.jobsConnection }),
  };
}
