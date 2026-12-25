import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DatabaseAttributeAssignments } from '../attributes/assignments.js';
import { resolveAttributeDependencies } from '../attributes/attributes.module.js';
import { DerivedPreviewKeys, type PreviewKeys } from '../layouts/preview.js';
import { DatabaseSeoProducts } from '../products/seo-links.js';
import { NO_PRODUCT_STOCK, type ProductStock } from './product-stock.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';

// Ports of the F21 content module (slice F21.3).

/** What F21 uses of the F06 assignment service. */
export type PageAttributes = Pick<
  DatabaseAttributeAssignments,
  | 'set'
  | 'missingRequired'
  | 'assigned'
  | 'storefrontPages'
  | 'pageFacets'
  | 'pagesHolding'
  | 'references'
  | 'translate'
  | 'translations'
  | 'deleteHeld'
>;

/** A published product as the SEO audit reads it (F07 owns the rows). */
export type SeoProduct = {
  id: string;
  name: string;
  slug: string;
  description: unknown;
  shortDescription: string | null;
  brand: string;
  category: string;
  seoTitle: string | null;
  seoDescription: string | null;
  noindex: boolean;
  canonicalUrl: string | null;
  ogImageAssetId: string | null;
  /** The channels it is visible in. */
  channels: string[];
  images: { assetId: string; alt: string | null }[];
  videos: string[];
  translations: {
    locale: string;
    name: string | null;
    title: string | null;
    description: string | null;
    outdated: boolean;
  }[];
};

export interface SeoProducts {
  /** Products visible in at least one channel. */
  published(environmentId: string): Promise<SeoProduct[]>;
  /** Of the given ids, those of products that are not in the trash. */
  existing(environmentId: string, ids: readonly string[]): Promise<string[]>;
}

export type ContentDependencies = {
  audit: AuditWriter;
  /** Active, non-default locales of the environment (F05.7). */
  locales: CategoryLocales;
  /** `env_preview_key` of page preview tokens (§9.2), the same as of F27 layouts. */
  previewKeys: PreviewKeys;
  /** The attribute values of pages (F06 §8.1). */
  attributes: PageAttributes;
  /** F21.9 `exclude_out_of_stock`. */
  productStock: ProductStock;
  /** The products the SEO audit checks (F21.10). */
  seoProducts: SeoProducts;
};

export type ContentModuleOptions = Partial<ContentDependencies>;

export function resolveContentDependencies(
  options: ContentModuleOptions = {},
): ContentDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
    previewKeys: options.previewKeys ?? new DerivedPreviewKeys(),
    attributes:
      options.attributes ?? new DatabaseAttributeAssignments(resolveAttributeDependencies()),
    seoProducts: options.seoProducts ?? new DatabaseSeoProducts(),
    productStock: options.productStock ?? NO_PRODUCT_STOCK,
  };
}
