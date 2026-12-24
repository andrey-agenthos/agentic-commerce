// F22 §9.2.1–9.2.2 search settings, synonyms, query redirects and merchandising rules (slice
// F22.1) with their events (§10). Handlers: apps/api/src/search. `search.preview` (F22.7) is in
// search-storefront.ts next to the storefront output it explains. Not built: `search_settings.set_engine`
// (F22.12), synonym export (F23).
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(100);
const ExpectedVersion = z.number().int().min(1).optional();
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const Locale = z.string().min(2).max(35);
const PublicId = z.string().min(1).max(100);

// ---------------------------------------------------------------------------------------------
// Settings sections (§5.1.0, S-1..S-10)

export const SEARCHABLE_FIELD_VALUES = [
  'name',
  'variant_names',
  'sku',
  'gtin',
  'mpn',
  'brand',
  'categories',
  'collections',
  'tags',
  'description',
  'seo_keywords',
  'attribute',
] as const;
export const FACET_TYPE_VALUES = ['term', 'range', 'boolean'] as const;
export const FACET_SOURCE_VALUES = [
  'price',
  'brand',
  'category',
  'collection',
  'tag',
  'availability',
  'rating',
  'on_sale',
  'attribute',
  'new_arrival',
] as const;
export const SEARCH_SORT_VALUES = [
  'relevance',
  'featured',
  'price_asc',
  'price_desc',
  'newest',
  'best_selling',
  'rating',
  'name_asc',
  'name_desc',
  'discount',
] as const;
export const ANALYZER_VALUES = [
  'english',
  'polish_morfologik',
  'polish_stempel',
  'german',
  'german_decompound',
  'french',
  'spanish',
  'italian',
  'dutch',
  'portuguese',
  'czech',
  'swedish',
  'danish',
  'norwegian',
  'finnish',
  'romanian',
  'hungarian',
  'turkish',
  'russian',
  'ukrainian',
  'slovak',
  'standard_folding',
] as const;
export const SUGGESTION_SECTION_VALUES = ['queries', 'categories', 'brands', 'products'] as const;
export const SEARCH_SETTINGS_SECTIONS = [
  'searchable_fields',
  'facets',
  'sort_options',
  'ranking',
  'typo_tolerance',
  'stop_words',
  'zero_results',
  'suggestions',
  'pagination',
  'query_log',
  'analyzer_overrides',
] as const;
export type SearchSettingsSection = (typeof SEARCH_SETTINGS_SECTIONS)[number];

/** BR-F22-007 limits. */
export const MAX_SEARCHABLE_FIELDS = 40;
export const MAX_FACETS = 30;
export const MAX_VARIANT_LEVEL_FACETS = 10;

export const SearchableFieldSchema = z.object({
  field: z.enum(SEARCHABLE_FIELD_VALUES),
  /** With `field: attribute`. */
  attribute_id: PublicId.optional(),
  weight: z.number().int().min(1).max(10),
  mode: z.enum(['full_text', 'exact']),
});
export type SearchableField = z.infer<typeof SearchableFieldSchema>;

export const FacetSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  type: z.enum(FACET_TYPE_VALUES),
  source: z.enum(FACET_SOURCE_VALUES),
  attribute_id: PublicId.optional(),
  label: z.string().max(100).nullable().optional(),
  multi_select: z.boolean().optional(),
  hierarchical: z.boolean().optional(),
  max_values: z.number().int().min(1).max(200).optional(),
  sort: z.enum(['count', 'alpha', 'value_order']).optional(),
  buckets: z
    .union([z.literal('auto'), z.literal('none'), z.array(z.number()).min(1).max(20)])
    .optional(),
  mode: z.enum(['at_least', 'between']).optional(),
  display: z.enum(['list', 'swatch', 'slider', 'toggle']).optional(),
  expanded: z.boolean().optional(),
  variant_level: z.boolean().optional(),
});
export type Facet = z.infer<typeof FacetSchema>;

export const SortOptionsSchema = z.object({
  search_default: z.enum(SEARCH_SORT_VALUES),
  browse_default: z.enum(SEARCH_SORT_VALUES),
  enabled: z.array(z.enum(SEARCH_SORT_VALUES)).min(1).max(SEARCH_SORT_VALUES.length),
});

export const RankingSchema = z.object({
  popularity_weight: z.number().min(0).max(1),
  out_of_stock: z.enum(['keep', 'demote', 'bottom', 'hide']),
  out_of_stock_factor: z.number().min(0.01).max(1),
  personalization_weight: z.number().min(0).max(0.5),
  new_arrival_days: z.number().int().min(1).max(365),
  new_arrival_boost: z.number().min(0).max(1),
  exact_identifier_boost: z.boolean(),
});

export const TypoToleranceSchema = z.object({
  enabled: z.boolean(),
  min_word_length_one_typo: z.number().int().min(1).max(20),
  min_word_length_two_typos: z.number().int().min(1).max(30),
  disable_on_fields: z.array(z.string().min(1).max(60)).max(40),
  disable_on_words: z.array(z.string().min(1).max(100)).max(500),
  allow_on_numbers: z.boolean(),
});

export const StopWordsSchema = z.record(
  z.string().min(2).max(35),
  z.object({
    use_default: z.boolean(),
    add: z.array(z.string().min(1).max(50)).max(500),
    remove: z.array(z.string().min(1).max(50)).max(500),
  }),
);

export const ZeroResultsSchema = z.object({
  relax_operator: z.boolean(),
  did_you_mean: z.boolean(),
  max_edit_distance: z.number().int().min(1).max(2),
  fallback: z.enum(['none', 'popular_in_channel', 'suggested_category']),
  fallback_limit: z.number().int().min(1).max(48),
});

export const SuggestionsSchema = z.object({
  min_chars: z.number().int().min(1).max(5),
  sections: z.array(z.enum(SUGGESTION_SECTION_VALUES)).max(SUGGESTION_SECTION_VALUES.length),
  limits: z.object({
    queries: z.number().int().min(0).max(20),
    categories: z.number().int().min(0).max(20),
    brands: z.number().int().min(0).max(20),
    products: z.number().int().min(0).max(20),
  }),
  min_query_frequency_30d: z.number().int().min(1).max(1000),
  blocklist: z.array(z.string().min(1).max(100)).max(1000),
});

export const PaginationSchema = z.object({
  default_per_page: z.number().int().min(1).max(100),
  max_per_page: z.number().int().min(1).max(100),
  max_result_window: z.number().int().min(100).max(10000),
});

export const QueryLogSchema = z.object({
  log_browse: z.boolean(),
  browse_sample_rate: z.number().min(0).max(1),
  retention_days: z.number().int().min(30).max(760),
});

export const AnalyzerOverridesSchema = z.record(z.string().min(2).max(35), z.enum(ANALYZER_VALUES));

/** The built-in defaults every environment starts from (§5.1.0). */
export const DEFAULT_SEARCH_SETTINGS = {
  searchable_fields: [
    { field: 'name', weight: 10, mode: 'full_text' },
    { field: 'sku', weight: 10, mode: 'exact' },
    { field: 'gtin', weight: 10, mode: 'exact' },
    { field: 'variant_names', weight: 7, mode: 'full_text' },
    { field: 'brand', weight: 6, mode: 'full_text' },
    { field: 'categories', weight: 5, mode: 'full_text' },
    { field: 'tags', weight: 3, mode: 'full_text' },
    { field: 'collections', weight: 2, mode: 'full_text' },
    { field: 'description', weight: 1, mode: 'full_text' },
  ] as SearchableField[],
  facets: [
    { key: 'price', type: 'range', source: 'price', label: null, buckets: 'auto', expanded: true },
    {
      key: 'brand',
      type: 'term',
      source: 'brand',
      multi_select: true,
      max_values: 20,
      sort: 'count',
    },
    { key: 'category', type: 'term', source: 'category', multi_select: true, hierarchical: true },
    { key: 'in_stock', type: 'boolean', source: 'availability' },
    { key: 'rating', type: 'range', source: 'rating', buckets: [4, 3, 2, 1], mode: 'at_least' },
    { key: 'on_sale', type: 'boolean', source: 'on_sale' },
  ] as Facet[],
  sort_options: {
    search_default: 'relevance',
    browse_default: 'featured',
    enabled: [...SEARCH_SORT_VALUES],
  } as z.infer<typeof SortOptionsSchema>,
  ranking: {
    popularity_weight: 0.1,
    out_of_stock: 'demote',
    out_of_stock_factor: 0.5,
    personalization_weight: 0.2,
    new_arrival_days: 30,
    new_arrival_boost: 0,
    exact_identifier_boost: true,
  } as z.infer<typeof RankingSchema>,
  typo_tolerance: {
    enabled: true,
    min_word_length_one_typo: 4,
    min_word_length_two_typos: 8,
    disable_on_fields: ['sku', 'gtin', 'mpn'],
    disable_on_words: [],
    allow_on_numbers: false,
  } as z.infer<typeof TypoToleranceSchema>,
  stop_words: {} as z.infer<typeof StopWordsSchema>,
  zero_results: {
    relax_operator: true,
    did_you_mean: true,
    max_edit_distance: 2,
    fallback: 'popular_in_channel',
    fallback_limit: 12,
  } as z.infer<typeof ZeroResultsSchema>,
  suggestions: {
    min_chars: 2,
    sections: ['queries', 'categories', 'brands', 'products'],
    limits: { queries: 5, categories: 3, brands: 3, products: 5 },
    min_query_frequency_30d: 3,
    blocklist: [],
  } as z.infer<typeof SuggestionsSchema>,
  pagination: { default_per_page: 24, max_per_page: 100, max_result_window: 1000 },
  query_log: { log_browse: true, browse_sample_rate: 1, retention_days: 395 },
  analyzer_overrides: {} as z.infer<typeof AnalyzerOverridesSchema>,
};

const SectionsInput = {
  // Over the BR-F22-007 limits is SEARCH_SETTINGS_LIMIT (handler), not a schema error.
  searchable_fields: Nullable(z.array(SearchableFieldSchema).min(1).max(200)),
  facets: Nullable(z.array(FacetSchema).max(200)),
  sort_options: Nullable(SortOptionsSchema),
  ranking: Nullable(RankingSchema),
  typo_tolerance: Nullable(TypoToleranceSchema),
  stop_words: Nullable(StopWordsSchema),
  zero_results: Nullable(ZeroResultsSchema),
  suggestions: Nullable(SuggestionsSchema),
  pagination: Nullable(PaginationSchema),
  query_log: Nullable(QueryLogSchema),
  analyzer_overrides: Nullable(AnalyzerOverridesSchema),
};

export const EffectiveSearchSettingsSchema = z.object({
  searchable_fields: z.array(SearchableFieldSchema),
  facets: z.array(FacetSchema),
  sort_options: SortOptionsSchema,
  ranking: RankingSchema,
  typo_tolerance: TypoToleranceSchema,
  stop_words: StopWordsSchema,
  zero_results: ZeroResultsSchema,
  suggestions: SuggestionsSchema,
  pagination: PaginationSchema,
  query_log: QueryLogSchema,
  analyzer_overrides: AnalyzerOverridesSchema,
});
export type EffectiveSearchSettings = z.infer<typeof EffectiveSearchSettingsSchema>;

export const SearchSettingsSchema = z.object({
  /** Public id of the channel whose overrides are shown; null for the environment default. */
  channel_id: z.string().nullable(),
  engine: z.enum(['built_in', 'integration']),
  integration_connection_id: z.string().nullable(),
  /** The merged result: built-in default ← environment row ← channel row. */
  settings: EffectiveSearchSettingsSchema,
  /** Sections the requested row sets itself (true) or inherits (false). */
  overrides: z.record(z.enum(SEARCH_SETTINGS_SECTIONS), z.boolean()),
  settings_hash: z.string(),
  reindex_required: z.boolean(),
  /** Version of the requested row; 0 while it does not exist. */
  version: z.number().int(),
  updated_at: z.iso.datetime().nullable(),
});
export type SearchSettings = z.infer<typeof SearchSettingsSchema>;

export const searchSettingsGet = registry.define({
  name: 'search_settings.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the search settings',
  summary:
    'The effective search settings of the environment, or of a channel (its overrides merged over the environment default), with which sections the row overrides and whether a reindex is pending.',
  input: z.object({ channel: Reference.optional() }),
  output: SearchSettingsSchema,
  permissions: ['search_settings:read'],
  http: { method: 'GET', path: '/search-settings' },
});

export const searchSettingsUpdate = registry.define({
  name: 'search_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update the search settings',
  summary:
    'Changes sections of the environment default (no `channel`) or overrides them for a channel; `null` makes a channel section inherit again. Index-affecting changes (searchable fields, facet sources, analyzers) set `reindex_required` (BR-F22-006); weights, synonyms, typos and ranking apply at query time. `query_log` exists only on the default.',
  input: z.object({
    channel: Reference.optional(),
    expected_version: ExpectedVersion,
    apply_now: z.boolean().optional(),
    ...SectionsInput,
  }),
  output: SearchSettingsSchema.extend({ reindex_scheduled_at: z.iso.datetime().nullable() }),
  permissions: ['search_settings:write'],
  http: { method: 'PATCH', path: '/search-settings' },
  supportsExpectedVersion: true,
});

export const searchSettingsResetChannelOverride = registry.define({
  name: 'search_settings.reset_channel_override',
  surface: 'admin',
  kind: 'action',
  title: 'Reset channel search overrides',
  summary: 'Makes the given sections of a channel inherit the environment default again.',
  input: z.object({
    channel: Reference,
    sections: z.array(z.enum(SEARCH_SETTINGS_SECTIONS)).min(1).max(SEARCH_SETTINGS_SECTIONS.length),
  }),
  output: SearchSettingsSchema,
  permissions: ['search_settings:write'],
  http: { method: 'POST', path: '/search-settings/reset-channel-override' },
});

// ---------------------------------------------------------------------------------------------
// Synonyms (§5.1.2)

export const SYNONYM_TYPE_VALUES = ['equivalent', 'one_way'] as const;
export const SYNONYM_SOURCE_VALUES = ['manual', 'import', 'suggestion', 'mcp'] as const;
const Term = z.string().min(1).max(100);

export const SearchSynonymSchema = z.object({
  id: z.string(),
  locale: z.string().nullable(),
  type: z.enum(SYNONYM_TYPE_VALUES),
  terms: z.array(z.string()).nullable(),
  input_terms: z.array(z.string()).nullable(),
  synonyms: z.array(z.string()).nullable(),
  is_enabled: z.boolean(),
  source: z.enum(SYNONYM_SOURCE_VALUES),
  note: z.string().nullable(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type SearchSynonym = z.infer<typeof SearchSynonymSchema>;

const SynonymWritable = {
  locale: Nullable(Locale),
  terms: Nullable(z.array(Term).min(2).max(20)),
  input_terms: Nullable(z.array(Term).min(1).max(10)),
  synonyms: Nullable(z.array(Term).min(1).max(20)),
  is_enabled: z.boolean().optional(),
  note: Nullable(z.string().max(500)),
};

export const searchSynonymList = registry.define({
  name: 'search_synonym.list',
  surface: 'admin',
  kind: 'list',
  title: 'List search synonyms',
  summary:
    'Synonym sets of the environment. Filters: locale, type, is_enabled; `search` finds sets containing a term.',
  input: listInput(),
  output: listOutput(SearchSynonymSchema),
  permissions: ['search_settings:read'],
});

export const searchSynonymGet = registry.define({
  name: 'search_synonym.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a search synonym',
  summary: 'One synonym set by id.',
  input: z.object({ id: Reference }),
  output: SearchSynonymSchema,
  permissions: ['search_settings:read'],
});

export const searchSynonymCreate = registry.define({
  name: 'search_synonym.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a search synonym',
  summary:
    'Adds an equivalent set (`terms`, all interchangeable) or a one-way expansion (`input_terms` expand to `synonyms`, never back). Terms are normalized; an identical term set in the same locale is UNIQUE.',
  input: z.object({
    type: z.enum(SYNONYM_TYPE_VALUES),
    source: z.enum(SYNONYM_SOURCE_VALUES).optional(),
    ...SynonymWritable,
  }),
  output: SearchSynonymSchema,
  permissions: ['search_settings:write'],
});

export const searchSynonymUpdate = registry.define({
  name: 'search_synonym.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a search synonym',
  summary: 'Changes the terms, locale or state of a synonym set.',
  input: z.object({
    id: Reference,
    expected_version: ExpectedVersion,
    type: z.enum(SYNONYM_TYPE_VALUES).optional(),
    ...SynonymWritable,
  }),
  output: SearchSynonymSchema,
  permissions: ['search_settings:write'],
  supportsExpectedVersion: true,
});

export const searchSynonymDelete = registry.define({
  name: 'search_synonym.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a search synonym',
  summary: 'Deletes a synonym set.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['search_settings:write'],
  destructive: true,
});

/** Synchronous import limit; larger files wait for F23 import jobs. */
export const MAX_SYNC_SYNONYM_IMPORT = 1000;

export const searchSynonymBulkImport = registry.define({
  name: 'search_synonym.bulk_import',
  surface: 'admin',
  kind: 'action',
  title: 'Import search synonyms',
  summary:
    'Imports up to 1 000 synonym rows at once (larger files come with F23 import jobs). `append` adds rows and skips identical sets; `replace_locale` first deletes the sets of each imported locale. Invalid rows are reported and skipped.',
  input: z.object({
    mode: z.enum(['append', 'replace_locale']),
    rows: z
      .array(
        z.object({
          type: z.enum(SYNONYM_TYPE_VALUES),
          locale: Nullable(Locale),
          terms: z.array(z.string().max(200)).max(50).optional(),
          input_terms: z.array(z.string().max(200)).max(50).optional(),
          synonyms: z.array(z.string().max(200)).max(50).optional(),
        }),
      )
      .min(1)
      .max(MAX_SYNC_SYNONYM_IMPORT),
  }),
  output: z.object({
    created: z.number().int(),
    updated: z.number().int(),
    errors: z.array(z.object({ row: z.number().int(), code: z.string(), field: z.string() })),
  }),
  permissions: ['search_settings:write'],
  http: { method: 'POST', path: '/search-synonym/bulk-import' },
});

// ---------------------------------------------------------------------------------------------
// Query redirects (§5.1.3)

export const SEARCH_REDIRECT_MATCH_TYPE_VALUES = ['exact', 'phrase'] as const;
export const SEARCH_REDIRECT_TARGET_TYPE_VALUES = [
  'url',
  'product',
  'category',
  'collection',
  'brand',
  'page',
] as const;

export const SearchRedirectSchema = z.object({
  id: z.string(),
  name: z.string(),
  queries: z.array(z.string()),
  match_type: z.enum(SEARCH_REDIRECT_MATCH_TYPE_VALUES),
  channel_ids: z.array(z.string()),
  locales: z.array(z.string()),
  target_type: z.enum(SEARCH_REDIRECT_TARGET_TYPE_VALUES),
  target_id: z.string().nullable(),
  target_url: z.string().nullable(),
  is_enabled: z.boolean(),
  starts_at: z.iso.datetime().nullable(),
  ends_at: z.iso.datetime().nullable(),
  hit_count: z.number().int(),
  last_hit_at: z.iso.datetime().nullable(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type SearchRedirect = z.infer<typeof SearchRedirectSchema>;

const RedirectWritable = {
  match_type: z.enum(SEARCH_REDIRECT_MATCH_TYPE_VALUES).optional(),
  channel_ids: z.array(Reference).max(100).optional(),
  locales: z.array(Locale).max(50).optional(),
  target_id: Nullable(PublicId),
  target_url: Nullable(z.string().min(1).max(2048)),
  is_enabled: z.boolean().optional(),
  starts_at: Nullable(z.iso.datetime()),
  ends_at: Nullable(z.iso.datetime()),
};

export const searchRedirectList = registry.define({
  name: 'search_redirect.list',
  surface: 'admin',
  kind: 'list',
  title: 'List search redirects',
  summary:
    'Query redirects of the environment. Filters: match_type, target_type, is_enabled; `search` finds names and queries.',
  input: listInput(),
  output: listOutput(SearchRedirectSchema),
  permissions: ['search_settings:read'],
});

export const searchRedirectGet = registry.define({
  name: 'search_redirect.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a search redirect',
  summary: 'One query redirect by id.',
  input: z.object({ id: Reference }),
  output: SearchRedirectSchema,
  permissions: ['search_settings:read'],
});

export const searchRedirectCreate = registry.define({
  name: 'search_redirect.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a search redirect',
  summary:
    'Sends searches for given queries straight to a product, category, collection, brand, page or URL instead of results. An exact query already redirected in an overlapping channel and locale scope is UNIQUE (BR-F22-020).',
  input: z.object({
    name: z.string().min(1).max(120),
    queries: z.array(z.string().min(1).max(200)).min(1).max(50),
    target_type: z.enum(SEARCH_REDIRECT_TARGET_TYPE_VALUES),
    ...RedirectWritable,
  }),
  output: SearchRedirectSchema,
  permissions: ['search_settings:write'],
});

export const searchRedirectUpdate = registry.define({
  name: 'search_redirect.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a search redirect',
  summary: 'Changes a query redirect; changing the target type needs the matching target field.',
  input: z.object({
    id: Reference,
    expected_version: ExpectedVersion,
    name: z.string().min(1).max(120).optional(),
    queries: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
    target_type: z.enum(SEARCH_REDIRECT_TARGET_TYPE_VALUES).optional(),
    ...RedirectWritable,
  }),
  output: SearchRedirectSchema,
  permissions: ['search_settings:write'],
  supportsExpectedVersion: true,
});

export const searchRedirectDelete = registry.define({
  name: 'search_redirect.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a search redirect',
  summary: 'Deletes a query redirect.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['search_settings:write'],
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Merchandising rules (§5.1.4, S-11, §7.2)

export const MERCH_RULE_STATUS_VALUES = ['draft', 'active', 'paused', 'archived'] as const;
export const MERCH_RULE_TRIGGER_VALUES = [
  'query',
  'category',
  'collection',
  'brand',
  'all_searches',
  'all_browse',
] as const;
export const MERCH_RULE_QUERY_MATCH_VALUES = ['exact', 'phrase', 'contains_any'] as const;
export const MERCH_RULE_LIVE_STATE_VALUES = ['scheduled', 'live', 'expired', 'off'] as const;
export const MAX_MERCH_RULES = 500;

const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
export const MerchSelectorSchema = z.object({
  product_ids: z.array(PublicId).max(500).optional(),
  brand_ids: z.array(PublicId).max(100).optional(),
  category_ids: z.array(PublicId).max(100).optional(),
  collection_ids: z.array(PublicId).max(100).optional(),
  tag_ids: z.array(PublicId).max(100).optional(),
  attribute: z
    .object({ attribute_id: PublicId, value_ids: z.array(PublicId).min(1).max(100) })
    .optional(),
  price: z.object({ min: Money.optional(), max: Money.optional() }).optional(),
  on_sale: z.boolean().optional(),
  in_stock: z.boolean().optional(),
  published_within_days: z.number().int().min(1).max(365).optional(),
});
export type MerchSelector = z.infer<typeof MerchSelectorSchema>;

export const MerchActionsSchema = z.object({
  pins: z
    .array(z.object({ product_id: PublicId, position: z.number().int().min(1).max(100) }))
    .max(20)
    .optional(),
  boosts: z
    .array(z.object({ selector: MerchSelectorSchema, factor: z.number().min(1.1).max(10) }))
    .max(10)
    .optional(),
  buries: z
    .array(z.object({ selector: MerchSelectorSchema, factor: z.number().min(0.01).max(0.9) }))
    .max(10)
    .optional(),
  hides: z
    .array(z.object({ selector: MerchSelectorSchema }))
    .max(10)
    .optional(),
  filters: z
    .array(
      z.object({
        facet_key: z.string().min(1).max(40),
        values: z.array(z.string()).min(1).max(100),
      }),
    )
    .max(5)
    .optional(),
  sort: z.enum(SEARCH_SORT_VALUES).nullable().optional(),
  banner: z
    .object({
      key: z.string().min(1).max(100),
      position: z.enum(['top', 'inline', 'bottom']),
      data: z.record(z.string(), z.unknown()),
    })
    .nullable()
    .optional(),
});
export type MerchActions = z.infer<typeof MerchActionsSchema>;

export const MerchandisingRuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(MERCH_RULE_STATUS_VALUES),
  live_state: z.enum(MERCH_RULE_LIVE_STATE_VALUES),
  priority: z.number().int(),
  trigger_type: z.enum(MERCH_RULE_TRIGGER_VALUES),
  query_match: z.enum(MERCH_RULE_QUERY_MATCH_VALUES).nullable(),
  queries: z.array(z.string()),
  category_id: z.string().nullable(),
  include_subcategories: z.boolean(),
  collection_id: z.string().nullable(),
  brand_id: z.string().nullable(),
  channel_ids: z.array(z.string()),
  locales: z.array(z.string()),
  segment_ids: z.array(z.string()),
  starts_at: z.iso.datetime().nullable(),
  ends_at: z.iso.datetime().nullable(),
  actions: MerchActionsSchema,
  stop_processing: z.boolean(),
  last_matched_at: z.iso.datetime().nullable(),
  match_count_30d: z.number().int(),
  /** Pins whose product is not published in the rule's channels (an error on activate). */
  warnings: z.array(
    z.object({ code: z.string(), field: z.string(), details: z.record(z.string(), z.unknown()) }),
  ),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type MerchandisingRule = z.infer<typeof MerchandisingRuleSchema>;

/** The writable fields of a rule besides name, trigger and actions (also the preview's draft rule). */
export const MerchRuleWritableShape = {
  description: Nullable(z.string().max(1000)),
  priority: z.number().int().min(0).max(10000).optional(),
  query_match: Nullable(z.enum(MERCH_RULE_QUERY_MATCH_VALUES)),
  queries: z.array(z.string().min(1).max(200)).max(100).optional(),
  category_id: Nullable(PublicId),
  include_subcategories: z.boolean().optional(),
  collection_id: Nullable(PublicId),
  brand_id: Nullable(PublicId),
  channel_ids: z.array(Reference).max(100).optional(),
  locales: z.array(Locale).max(50).optional(),
  segment_ids: z.array(PublicId).max(50).optional(),
  starts_at: Nullable(z.iso.datetime()),
  ends_at: Nullable(z.iso.datetime()),
  stop_processing: z.boolean().optional(),
};

export const searchMerchandisingRuleList = registry.define({
  name: 'search_merchandising_rule.list',
  surface: 'admin',
  kind: 'list',
  title: 'List merchandising rules',
  summary:
    'Merchandising rules with their derived `live_state`. Filters: status, trigger_type, category_id; `live_now` keeps live rules; `search` finds names and queries. Sorts: priority (default), name, updated_at.',
  input: listInput({
    live_now: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .optional(),
  }),
  output: listOutput(MerchandisingRuleSchema),
  permissions: ['search_settings:read'],
});

export const searchMerchandisingRuleGet = registry.define({
  name: 'search_merchandising_rule.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a merchandising rule',
  summary:
    'One merchandising rule with its 30-day statistics (zero until the query log of F22.10 exists).',
  input: z.object({ id: Reference }),
  output: MerchandisingRuleSchema.extend({
    stats_30d: z.object({ matches: z.number().int(), ctr_on_pins: z.number() }),
  }),
  permissions: ['search_settings:read'],
});

export const searchMerchandisingRuleCreate = registry.define({
  name: 'search_merchandising_rule.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a merchandising rule',
  summary:
    'Adds a draft rule that pins, boosts, buries, hides, filters, sorts or shows a banner for matching searches or category, collection and brand pages. At least one action; pin positions unique; `queries` and `query_match` required for trigger `query`.',
  input: z.object({
    name: z.string().min(1).max(120),
    trigger_type: z.enum(MERCH_RULE_TRIGGER_VALUES),
    actions: MerchActionsSchema,
    ...MerchRuleWritableShape,
  }),
  output: MerchandisingRuleSchema,
  permissions: ['search_settings:write'],
});

export const searchMerchandisingRuleUpdate = registry.define({
  name: 'search_merchandising_rule.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a merchandising rule',
  summary: 'Changes a rule; an active rule is validated as on activation.',
  input: z.object({
    id: Reference,
    expected_version: ExpectedVersion,
    name: z.string().min(1).max(120).optional(),
    trigger_type: z.enum(MERCH_RULE_TRIGGER_VALUES).optional(),
    actions: MerchActionsSchema.optional(),
    ...MerchRuleWritableShape,
  }),
  output: MerchandisingRuleSchema,
  permissions: ['search_settings:write'],
  supportsExpectedVersion: true,
});

const statusAction = (verb: string, title: string, summary: string) =>
  registry.define({
    name: `search_merchandising_rule.${verb}`,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: Reference }),
    output: MerchandisingRuleSchema,
    permissions: ['search_settings:write'],
  });

export const searchMerchandisingRuleActivate = statusAction(
  'activate',
  'Activate a merchandising rule',
  'Makes a draft or paused rule active (live within its schedule). Pins must reference products published in the rule’s channels, else MERCH_RULE_INVALID_TARGET.',
);
export const searchMerchandisingRulePause = statusAction(
  'pause',
  'Pause a merchandising rule',
  'Stops an active rule without archiving it.',
);
export const searchMerchandisingRuleArchive = statusAction(
  'archive',
  'Archive a merchandising rule',
  'Archives a draft, active or paused rule; its name becomes free.',
);
export const searchMerchandisingRuleRestore = statusAction(
  'restore',
  'Restore a merchandising rule',
  'Brings an archived rule back as a draft.',
);

export const searchMerchandisingRuleReorder = registry.define({
  name: 'search_merchandising_rule.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder merchandising rules',
  summary: 'Sets the priority of up to 500 rules at once (lower is evaluated first).',
  input: z.object({
    items: z
      .array(z.object({ id: Reference, priority: z.number().int().min(0).max(10000) }))
      .min(1)
      .max(500),
  }),
  output: z.object({ items: z.array(MerchandisingRuleSchema) }),
  permissions: ['search_settings:write'],
  http: { method: 'POST', path: '/search-merchandising-rule/reorder' },
});

export const searchMerchandisingRuleDuplicate = registry.define({
  name: 'search_merchandising_rule.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a merchandising rule',
  summary: 'Copies a rule as a new draft under another name.',
  input: z.object({ id: Reference, name: z.string().min(1).max(120) }),
  output: MerchandisingRuleSchema,
  permissions: ['search_settings:write'],
});

export const searchMerchandisingRuleDelete = registry.define({
  name: 'search_merchandising_rule.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a merchandising rule',
  summary:
    'Deletes a draft or archived rule; an active or paused rule is STATE_TRANSITION (archive it first).',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['search_settings:write'],
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10)

const TIME = '2026-01-01T00:00:00.000Z';

export const searchSettingsUpdated = eventRegistry.define({
  type: 'search_settings.updated',
  emitterModule: 'F22',
  subjectType: 'search_settings',
  description:
    'Search settings of the environment or a channel changed; `changes` holds each changed section as [old, new].',
  data: z.object({
    channel_id: z.string().nullable(),
    changes: z.record(z.string(), z.tuple([z.unknown(), z.unknown()])),
    reindex_required: z.boolean(),
  }),
  sample: {
    channel_id: null,
    changes: { ranking: [{ popularity_weight: 0.1 }, { popularity_weight: 0.2 }] },
    reindex_required: false,
  },
  requiredPermission: 'search_settings:read',
});

const SAMPLE_SYNONYM = {
  id: 'syn_2KqX7mQ2nWc9RtYb1KzLpE',
  locale: 'bs',
  type: 'equivalent' as const,
  terms: ['bučica', 'teg'],
  input_terms: null,
  synonyms: null,
  is_enabled: true,
  source: 'manual' as const,
  note: null,
  version: 1,
  created_at: TIME,
  updated_at: TIME,
};
const synonymEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F22',
    subjectType: 'search_synonym',
    description,
    data: SearchSynonymSchema,
    sample: SAMPLE_SYNONYM,
    requiredPermission: 'search_settings:read',
  });
export const searchSynonymCreated = synonymEvent(
  'search.synonym.created',
  'A synonym set was created.',
);
export const searchSynonymUpdated = synonymEvent(
  'search.synonym.updated',
  'A synonym set changed.',
);
export const searchSynonymDeleted = synonymEvent(
  'search.synonym.deleted',
  'A synonym set was deleted.',
);
export const searchSynonymBulkImported = eventRegistry.define({
  type: 'search.synonym.bulk_imported',
  emitterModule: 'F22',
  subjectType: 'search_settings',
  description: 'A synonym import finished.',
  data: z.object({
    locale: z.string().nullable(),
    created: z.number().int(),
    updated: z.number().int(),
    failed: z.number().int(),
  }),
  sample: { locale: 'bs', created: 12, updated: 0, failed: 1 },
  requiredPermission: 'search_settings:read',
});

const SAMPLE_SEARCH_REDIRECT = {
  id: 'srd_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Klupe',
  queries: ['klupa'],
  match_type: 'exact' as const,
  channel_ids: [],
  locales: [],
  target_type: 'category' as const,
  target_id: 'cat_2KqX7mQ2nWc9RtYb1KzLpE',
  target_url: null,
  is_enabled: true,
  starts_at: null,
  ends_at: null,
  hit_count: 0,
  last_hit_at: null,
  version: 1,
  created_at: TIME,
  updated_at: TIME,
};
const searchRedirectEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F22',
    subjectType: 'search_redirect',
    description,
    data: SearchRedirectSchema,
    sample: SAMPLE_SEARCH_REDIRECT,
    requiredPermission: 'search_settings:read',
  });
export const searchRedirectCreated = searchRedirectEvent(
  'search.redirect.created',
  'A search redirect was created.',
);
export const searchRedirectUpdated = searchRedirectEvent(
  'search.redirect.updated',
  'A search redirect changed.',
);
export const searchRedirectDeleted = searchRedirectEvent(
  'search.redirect.deleted',
  'A search redirect was deleted.',
);

const SAMPLE_RULE = {
  id: 'smr_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Klupe na vrh',
  description: null,
  status: 'draft' as const,
  live_state: 'off' as const,
  priority: 100,
  trigger_type: 'query' as const,
  query_match: 'exact' as const,
  queries: ['klupa'],
  category_id: null,
  include_subcategories: true,
  collection_id: null,
  brand_id: null,
  channel_ids: [],
  locales: [],
  segment_ids: [],
  starts_at: null,
  ends_at: null,
  actions: { pins: [{ product_id: 'prd_2KqX7mQ2nWc9RtYb1KzLpE', position: 1 }] },
  stop_processing: false,
  last_matched_at: null,
  match_count_30d: 0,
  warnings: [],
  version: 1,
  created_at: TIME,
  updated_at: TIME,
};
const ruleEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F22',
    subjectType: 'search_merchandising_rule',
    description,
    data: MerchandisingRuleSchema,
    sample: SAMPLE_RULE,
    requiredPermission: 'search_settings:read',
  });
export const searchMerchandisingRuleCreated = ruleEvent(
  'search.merchandising_rule.created',
  'A merchandising rule was created.',
);
export const searchMerchandisingRuleUpdated = ruleEvent(
  'search.merchandising_rule.updated',
  'A merchandising rule changed.',
);
export const searchMerchandisingRuleDeleted = ruleEvent(
  'search.merchandising_rule.deleted',
  'A merchandising rule was deleted.',
);
export const searchMerchandisingRuleStatusChanged = eventRegistry.define({
  type: 'search.merchandising_rule.status_changed',
  emitterModule: 'F22',
  subjectType: 'search_merchandising_rule',
  description: 'A merchandising rule was activated, paused, archived or restored.',
  data: MerchandisingRuleSchema.extend({
    from: z.enum(MERCH_RULE_STATUS_VALUES),
    to: z.enum(MERCH_RULE_STATUS_VALUES),
  }),
  sample: {
    ...SAMPLE_RULE,
    status: 'active' as const,
    from: 'draft' as const,
    to: 'active' as const,
  },
  requiredPermission: 'search_settings:read',
});
