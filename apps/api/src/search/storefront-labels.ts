import { searchFacetAttributes, searchFacetValueLabels } from '../attributes/search-documents.js';
import { searchBrands, searchTagNames } from '../brands/search-documents.js';
import { searchCategoryNames } from '../categories/search-documents.js';
import { searchCollectionNames } from '../collections/search-documents.js';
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
};
