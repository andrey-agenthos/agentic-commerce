import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { CustomerGroupDirectoryOfF14, CustomerGroupPricingContext } from '../customers/groups.js';
import { AllowAllEntitlements, type Entitlements } from '../entitlements/ports.js';
import { KeyChannelAccess, type ChannelAccess } from '../products/ports.js';
import { DbPriceListCatalog } from '../products/price-list-catalog.js';
import { NoTaxClassResolver, type TaxClassResolver } from '../taxes/ports.js';

// Ports of the price list module (F12.7). What F12 needs of F07 (variants, listings, scope facts),
// F14 (pricing context, customer groups) and F18 (usage in orders); modules that are not built yet
// plug in through stubs (91 rule 3).

/** One variant as price lists see it (F07). All ids are raw uuids. */
export type CatalogVariant = {
  variant_id: string;
  product_id: string;
  sku: string | null;
  name: string | null;
  product_name: string;
  product_type_id: string;
  brand_id: string | null;
  /** F06 `product_type.kind = gift_card` (BR-F12-55). */
  is_gift_card: boolean;
};

export type CatalogProduct = {
  product_id: string;
  name: string;
  is_gift_card: boolean;
  external_reference: string | null;
};

/** The F07 `variant_channel_listing` amounts of a variant in one channel. */
export type CatalogListing = {
  price: string | null;
  compare_at: string | null;
  cost: string | null;
  currency: string;
};

/** What `adjust_scope` membership is evaluated against (F12 §5.7.1, F08). */
export type ScopeFacts = {
  /** Categories the product is in (primary or secondary). */
  category_ids: string[];
  /** Those categories and all their ancestors (`include_subcategories`). */
  category_paths: string[];
  collection_ids: string[];
};

/**
 * F07 (and F08 membership) reads of the price list module: the internal read model F07 offers
 * other modules (F12 §2). The default implementation lives with F07 (`products/price-list-catalog.ts`).
 */
export interface PriceListCatalog {
  variants(ids: readonly string[]): Promise<Map<string, CatalogVariant>>;
  /** By SKU (case-insensitive, live variants); the map key is the SKU as given. */
  variantsBySku(skus: readonly string[]): Promise<Map<string, CatalogVariant>>;
  products(ids: readonly string[]): Promise<Map<string, CatalogProduct>>;
  productsByExternalReference(refs: readonly string[]): Promise<Map<string, CatalogProduct>>;
  /** The variants of products, by product. */
  variantsOfProducts(productIds: readonly string[]): Promise<Map<string, string[]>>;
  listings(channelId: string, variantIds: readonly string[]): Promise<Map<string, CatalogListing>>;
  /** The variants among `variantIds` that are listed with a price in a channel of `currency`. */
  listedInCurrency(currency: string, variantIds: readonly string[]): Promise<Set<string>>;
  scopeFacts(variantIds: readonly string[]): Promise<Map<string, ScopeFacts>>;
  /** Variants whose SKU, or whose product's name, contains `text` (at most `limit`). */
  search(text: string, limit: number): Promise<{ variant_ids: string[]; product_ids: string[] }>;
}

/** F14 `customer.resolve_pricing_context` (F14 §9, BR-F14-39): the customer's active groups. */
export interface CustomerPricingContext {
  groupsOf(customerId: string): Promise<string[]>;
}

/** Nobody belongs to a group (tests); F14.7 `CustomerGroupPricingContext` is the default. */
export class NoCustomerGroups implements CustomerPricingContext {
  groupsOf(): Promise<string[]> {
    return Promise.resolve([]);
  }
}

/** F14 customer groups as assignees: which of `ids` do not exist. */
export interface CustomerGroupDirectory {
  missing(ids: readonly string[]): Promise<string[]>;
}

/** Accepts every id (tests); F14.7 `CustomerGroupDirectoryOfF14` is the default. */
export class UncheckedCustomerGroups implements CustomerGroupDirectory {
  missing(): Promise<string[]> {
    return Promise.resolve([]);
  }
}

/** F18 `is_price_list_used` (BR-F12-56); no orders exist until F18. */
export interface PriceListUsage {
  isUsed(priceListId: string): Promise<boolean>;
}
export class NoPriceListUsage implements PriceListUsage {
  isUsed(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export type PriceListDependencies = {
  audit: AuditWriter;
  catalog: PriceListCatalog;
  customers: CustomerPricingContext;
  groups: CustomerGroupDirectory;
  usage: PriceListUsage;
  entitlements: Entitlements;
  channels: ChannelAccess;
  /** The tax class of variants, for converting cost into a gross channel's entered basis. */
  taxClasses: TaxClassResolver;
  now: () => Date;
};

export type PriceListsModuleOptions = Partial<PriceListDependencies>;

export function resolvePriceListDependencies(
  options: PriceListsModuleOptions = {},
): PriceListDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    catalog: options.catalog ?? new DbPriceListCatalog(),
    customers: options.customers ?? new CustomerGroupPricingContext(),
    groups: options.groups ?? new CustomerGroupDirectoryOfF14(),
    usage: options.usage ?? new NoPriceListUsage(),
    entitlements: options.entitlements ?? new AllowAllEntitlements(),
    channels: options.channels ?? new KeyChannelAccess(),
    taxClasses: options.taxClasses ?? new NoTaxClassResolver(),
    now: options.now ?? (() => new Date()),
  };
}
