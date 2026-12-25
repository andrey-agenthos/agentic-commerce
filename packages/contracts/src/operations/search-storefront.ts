// F22 §9.1.4 `search.suggest`, the database fallback slice B1A.10 builds ahead of the F22 index:
// categories, brands and products for a typed prefix, and popular queries from the F22.10 query
// log. Redirect links (F22.1) are empty until that slice. Handlers: apps/api/src/search/suggest.ts.
import { z } from 'zod';
import {
  MERCH_RULE_TRIGGER_VALUES,
  MerchActionsSchema,
  MerchRuleWritableShape,
  SEARCH_SORT_VALUES,
} from './search-settings.js';
import { StorefrontImageSchema, StorefrontProductSummarySchema } from './storefront-product.js';
import { registry } from './registry.js';

const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };
export const SUGGEST_SECTIONS = ['queries', 'categories', 'brands', 'products', 'links'] as const;
const Limit = z.coerce.number().int().min(0).max(10);
export const SuggestLimitsSchema = z
  .object({
    queries: Limit.optional(),
    categories: Limit.optional(),
    brands: Limit.optional(),
    products: Limit.optional(),
    links: Limit.optional(),
  })
  .strict();

export const SearchSuggestOutputSchema = z.object({
  q: z.string(),
  queries: z.array(
    z.object({ text: z.string(), highlight: z.string(), count_30d: z.number().int() }),
  ),
  categories: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      url_path: z.string(),
      path: z.array(z.string()),
      product_count: z.number().int(),
    }),
  ),
  brands: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() })),
  products: z.array(StorefrontProductSummarySchema),
  links: z.array(z.object({ label: z.string(), url: z.string() })),
  partial: z.boolean(),
  took_ms: z.number().int(),
});
export type SearchSuggestOutput = z.infer<typeof SearchSuggestOutputSchema>;

export const searchSuggest = registry.define({
  name: 'search.suggest',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Suggest as the shopper types',
  summary:
    'Categories, brands and products for a typed prefix `q` (accents and case ignored, typos tolerated for products). `sections` picks a subset, `limits` caps each (at most 10; defaults: categories 3, brands 3, products 6). `queries` are popular searches of the last 30 days (at least `min_query_frequency_30d` searches from 3 sessions, with results, not blocklisted, no personal data) starting a word with `q`; default limit: `suggestions.limits.queries` of the channel. Links are empty until redirects exist. Keystrokes are not logged.',
  input: z.object({
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
    q: z.string().trim().min(1).max(100),
    sections: z
      .union([z.array(z.enum(SUGGEST_SECTIONS)), z.string().max(200)])
      .describe('A list, or comma-separated in a GET query.')
      .optional(),
    /** An object, or JSON text in a GET query. */
    limits: z.union([SuggestLimitsSchema, z.string().max(500)]).optional(),
  }),
  output: SearchSuggestOutputSchema,
  http: { method: 'GET', path: '/search/suggest' },
  channelScoped: true,
  ...STOREFRONT,
});

// F22 §9.1.1 `products.search` and §9.1.2 `products.list` (slice F22.5): the storefront query
// over the channel's live search index. Handlers: apps/api/src/search/storefront-search.ts.

const Money = z.object({ amount: z.string(), currency: z.string() });
const MoneyRange = z.object({ min: Money.nullable(), max: Money.nullable() });

export const SearchHitSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  brand: z.object({ id: z.string(), name: z.string(), slug: z.string() }).nullable(),
  primary_category: z.object({ id: z.string(), name: z.string(), slug: z.string() }).nullable(),
  thumbnail: StorefrontImageSchema.nullable(),
  price: MoneyRange,
  discounted_price: MoneyRange,
  compare_at_min: Money.nullable(),
  on_sale: z.boolean(),
  availability: z.enum(['in_stock', 'low_stock', 'out_of_stock', 'preorder', 'backorder']),
  rating: z.object({ average: z.number().nullable(), count: z.number().int() }),
  matched_variants: z.array(
    z.object({
      id: z.string(),
      sku: z.string().nullable(),
      name: z.string().nullable(),
      price: Money.nullable(),
      availability: z.string(),
    }),
  ),
  position: z.number().int(),
  match_type: z.enum(['text', 'exact_identifier', 'pinned', 'browse']),
  pinned: z.boolean(),
  highlights: z.record(z.string(), z.string()),
});
export type SearchHit = z.infer<typeof SearchHitSchema>;

export const SearchFacetSchema = z.object({
  key: z.string(),
  type: z.enum(['term', 'range', 'boolean']),
  /** The settings' label, else the attribute's name; null: the storefront labels it by `key`. */
  label: z.string().nullable(),
  display: z.string().nullable(),
  multi_select: z.boolean(),
  /** An attribute facet's attribute slug (as `storefront_product.facets` names it), else null. */
  attribute_slug: z.string().nullable(),
  values: z
    .array(
      z.object({
        value: z.string(),
        /** An attribute value's slug (a filter takes it instead of `value`), else null. */
        slug: z.string().nullable(),
        label: z.string(),
        count: z.number().int(),
        selected: z.boolean(),
        swatch: z.string().nullable(),
        /** Hierarchical category facet only: the listed parent category (null at the top level). */
        parent: z.string().nullable().optional(),
        /** Hierarchical category facet only: the level in the listed tree, 0 at the top. */
        depth: z.number().int().optional(),
      }),
    )
    .optional(),
  stats: z.object({ min: z.string().nullable(), max: z.string().nullable() }).optional(),
  buckets: z
    .array(
      z.object({ from: z.string().nullable(), to: z.string().nullable(), count: z.number().int() }),
    )
    .optional(),
  /** Range: the selected bounds; boolean: whether the filter is on. */
  selected: z
    .union([z.boolean(), z.object({ min: z.string().nullable(), max: z.string().nullable() })])
    .optional(),
  count_true: z.number().int().optional(),
  approximate: z.boolean(),
});

const SearchResultsShape = {
  query_id: z.string(),
  index_version: z.number().int().nullable(),
  redirect: z
    .object({ url: z.string(), target_type: z.string(), target_id: z.string().nullable() })
    .nullable(),
  total: z.number().int(),
  page: z.number().int(),
  per_page: z.number().int(),
  pages: z.number().int(),
  next_cursor: z.string().nullable(),
  hits: z.array(SearchHitSchema),
  facets: z.array(SearchFacetSchema),
  active_filters: z.array(
    z.object({ key: z.string(), values: z.array(z.string()), label: z.string() }),
  ),
  sort: z.object({ applied: z.string(), options: z.array(z.string()) }),
  banners: z.array(
    z.object({ key: z.string(), position: z.string(), data: z.record(z.string(), z.unknown()) }),
  ),
  /** §8.7: with zero results, a list to show instead: the best sellers or a category's products. */
  fallback: z
    .object({
      type: z.enum(['popular_in_channel', 'suggested_category']),
      /** With `suggested_category`: the category the products are of. */
      category: z.object({ id: z.string(), name: z.string(), slug: z.string() }).optional(),
      items: z.array(SearchHitSchema),
    })
    .nullable(),
  flags: z.object({
    locale_fallback: z.boolean(),
    variant_match_approximate: z.boolean(),
    degraded: z.boolean(),
    personalized: z.boolean(),
  }),
  took_ms: z.number().int(),
};

const SearchInputShape = {
  channel: z.string().min(1).max(100).optional(),
  locale: z.string().min(2).max(35).optional(),
  /** `{ "<facet_key>": [values] | {min,max} | true }` plus built-ins; JSON text in a GET query. */
  filters: z.union([z.record(z.string(), z.unknown()), z.string().max(8192)]).optional(),
  facets: z
    .union([z.array(z.string().min(1).max(40)).max(50), z.string().max(2000)])
    .describe('Facet keys to compute (a list, or comma-separated); empty: none.')
    .optional(),
  sort: z.enum(SEARCH_SORT_VALUES).optional(),
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  after: z.string().min(1).max(500).optional(),
  include_variants: z.enum(['none', 'matching', 'all']).optional(),
  /** F22.10: the storefront's visitor id, sent only with analytics consent (query log session). */
  visitor_id: z.string().min(1).max(100).optional(),
};

export const SearchResultsSchema = z.object({
  ...SearchResultsShape,
  query: z.object({
    raw: z.string(),
    normalized: z.string(),
    corrected: z.string().nullable(),
    did_you_mean: z.string().nullable(),
    query_truncated: z.boolean(),
  }),
});
export type SearchResults = z.infer<typeof SearchResultsSchema>;

export const productsSearch = registry.define({
  name: 'products.search',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Search products',
  summary:
    'Full-text product search in a channel: typo tolerant, synonyms and stop words of the channel settings, exact SKU/GTIN/MPN match first, facets with disjunctive counts, sorts, pinned and boosted products of the merchandising rules, and search redirects (then `redirect` and no hits). Empty `q` browses with the browse default sort. Pages: `page` × `per_page` within the result window, or the `after` cursor.',
  input: z.object({ ...SearchInputShape, q: z.string().max(2000).optional() }),
  output: SearchResultsSchema,
  http: { method: 'GET', path: '/search/products' },
  channelScoped: true,
  ...STOREFRONT,
});

export const productsFacets = registry.define({
  name: 'products.facets',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Product facets',
  summary:
    'The facets of a search (`q`) or of a browse context (`category`, `collection`, `brand`, or the whole channel), with the same filters and disjunctive counts as `products.search` / `products.list`, without hits: `{ total, facets, active_filters }`, for filter drawers. No search redirect and no zero-result handling; not logged. Without a live index a browse answers no facets.',
  input: z.object({
    channel: SearchInputShape.channel,
    locale: SearchInputShape.locale,
    filters: SearchInputShape.filters,
    facets: SearchInputShape.facets,
    q: z.string().max(2000).optional(),
    category: z.string().min(1).max(300).optional(),
    collection: z.string().min(1).max(300).optional(),
    brand: z.string().min(1).max(300).optional(),
    include_subcategories: z
      .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
      .optional(),
  }),
  output: z.object({
    total: SearchResultsShape.total,
    facets: SearchResultsShape.facets,
    active_filters: SearchResultsShape.active_filters,
  }),
  http: { method: 'GET', path: '/search/facets' },
  channelScoped: true,
  ...STOREFRONT,
});

export const BrowseResultsSchema = z.object({
  ...SearchResultsShape,
  context: z.object({
    type: z.enum(['category', 'collection', 'brand', 'all']),
    id: z.string().nullable(),
    name: z.string().nullable(),
    slug: z.string().nullable(),
    breadcrumbs: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() })),
  }),
});
export type BrowseResults = z.infer<typeof BrowseResultsSchema>;

export const productsList = registry.define({
  name: 'products.list',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Browse products',
  summary:
    'The products of a category (with its subcategories unless `include_subcategories` is false), a collection, a brand or the whole channel, from the search index: the same filters, facets, sorts and pages as `products.search`, merchandising rules of the context, and the browse default sort (`featured`: collection order, else relevance). When the search engine is down, a database listing without facets answers with `flags.degraded`.',
  input: z.object({
    ...SearchInputShape,
    category: z.string().min(1).max(300).optional(),
    collection: z.string().min(1).max(300).optional(),
    brand: z.string().min(1).max(300).optional(),
    include_subcategories: z
      .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
      .optional(),
  }),
  output: BrowseResultsSchema,
  http: { method: 'GET', path: '/search/browse' },
  channelScoped: true,
  ...STOREFRONT,
});

// F22 §9.2.1 `search.preview` (slice F22.7): the storefront search or browse as a channel, locale,
// customer or segments would see it, at a chosen time, optionally with an unsaved rule, and with
// the §8.4 score of each hit. Admin only; read-only (no rule or redirect counters move).

export const SearchHitExplainSchema = z.object({
  /** The engine's text score (1 in browse). */
  text_score: z.number(),
  /** `text_score` / the highest text score of the result. */
  text_norm: z.number(),
  /** Π matching boost and bury factors, clamped to [0.01, 10]; 1 under non-relevance sorts. */
  merch_mult: z.number(),
  /** Personalization (0 until personalization exists). */
  personal: z.number(),
  /** `out_of_stock_factor` for a demoted out-of-stock product, else 1. */
  avail_mult: z.number(),
  popularity: z.number(),
  /** The engine's ranking score. */
  final_score: z.number(),
  applied_rules: z.array(
    z.object({
      /** Null for an unsaved draft rule without an id. */
      rule_id: z.string().nullable(),
      name: z.string(),
      draft: z.boolean(),
      action: z.enum(['pin', 'boost', 'bury']),
      factor: z.number().nullable(),
    }),
  ),
  /** Searchable fields whose text matches the query. */
  matched_fields: z.array(z.string()),
});

export const SearchPreviewHitSchema = SearchHitSchema.extend({
  explain: SearchHitExplainSchema.nullable(),
});

const PreviewContext = BrowseResultsSchema.shape.context;

export const SearchPreviewOutputSchema = z.object({
  ...SearchResultsShape,
  hits: z.array(SearchPreviewHitSchema),
  /** Null for a browse preview. */
  query: SearchResultsSchema.shape.query.nullable(),
  /** Null for a search preview. */
  context: PreviewContext.nullable(),
  /** The moment the rules were evaluated at. */
  at: z.iso.datetime(),
  /** The rules that applied, in evaluation order (BR-F22-016). */
  rules: z.array(
    z.object({
      rule_id: z.string().nullable(),
      name: z.string(),
      draft: z.boolean(),
      trigger_type: z.enum(MERCH_RULE_TRIGGER_VALUES),
    }),
  ),
});
export type SearchPreviewOutput = z.infer<typeof SearchPreviewOutputSchema>;

/** An unsaved rule (S-11) under preview; with `id` it stands in for that saved rule. */
export const SearchPreviewDraftRuleSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  name: z.string().min(1).max(120).optional(),
  trigger_type: z.enum(MERCH_RULE_TRIGGER_VALUES),
  actions: MerchActionsSchema,
  ...MerchRuleWritableShape,
});
export type SearchPreviewDraftRule = z.infer<typeof SearchPreviewDraftRuleSchema>;

export const searchPreview = registry.define({
  name: 'search.preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview a search or listing',
  summary:
    'Runs `products.search` (`q`) or `products.list` (`category`, `collection`, `brand`, or none) as the storefront would answer it in `as_channel` / `as_locale`, for a customer (`as_customer_id`) or segments (`as_segment_ids`), at a moment `at` (default now: scheduled rules apply when live then), with an unsaved `draft_rule` (an S-11 rule; with `id` it replaces that saved rule). Each hit explains its score (`explain`: text score, merch multiplier, availability, popularity, final score, the rules that pinned, boosted or buried it, matched fields). Read-only: no counters move.',
  input: z.object({
    filters: SearchInputShape.filters,
    facets: SearchInputShape.facets,
    sort: SearchInputShape.sort,
    page: SearchInputShape.page,
    per_page: SearchInputShape.per_page,
    after: SearchInputShape.after,
    include_variants: SearchInputShape.include_variants,
    q: z.string().max(2000).optional(),
    category: z.string().min(1).max(300).optional(),
    collection: z.string().min(1).max(300).optional(),
    brand: z.string().min(1).max(300).optional(),
    include_subcategories: z.boolean().optional(),
    as_channel: z.string().min(1).max(100).optional(),
    as_locale: z.string().min(2).max(35).optional(),
    as_customer_id: z.string().min(1).max(100).optional(),
    as_segment_ids: z.array(z.string().min(1).max(100)).max(50).optional(),
    at: z.iso.datetime().optional(),
    draft_rule: SearchPreviewDraftRuleSchema.optional(),
    explain: z.boolean().optional(),
  }),
  output: SearchPreviewOutputSchema,
  permissions: ['search_settings:read'],
});
