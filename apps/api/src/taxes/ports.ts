import type { schema } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import type { VatRegistry } from './vat.js';

export type TaxClassReferenceCounts = {
  product_types: number;
  products: number;
  shipping_methods: number;
};

/**
 * What the other modules hold against a tax class (BR-F12-03): product types (F06), products
 * (F07), shipping methods (F17). Until they carry `tax_class_id` nothing refers to a class
 * (91 rule 3); each module's slice swaps in its implementation.
 */
export interface TaxClassReferences {
  counts(classIds: readonly string[]): Promise<Map<string, TaxClassReferenceCounts>>;
  /** Repoints every reference of `from` to `to` (F06/F07/F17 internal ops) and returns how many moved. */
  reassign(from: string, to: string): Promise<TaxClassReferenceCounts>;
}

export const NO_REFERENCES: TaxClassReferenceCounts = {
  product_types: 0,
  products: 0,
  shipping_methods: 0,
};

export class NoTaxClassReferences implements TaxClassReferences {
  counts(classIds: readonly string[]): Promise<Map<string, TaxClassReferenceCounts>> {
    return Promise.resolve(new Map(classIds.map((id) => [id, { ...NO_REFERENCES }])));
  }
  reassign(): Promise<TaxClassReferenceCounts> {
    return Promise.resolve({ ...NO_REFERENCES });
  }
}

export type TaxProviderOption = {
  id: string;
  name: string;
  kind: 'app' | 'connection';
  status: string;
  provider_keys: string[];
};

/** Apps (F04) and integration connections (F24) able to calculate taxes (BR-F12-11). */
export interface TaxProviders {
  list(): Promise<TaxProviderOption[]>;
  /** True when the app has both sync events and is active, or the connection is connected. */
  isUsable(kind: 'app' | 'connection', id: string): Promise<boolean>;
}
export class NoTaxProviders implements TaxProviders {
  list(): Promise<TaxProviderOption[]> {
    return Promise.resolve([]);
  }
  isUsable(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/** F07 listings of a channel (BR-F12-12); none until F07 lands. */
export interface ChannelPriceListings {
  count(channelId: string): Promise<number>;
}
export class NoChannelPriceListings implements ChannelPriceListings {
  count(): Promise<number> {
    return Promise.resolve(0);
  }
}

export type PriceConversionMode = 'keep_amounts' | 'convert_at_default_country_rate';

/** Recomputes the prices of a channel when it switches between gross and net entry (F12.11). */
export interface TaxModeConversion {
  /** Returns the bulk operation id, or null when nothing needed converting. */
  convert(input: {
    channelId: string;
    toGross: boolean;
    mode: PriceConversionMode;
  }): Promise<string | null>;
}
/** One stored price of a channel that carries tax in its entry basis (F07 listing, compare-at, F12 list entry). */
export type ChannelPriceRecord = {
  /** Opaque to F12: the owner's key for the price (variant listing, price list entry…). */
  ref: string;
  /** `price`, `compare_at` or `price_list_entry`; echoed back in the update. */
  field: string;
  /** The class of the variant (F07 resolution); `null` uses the default rows. */
  tax_class_id: string | null;
  amount: string;
};

export type ChannelPriceUpdate = { ref: string; field: string; amount: string };

/**
 * F07 (listings, bulk update) and F23 (bulk operation) as seen by F12.11: every price of a channel
 * that is stored in the channel's entry basis, and the one bulk write that changes them
 * (`source = tax_mode_change`, which F07 keeps out of "reduction announced" detection).
 */
export interface ChannelPriceBulk {
  prices(channelId: string): AsyncIterable<ChannelPriceRecord[]>;
  /** Returns the bulk operation id. */
  apply(
    channelId: string,
    updates: readonly ChannelPriceUpdate[],
    source: 'tax_mode_change',
  ): Promise<string>;
}
export class NoChannelPriceBulk implements ChannelPriceBulk {
  // eslint-disable-next-line require-yield -- an environment without F07 listings has no prices
  async *prices(): AsyncGenerator<ChannelPriceRecord[]> {
    await Promise.resolve();
  }
  apply(): Promise<string> {
    return Promise.reject(new Error('F07 listings are not available.'));
  }
}

/** F15: open checkouts must reprice after a mode change (`prices_expire_at = now()`). */
export interface OpenCheckoutPrices {
  expire(channelId: string): Promise<void>;
}
export class NoOpenCheckoutPrices implements OpenCheckoutPrices {
  expire(): Promise<void> {
    return Promise.resolve();
  }
}

export class NoTaxModeConversion implements TaxModeConversion {
  convert(): Promise<null> {
    return Promise.resolve(null);
  }
}

export type TaxesDependencies = {
  audit: AuditWriter;
  references: TaxClassReferences;
  providers: TaxProviders;
  listings: ChannelPriceListings;
  conversion: TaxModeConversion;
  classes: TaxClassResolver;
  /** F14 group membership for exemptions of customer groups (BR-F12-30). */
  customers?: { groupsOf(customerId: string): Promise<string[]> } | undefined;
  /** F12.4: the VAT registry (VIES); tests inject a fake. */
  vat?: VatRegistry | undefined;
};

export type TaxClassRow = typeof schema.taxClass.$inferSelect;
export type TaxRateRow = typeof schema.taxClassCountryRate.$inferSelect;
export type TaxConfigurationRow = typeof schema.taxConfiguration.$inferSelect;

/**
 * The tax class of variants (F07 §tax class resolution: variant → product → product type →
 * environment default). Variants without an answer fall back to the default class.
 */
export interface TaxClassResolver {
  forVariants(variantIds: readonly string[]): Promise<Map<string, string>>;
}
export class NoTaxClassResolver implements TaxClassResolver {
  forVariants(): Promise<Map<string, string>> {
    return Promise.resolve(new Map<string, string>());
  }
}
