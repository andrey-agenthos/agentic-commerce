import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DbCheckoutCatalog } from '../products/checkout-catalog.js';
import { defaultPricingSteps, type PricingSteps } from './pricing/steps.js';

// Ports of the checkout module (F15). F15 reads other modules only through these: F07 variants and
// listings (`CheckoutCatalog`, implemented by F07 in `products/checkout-catalog.ts`); the pricing
// steps of F12/F13/F17 (`pricing/steps.ts`) and F14 customers (`customers.ts`) are added by their
// slices.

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

export type CheckoutDependencies = {
  audit: AuditWriter;
  catalog: CheckoutCatalog;
  /** The pricing pipeline steps (§8.1); identity adapters until F12/F13/F17 bind theirs. */
  steps: PricingSteps;
  now: () => Date;
};

export type CheckoutModuleOptions = Partial<Omit<CheckoutDependencies, 'steps'>> & {
  steps?: Partial<PricingSteps>;
};

export function resolveCheckoutDependencies(
  options: CheckoutModuleOptions = {},
): CheckoutDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    catalog: options.catalog ?? new DbCheckoutCatalog(),
    steps: defaultPricingSteps(options.steps),
    now: options.now ?? (() => new Date()),
  };
}
