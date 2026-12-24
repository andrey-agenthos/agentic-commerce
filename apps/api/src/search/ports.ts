import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { searchAttributeTargets } from '../attributes/search-links.js';
import { searchBrandTargets } from '../brands/search-links.js';
import { searchCategoryTargets } from '../categories/search-links.js';
import { DatabaseSearchChannels } from '../channels/search-links.js';
import { searchCollectionTargets } from '../collections/search-links.js';
import { searchPageTargets } from '../content/search-links.js';
import { DatabaseSearchProducts } from '../products/search-links.js';

// Ports of the F22 search module (slice F22.1). Products, tags (F07), categories (F07),
// collections and brands (F08), pages (F21), attributes (F06) and channels (F05) are read through
// adapters in their owners' folders, never from their tables here.

export const SEARCH_TARGET_TYPES = [
  'product',
  'category',
  'collection',
  'brand',
  'tag',
  'page',
  'attribute',
  'attribute_value',
] as const;
export type SearchTargetType = (typeof SEARCH_TARGET_TYPES)[number];

/** The ids among `ids` (raw uuids) that exist and are not deleted in the environment. */
export type TargetLookup = (environmentId: string, ids: readonly string[]) => Promise<Set<string>>;

export interface SearchProducts {
  existing: TargetLookup;
  /**
   * The products among `ids` published in none of `channelIds` (raw ids); with no channels, those
   * published in no channel at all (§9.2.2 validation).
   */
  unpublished(
    environmentId: string,
    ids: readonly string[],
    channelIds: readonly string[],
  ): Promise<string[]>;
}

export type SearchAttribute = { id: string; inputType: string; filterableInStorefront: boolean };

export interface SearchAttributes {
  /** The attributes among `ids` (raw uuids) of the environment. */
  describe(environmentId: string, ids: readonly string[]): Promise<Map<string, SearchAttribute>>;
}

export interface SearchChannels {
  /** `chn_…` or slug → raw channel id, for the refs that name a channel of the environment. */
  resolve(environmentId: string, refs: readonly string[]): Promise<Map<string, string>>;
  /** F22.3, BR-F22-004: channels (not being deleted) with their enabled locales, default first. */
  locales(environmentId: string): Promise<{ id: string; locales: string[] }[]>;
}

/**
 * F19 segments (audiences). F19 has no id lookup and no membership operation yet, so every segment
 * id is accepted and nobody is in a segment: rules with `segment_ids` apply only in
 * `search.preview` with `as_segment_ids` until F19 answers membership (91 rule 3).
 */
export interface SearchSegments {
  existing: TargetLookup;
  /** F22.7: raw ids of the segments a customer (raw id) is in. */
  membershipOf(customerId: string): Promise<string[]>;
}
export class AnySearchSegments implements SearchSegments {
  existing(_environmentId: string, ids: readonly string[]): Promise<Set<string>> {
    return Promise.resolve(new Set(ids));
  }

  membershipOf(): Promise<string[]> {
    return Promise.resolve([]);
  }
}

export type SearchTargets = Record<Exclude<SearchTargetType, 'product'>, TargetLookup>;

export type SearchDependencies = {
  audit: AuditWriter;
  products: SearchProducts;
  channels: SearchChannels;
  segments: SearchSegments;
  attributes: SearchAttributes;
  targets: SearchTargets;
};

export type SearchModuleOptions = Partial<SearchDependencies>;

export function resolveSearchDependencies(options: SearchModuleOptions = {}): SearchDependencies {
  const products = options.products ?? new DatabaseSearchProducts();
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    products,
    channels: options.channels ?? new DatabaseSearchChannels(),
    segments: options.segments ?? new AnySearchSegments(),
    attributes: options.attributes ?? searchAttributeTargets,
    targets: options.targets ?? {
      category: searchCategoryTargets,
      collection: searchCollectionTargets,
      brand: searchBrandTargets.brands,
      tag: searchBrandTargets.tags,
      page: searchPageTargets,
      attribute: searchAttributeTargets.attributes,
      attribute_value: searchAttributeTargets.values,
    },
  };
}
