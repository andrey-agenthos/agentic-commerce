import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DbCheckoutCustomers } from '../customers/checkout-customers.js';
import {
  EngineCheckoutDiscounts,
  F13CheckoutDiscountServices,
  StoreCreditTenders,
  type CheckoutDiscountServices,
} from '../discounts/checkout-discounts.js';
import { PriceListCheckoutPrices } from '../price-lists/checkout-prices.js';
import { DbCheckoutCatalog } from '../products/checkout-catalog.js';
import {
  F17CheckoutDelivery,
  type CheckoutDeliveryOptions,
} from '../shipping/checkout-delivery.js';
import { CheckoutTaxes } from '../taxes/checkout-taxes.js';
import { defaultPricingSteps, type PricingSteps } from './pricing/steps.js';

// Ports of the checkout module (F15). F15 reads other modules only through these: F07 variants and
// listings (`CheckoutCatalog`, implemented by F07 in `products/checkout-catalog.ts`); F14
// customers and their address book (`CheckoutCustomers`, implemented by F14 in
// `customers/checkout-customers.ts`); the pricing steps of F12/F13/F17 (`pricing/steps.ts`): F12
// binds step 1 (`price-lists/checkout-prices.ts`) and step 6 (`taxes/checkout-taxes.ts`), F13
// steps 2–4 and 8 plus code entry and redemptions (`discounts/checkout-discounts.ts`), F17 step 5
// and delivery selection (`shipping/checkout-delivery.ts`).

/** Why a variant cannot be bought in a channel (BR-F15-04). */
export type UnpurchasableReason =
  | 'deleted'
  | 'product_inactive'
  | 'not_listed'
  | 'not_published'
  | 'not_yet_available'
  | 'no_price'
  | 'not_available_for_purchase'
  | 'kind_not_supported';

/** One variant as checkout needs it (F07 §5.1–5.6). Ids are raw uuids; amounts numeric(19,4) text. */
export type CheckoutVariant = {
  variantId: string;
  productId: string;
  sku: string | null;
  variantName: string | null;
  productName: string;
  /** F06 `product_type.kind`. */
  productKind: 'standard' | 'gift_card' | 'bundle' | 'digital' | 'service';
  isShippingRequired: boolean;
  /** Variant, else product, else product type default; null when none is set. */
  weightGrams: string | null;
  /** Product, else product type; null = the environment default (F12). */
  taxClassId: string | null;
  minQuantity: number;
  maxQuantity: number | null;
  quantityIncrement: number;
  thumbnailAssetId: string | null;
  /** The channel listing price (entered basis) and compare-at; null when not listed. */
  price: string | null;
  compareAt: string | null;
  /** `variant_channel_listing.updated_at` (ISO), a price hash input (§8.2). */
  listingUpdatedAt: string | null;
  purchasable: boolean;
  reason: UnpurchasableReason | null;
};

/** F07's internal read model for F15 (F15 §2.1): variants with their listing in one channel. */
export interface CheckoutCatalog {
  variants(
    channelId: string,
    variantIds: readonly string[],
    now: Date,
  ): Promise<Map<string, CheckoutVariant>>;
}

/** An address of a customer's address book (F14 §5.2) as checkout copies it. Ids are raw uuids. */
export type CheckoutAccountAddress = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  street_address_1: string;
  street_address_2: string | null;
  city: string;
  city_area: string | null;
  postal_code: string | null;
  country: string;
  country_area: string | null;
  phone: string | null;
  vat_id: string | null;
};

/** A customer as checkout needs it (F14 §5.1, BR-F15-11). */
export type CheckoutCustomer = {
  id: string;
  status: 'active' | 'disabled' | 'deleted' | 'merged' | 'erased';
  email: string | null;
  defaultShippingAddressId: string | null;
  defaultBillingAddressId: string | null;
};

/** F14's read model for F15 (F15 §2.1 "F14 address book, customer_account_settings"). */
export interface CheckoutCustomers {
  customer(customerId: string): Promise<CheckoutCustomer | null>;
  /** One address of the customer's book; null when it is not theirs. */
  address(customerId: string, addressId: string): Promise<CheckoutAccountAddress | null>;
}

export type CheckoutDependencies = {
  audit: AuditWriter;
  catalog: CheckoutCatalog;
  customers: CheckoutCustomers;
  /** The pricing pipeline steps (§8.1); identity adapters until F12/F13/F17 bind theirs. */
  steps: PricingSteps;
  /** F13 code entry and redemptions (§8.7, §8.8). */
  discounts: CheckoutDiscountServices;
  /** F17 delivery options, quotes and selection (§8.4); also the pipeline's step 5. */
  delivery: CheckoutDeliveryOptions;
  now: () => Date;
};

export type CheckoutModuleOptions = Partial<Omit<CheckoutDependencies, 'steps'>> & {
  steps?: Partial<PricingSteps>;
};

export function resolveCheckoutDependencies(
  options: CheckoutModuleOptions = {},
): CheckoutDependencies {
  const delivery = options.delivery ?? new F17CheckoutDelivery();
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    catalog: options.catalog ?? new DbCheckoutCatalog(),
    customers: options.customers ?? new DbCheckoutCustomers(),
    steps: defaultPricingSteps({
      basePrices: new PriceListCheckoutPrices(),
      discounts: new EngineCheckoutDiscounts(),
      taxes: new CheckoutTaxes(),
      tenders: new StoreCreditTenders(),
      delivery,
      ...options.steps,
    }),
    discounts: options.discounts ?? new F13CheckoutDiscountServices(),
    delivery,
    now: options.now ?? (() => new Date()),
  };
}
