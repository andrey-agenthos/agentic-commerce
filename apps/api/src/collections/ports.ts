import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';
import { DatabaseProductCatalogLinks } from '../products/catalog-links.js';
import { KeyChannelAccess, type ChannelAccess } from '../products/ports.js';
import type { ProductCatalogLinks } from '../brands/ports.js';

// Ports of the collection module (F08.8 - F08.10).

export type CollectionDependencies = {
  audit: AuditWriter;
  locales: CategoryLocales;
  products: ProductCatalogLinks;
  channels: ChannelAccess;
};

export type CollectionsModuleOptions = Partial<CollectionDependencies>;

export function resolveCollectionDependencies(
  options: CollectionsModuleOptions = {},
): CollectionDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
    products: options.products ?? new DatabaseProductCatalogLinks(),
    channels: options.channels ?? new KeyChannelAccess(),
  };
}
