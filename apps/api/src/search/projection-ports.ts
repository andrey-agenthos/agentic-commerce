import type { StorefrontStock } from '@commerce/contracts';

// F22 §8.1 document projection (slice F22.3): what the index documents are made of, read through
// ports whose adapters live in the owners' folders (products, categories, brands, collections,
// attributes, inventory). Ids are raw UUIDs; the projection encodes them.

export type CatalogVariant = {
  id: string;
  sku: string | null;
  gtin: string | null;
  mpn: string | null;
  name: string;
  is_default: boolean;
  /** Channel price, decimal string; never null (variants without a price are left out). */
  price: string;
  discounted_price: string | null;
  compare_at: string | null;
};

export type CatalogProduct = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  seo_keywords: string | null;
  search_keywords: string | null;
  product_type_id: string;
  product_kind: string;
  brand_id: string | null;
  primary_category_id: string | null;
  created_at: Date;
  published_at: Date | null;
  available_for_purchase_at: Date | null;
  currency: string;
  /** Decimals of the channel currency (minor units). */
  decimals: number;
  price_min: string | null;
  price_max: string | null;
  discounted_price_min: string | null;
  discounted_price_max: string | null;
  rating_avg: string | null;
  rating_count: number;
  search_boost: number;
  variants: CatalogVariant[];
};

/** F07: the products a channel lists and their channel data. */
export interface SearchCatalog {
  /** Ids of the eligible products (§5.1.1) after `after`, in id order. */
  eligible(channelId: string, after: string | null, limit: number, now: Date): Promise<string[]>;
  countEligible(channelId: string, now: Date): Promise<number>;
  /** The eligible ones of `ids`, localized (published translations only, BR-F22-002). */
  load(
    channelId: string,
    locale: string,
    ids: readonly string[],
    now: Date,
  ): Promise<CatalogProduct[]>;
  /** F22.4: the products of variants (deleted ones too). */
  productsOf(variantIds: readonly string[]): Promise<Map<string, string>>;
  /** F22.4, AC-F22-01: the next publication or end of listing ahead, per product. */
  transitions(channelId: string, ids: readonly string[], now: Date): Promise<Map<string, Date>>;
  /** F22.4 drift check: a random sample (`ratio`) of the eligible products. */
  sample(channelId: string, ratio: number, now: Date): Promise<string[]>;
}

/** F22.4 fan-out: the products that carry a category (or a descendant), collection, brand, tag or attribute. */
export type MembershipEntity = 'category' | 'collection' | 'brand' | 'tag' | 'attribute';
export interface SearchMembership {
  members(
    entity: MembershipEntity,
    id: string,
    after: string | null,
    limit: number,
  ): Promise<string[]>;
}

export type TaxonomyCategory = {
  id: string;
  name: string;
  slug: string;
  path_ids: string[];
  depth: number;
};
export type TaxonomyEntry = { id: string; name: string; slug: string };
export type TaxonomyCollection = TaxonomyEntry & { position: number | null };

/** F08: categories (primary first), brands, storefront tags and the collections of products. */
export interface SearchTaxonomy {
  categories(
    products: readonly { id: string; primary_category_id: string | null }[],
    locale: string,
  ): Promise<Map<string, TaxonomyCategory[]>>;
  brands(ids: readonly string[], locale: string): Promise<Map<string, TaxonomyEntry>>;
  tags(productIds: readonly string[]): Promise<Map<string, { id: string; name: string }[]>>;
  collections(
    productIds: readonly string[],
    channelId: string,
    locale: string,
    now: Date,
  ): Promise<Map<string, TaxonomyCollection[]>>;
}

export type IndexedAttribute = {
  ids: string[];
  values: string[];
  numeric?: number[];
  bool?: boolean;
};

/** F06: storefront-visible attribute values of products and variants, by attribute slug. */
export interface SearchAttributeValues {
  values(
    productIds: readonly string[],
    variantIds: readonly string[],
    locale: string,
  ): Promise<{
    products: Map<string, Record<string, IndexedAttribute>>;
    variants: Map<string, Record<string, IndexedAttribute>>;
  }>;
}

/** F10: shopper-facing availability of variants in a channel (§8.1 `variant_availability`). */
export interface SearchAvailability {
  describe(variantIds: readonly string[], channelId: string): Promise<Map<string, StorefrontStock>>;
}
