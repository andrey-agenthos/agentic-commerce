import { searchFacetAttributes, searchFacetValueLabels } from '../attributes/search-documents.js';
import { resolveFilters } from '../attributes/storefront-facets.js';
import { searchBrands, searchTagNames } from '../brands/search-documents.js';
import { searchCategoryNames } from '../categories/search-documents.js';
import { searchCollectionNames } from '../collections/search-documents.js';
import { db, schema, sql } from '@commerce/db';
import type { SearchFacetLabels } from './storefront-search.js';

// F22.5: facet value labels from the modules that own brands, tags, categories, collections and
// attributes (their adapters, never their tables).

export const databaseFacetLabels: SearchFacetLabels = {
  brands: async (ids, locale) => {
    const found = await searchBrands(ids, locale);
    return new Map([...found].map(([id, brand]) => [id, brand.name]));
  },
  categories: searchCategoryNames,
  collections: searchCollectionNames,
  tags: searchTagNames,
  attributes: searchFacetAttributes,
  values: searchFacetValueLabels,
  // F06's storefront filter resolution: visible, filterable attributes, current or previous slugs.
  valueIdsBySlug: async (environmentId, attributeSlug, slugs, at) => {
    const { resolved } = await resolveFilters(
      environmentId,
      [{ slug: attributeSlug, values: [...slugs] }],
      at,
    );
    return [...(resolved[0]?.valueIds ?? [])];
  },
};

/** F22.10: the store's IANA time zone (F05 store settings), for the query log's `local_date`. */
export async function storeTimezone(environmentId: string): Promise<string> {
  const rows = await db
    .select({ timezone: schema.storeSettings.timezone })
    .from(schema.storeSettings)
    .where(sql`${schema.storeSettings.environment_id} = ${environmentId}`)
    .limit(1);
  return rows[0]?.timezone ?? 'UTC';
}
