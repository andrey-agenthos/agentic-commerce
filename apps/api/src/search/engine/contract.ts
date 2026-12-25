// F22 §8.12 search engine adapter contract (slice F22.2). The built-in engine (Postgres full text,
// 04 §9) and the F24 connectors (Algolia, Typesense; F22.12) implement it; the query pipeline
// (F22.5) and the index builds (F22.3/F22.4) only talk to this interface.

export type EngineCapabilities = {
  /** One variant must satisfy all variant-level filters (BR-F22-010). */
  nested_variants: boolean;
  /** Boost and bury selectors are applied per query (§8.6). */
  query_time_boosts: boolean;
  /** All facet aggregations, each with its own filters, in one request (§8.5). */
  disjunctive_facets_single_request: boolean;
  synonyms_query_time: boolean;
  max_result_window: number;
  analyzers: string[];
  supports_alias_swap: boolean;
  max_doc_bytes: number;
};

export type FieldType =
  'keyword' | 'text' | 'identifier' | 'number' | 'boolean' | 'date' | 'object';

/**
 * One field of an index (§5.1.1). `path` is dotted and may cross arrays (`categories.name`,
 * `variants.sku`); `weight` 1..10 makes it searchable.
 */
export type IndexField = {
  path: string;
  type: FieldType;
  weight?: number;
  filter?: boolean;
  facet?: boolean;
  sort?: boolean;
  /** Text fields that also feed typo-tolerant prefix matching (names, brands, categories). */
  autocomplete?: boolean;
};

export type IndexSchema = { fields: IndexField[] };

export type IndexSettings = {
  /** §8.2 analyzer id of the index's locale. */
  analyzer: string;
  synonyms?: {
    type: 'equivalent' | 'one_way';
    terms?: string[];
    input_terms?: string[];
    synonyms?: string[];
  }[];
  stop_words?: string[];
  typo?: { enabled: boolean; min_word_length_one_typo: number; min_word_length_two_typos: number };
};

export type FilterValue = string | number | boolean;

/** §8.12 filter AST. Paths are dotted document paths; `nested` scopes its children to one element. */
export type FilterNode =
  | { and: FilterNode[] }
  | { or: FilterNode[] }
  | { not: FilterNode }
  | { term: { path: string; value: FilterValue } }
  | { terms: { path: string; values: FilterValue[] } }
  | {
      range: {
        path: string;
        gte?: number | string;
        gt?: number | string;
        lte?: number | string;
        lt?: number | string;
      };
    }
  | { exists: { path: string } }
  | { nested: { path: string; filter: FilterNode } };

export type BulkOperation =
  | { op: 'upsert'; id: string; doc: Record<string, unknown> }
  | { op: 'partial'; id: string; fields: Record<string, unknown> }
  | { op: 'delete'; id: string };

export type BulkResult = { succeeded: number; failed: { id: string; error: string }[] };

export type FacetRequest =
  | {
      key: string;
      type: 'terms';
      path: string;
      size?: number;
      selected?: FilterValue[];
      order?: 'count' | 'alpha';
    }
  | {
      key: string;
      type: 'range';
      path: string;
      buckets?: number[] | 'auto';
      mode?: 'between' | 'at_least';
    }
  | { key: string; type: 'boolean'; path: string };

export type SortClause = { path: string; direction: 'asc' | 'desc' } | { relevance: true };

/**
 * One query token with the terms it expands to (synonyms, BR-F22-021). A `text` of several words
 * (a synonym's phrase) matches documents with all of them; an expansion of several as a phrase.
 */
export type QueryToken = { text: string; expansions?: string[] };

export type SearchRequest = {
  tokens: QueryToken[];
  /** Field weight overrides by path (1..10); unnamed searchable fields keep the schema weight. */
  weights?: Record<string, number>;
  /** Always applied (visibility, channel, shopper filters on non-faceted fields). */
  filter?: FilterNode;
  /** Shopper facet filters by facet key; a facet's own entry is left out of its counts (disjunctive). */
  facet_filters?: Record<string, FilterNode>;
  /** Documents never returned (merch hides). */
  exclusions?: FilterNode[];
  /**
   * Score multipliers for matching documents (merch boosts > 1, buries < 1). The product of the
   * `merch` ones is clamped to [0.01, 10] (§8.4 `merch_mult`); the others (availability) are not.
   */
  boosts?: { filter: FilterNode; factor: number; kind?: 'merch' | 'ranking' }[];
  facets?: FacetRequest[];
  sort?: SortClause[];
  offset: number;
  limit: number;
  /** BR-F22-013: a trimmed query that may equal a SKU, GTIN or MPN. */
  identifier?: string;
  typo?: { enabled: boolean; min_word_length_one_typo: number; min_word_length_two_typos: number };
  /** §8.7: `or` matches documents with any token (the relaxed zero-result query); default `and`. */
  operator?: 'and' | 'or';
  /** F22.7 `search.preview`: each hit carries `explain` (text score and the fields it matched). */
  explain?: boolean;
};

/** F22.7: what an engine tells about one hit's text score when the request asks to explain. */
export type HitExplain = {
  /** The text score before any multiplier (1 in browse). */
  text_score: number;
  /** The highest text score of the whole result (for §8.4 `text_norm`). */
  text_max: number;
  /** Searchable field paths whose text matches a query token. */
  matched_fields: string[];
};

export type SearchHit = {
  id: string;
  score: number;
  matched_variant_ids: string[];
  highlights: Record<string, string>;
  /** F22.5: the stored document, for the hit cards (engines return it with the hit). */
  source?: Record<string, unknown>;
  /** F22.7: only when the request set `explain`. */
  explain?: HitExplain;
};

export type FacetResult =
  | { key: string; type: 'terms'; values: { value: FilterValue; count: number }[] }
  | {
      key: string;
      type: 'range';
      min: number | null;
      max: number | null;
      buckets: { from: number | null; to: number | null; count: number }[];
    }
  | { key: string; type: 'boolean'; count: number };

export type SearchResult = {
  total: number;
  hits: SearchHit[];
  facets: FacetResult[];
  took_ms: number;
  approximate_flags: { variant_match?: boolean; facets?: boolean };
};

export type EngineHealth = { status: 'ok' | 'degraded' | 'down'; latency_ms: number };

/** §8.12: every engine implements this; names are scoped to the calling environment. */
export interface SearchEngine {
  capabilities(): EngineCapabilities;
  createIndex(name: string, schema: IndexSchema, settings: IndexSettings): Promise<{ ok: true }>;
  deleteIndex(name: string): Promise<void>;
  swapAlias(alias: string, name: string): Promise<void>;
  /** The index an alias points at, or null. */
  resolveAlias(alias: string): Promise<string | null>;
  bulk(names: readonly string[], ops: readonly BulkOperation[]): Promise<BulkResult>;
  pushSettings(name: string, settings: IndexSettings): Promise<void>;
  /** `name` may be an alias. */
  query(name: string, request: SearchRequest): Promise<SearchResult>;
  lookupIdentifier(
    name: string,
    value: string,
  ): Promise<{ product_id: string; variant_id: string | null }[]>;
  count(name: string): Promise<number>;
  /** The stored document, or null (F22.3 `search_index.document`, debugging). */
  getDocument(name: string, id: string): Promise<Record<string, unknown> | null>;
  /**
   * §8.7 did-you-mean: words of the autocomplete fields (names, brands, categories) close to `word`,
   * with the number of documents that hold them, most frequent first (at most `limit`).
   */
  similarTerms(
    name: string,
    word: string,
    limit: number,
  ): Promise<{ term: string; freq: number }[]>;
  health(): Promise<EngineHealth>;
}

export const MAX_BULK_OPERATIONS = 1000;
export const MAX_BULK_BYTES = 10 * 1024 * 1024;
