import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { CustomerGroupDirectoryOfF14, CustomerGroupPricingContext } from '../customers/groups.js';
import { EngineCataloguePrices } from '../discounts/catalogue-prices.js';
import { AllowAllEntitlements, type Entitlements } from '../entitlements/ports.js';
import { KeyChannelAccess, type ChannelAccess } from '../products/ports.js';
import { StoreExchangeRates } from '../exchange-rates/rule-rates.js';
import type { OperationContext } from '../gateway/handlers.js';
import { DbPriceListCatalog } from '../products/price-list-catalog.js';
import { productListingWriter } from '../products/pricing.js';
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
  /**
   * The variants shown in a channel's storefront at `now` (F07 §8.8: product active, listing
   * published, priced), with their EU Omnibus prior price; hidden variants are absent (F12.9).
   */
  storefrontFacts(
    channelId: string,
    variantIds: readonly string[],
    now: Date,
  ): Promise<Map<string, StorefrontFacts>>;
  /** Variants whose SKU, or whose product's name, contains `text` (at most `limit`). */
  search(text: string, limit: number): Promise<{ variant_ids: string[]; product_ids: string[] }>;
  /** Live variants with a price in a channel (the candidates of a channel price rule, F12.10). */
  pricedVariants(channelId: string): Promise<string[]>;
}

/** One target listing a channel price rule writes (F12 §8.7.1, BR-F12-66, BR-F12-67). */
export type ChannelPriceChange = {
  variant_id: string;
  price: string;
  compare_at: string | null;
  cost: string | null;
  /** The target listing does not exist yet (`create_missing_listings`). */
  create: boolean;
};

/**
 * F07 `variant_channel_listing.bulk_update` with `source = price_rule` (BR-F12-66): history rows,
 * `variant.price_changed` (cause `price_rule`) and the caches, in the caller's transaction. Created
 * product listings stay unpublished unless `publish`. The implementation belongs to F07
 * (`products/pricing.ts`); per-variant failures are returned, not thrown.
 */
export interface ChannelListingWriter {
  write(
    context: OperationContext,
    channelId: string,
    changes: readonly ChannelPriceChange[],
    options: { publish: boolean },
  ): Promise<Map<string, { code: string; message: string }>>;
}

/** F05 `rate(base, quote, at)` (§8.7.1); null when no rate is available. */
export interface ExchangeRateLookup {
  rate(
    base: string,
    quote: string,
    at: Date,
  ): Promise<{ rate: string; effective_from: Date | null } | null>;
}

/** What the storefront shows next to a channel price (F07 §8.6, §8.8). */
export type StorefrontFacts = {
  /** The Omnibus prior price while the listing is in a price reduction (`omnibus_mode = eu`). */
  prior_price: string | null;
};

/** F12 §8.6.3: the price list behind a list-priced line, as the F13 engine takes it. */
export type PriceListProvenance = {
  price_list_id: string;
  name: string;
  promotion_policy: 'exclusive' | 'stack' | 'best_of';
  allow_order_discounts: boolean;
  report_as_discount: boolean;
  list_unit_price: string;
  listing_unit_price: string;
};

export type PromotionInputLine = {
  variant_id: string;
  quantity: number;
  /** Step 1 (`price.resolve`): the base unit price and where it came from. */
  base_unit_price: string;
  price_source: 'listing' | 'price_list';
  price_list: PriceListProvenance | null;
};

export type PromotedPrice = {
  /** The unit price after step 2. */
  unit_price: string;
  /** The base after step 2: the listing price when `best_of` let a promotion win. */
  base_unit_price: string;
  price_source: 'listing' | 'price_list';
  /** The catalogue promotion that set `unit_price`, if any. */
  promotion_name: string | null;
};

/**
 * Pipeline step 2 for the storefront price of single units (F12 §8.6.3, §9.7): the F13 catalogue
 * promotions with the price list's `promotion_policy`. The implementation belongs to F13
 * (`discounts/catalogue-prices.ts`, the engine F15 runs at checkout).
 */
export interface CataloguePromotionPrices {
  apply(input: {
    environmentId: string;
    channel: { id: string; currency: string; decimals: number };
    shopper: { customer_id: string | null; group_ids: readonly string[] };
    lines: readonly PromotionInputLine[];
    locale: string | null;
    now: Date;
  }): Promise<Map<string, PromotedPrice>>;
}

/** No catalogue promotions (tests of step 1 alone). */
export class NoCataloguePromotions implements CataloguePromotionPrices {
  apply(input: { lines: readonly PromotionInputLine[] }): Promise<Map<string, PromotedPrice>> {
    return Promise.resolve(
      new Map(
        input.lines.map((line) => [
          line.variant_id,
          {
            unit_price:
              line.price_list?.report_as_discount === true
                ? line.price_list.list_unit_price
                : line.base_unit_price,
            base_unit_price: line.base_unit_price,
            price_source: line.price_source,
            promotion_name: null,
          },
        ]),
      ),
    );
  }
}

/** One effective list price of an audience (a consumer-facing list) in a channel (F12 §8.11). */
export type AudiencePrice = {
  variant_id: string;
  channel_id: string;
  currency: string;
  /** Null: the list no longer prices the variant (ended, deactivated, entry removed). */
  amount: string | null;
  source: 'price_list';
  source_ref: string;
  /** The audience is the price list (F12 §8.11, §17 Q3). */
  audience: string;
};

/**
 * F07 `variant_price_history.record_effective` per audience (F12 §8.11): consumer-facing price
 * lists record their effective prices so the storefront can show the lowest price of the previous
 * 30 days per audience. F07's history has no audience dimension yet (F12 §17 Q3), so the default
 * records nothing and knows no prior price (91 rule 3).
 */
export interface AudiencePriceHistory {
  recordEffective(rows: readonly AudiencePrice[]): Promise<void>;
  /** The Omnibus prior price per variant for an audience while a reduction is in force. */
  priorPrices(
    audience: string,
    channelId: string,
    variantIds: readonly string[],
  ): Promise<Map<string, string>>;
}
export class NoAudiencePriceHistory implements AudiencePriceHistory {
  recordEffective(): Promise<void> {
    return Promise.resolve();
  }
  priorPrices(): Promise<Map<string, string>> {
    return Promise.resolve(new Map<string, string>());
  }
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
  /** Step 2 for storefront prices (F12.9). */
  promotions: CataloguePromotionPrices;
  /** Omnibus per audience for consumer-facing lists (F12.9). */
  audienceHistory: AudiencePriceHistory;
  /** F12.10: target listing writes (F07) and exchange rates (F05). */
  listingWriter: ChannelListingWriter;
  rates: ExchangeRateLookup;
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
    promotions: options.promotions ?? new EngineCataloguePrices(),
    audienceHistory: options.audienceHistory ?? new NoAudiencePriceHistory(),
    listingWriter: options.listingWriter ?? productListingWriter(),
    rates: options.rates ?? new StoreExchangeRates(),
    now: options.now ?? (() => new Date()),
  };
}
