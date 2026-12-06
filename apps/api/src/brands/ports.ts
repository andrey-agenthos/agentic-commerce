import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DatabaseProductCatalogLinks } from '../products/catalog-links.js';

// Ports of the brand, tag and collection modules (F08.6 - F08.9). F07 owns the product rows: a
// brand or tag change on a product goes through it, so `product.updated` and the audit entry come
// from F07.

export type ProductFacts = { id: string; name: string; brandId: string | null };

export interface ProductCatalogLinks {
  /** The non-deleted products among `productIds` (raw uuids). */
  find(productIds: readonly string[]): Promise<Map<string, ProductFacts>>;
  /** Gives the products the brand (null clears it); emits `product.updated` for each that changed. */
  setBrand(
    productIds: readonly string[],
    brandId: string | null,
    context: OperationContext,
  ): Promise<string[]>;
  /** Gives every product of the brands `from` the brand `to`; returns the product ids. */
  repointBrand(
    from: readonly string[],
    to: string | null,
    context: OperationContext,
  ): Promise<string[]>;
  /** Reports a tag change of a product in `product.updated` (`tag_ids`). */
  reportTags(
    productId: string,
    change: { from: readonly string[]; to: readonly string[] },
    context: OperationContext,
  ): Promise<void>;
  /** Reports a manual collection change of a product in `product.updated`. */
  reportCollections(
    productId: string,
    change: { from: readonly string[]; to: readonly string[] },
    context: OperationContext,
  ): Promise<void>;
}

export type BrandDependencies = {
  audit: AuditWriter;
  locales: CategoryLocales;
  products: ProductCatalogLinks;
};

export type BrandsModuleOptions = Partial<BrandDependencies>;

export function resolveBrandDependencies(options: BrandsModuleOptions = {}): BrandDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
    products: options.products ?? new DatabaseProductCatalogLinks(),
  };
}
