// F22 §12.7 search analytics (slice F22.10, part 2a): the summary behind the Search analytics page
// and the MCP tool `search_analytics_summary` (§9.3), read from `analytics_daily_search`.
// Handlers: apps/api/src/search/analytics.handlers.ts.
import { z } from 'zod';
import { registry } from './registry.js';

const LocalDate = z.iso.date();
/** The range and filters every search analytics operation takes. */
const RangeShape = {
  from: LocalDate.optional(),
  to: LocalDate.optional(),
  /** Without `from`: the last `days` days up to `to` (default 30). */
  days: z.number().int().min(1).max(92).optional(),
  channel: z.string().min(1).max(100).optional(),
  locale: z.string().min(2).max(35).optional(),
};

const SearchKpisSchema = z.object({
  searches: z.number().int(),
  /** Sum of the daily unique sessions (a session searching on two days counts twice). */
  unique_sessions: z.number().int(),
  zero_result_searches: z.number().int(),
  /** Share of searches with no result before the §8.7 fallbacks; null without searches. */
  zero_result_rate: z.number().nullable(),
  /** Average result count per search; null without searches. */
  avg_results: z.number().nullable(),
  redirects: z.number().int(),
  /** Click-through rate; null until click attribution (§8.20) records clicks. */
  ctr: z.number().nullable(),
});
export type SearchKpis = z.infer<typeof SearchKpisSchema>;

export const SearchQueryStatSchema = z.object({
  query: z.string(),
  searches: z.number().int(),
  unique_sessions: z.number().int(),
  zero_result_searches: z.number().int(),
  zero_result_rate: z.number(),
  avg_results: z.number(),
  ctr: z.number().nullable(),
  /** The last day (store time) the query was searched in the range. */
  last_seen: LocalDate,
  /** What the page and agents may offer; data only (§9.3). */
  suggested_actions: z.array(z.enum(['add_synonym', 'add_redirect', 'create_rule'])),
});
export type SearchQueryStat = z.infer<typeof SearchQueryStatSchema>;

export const searchAnalyticsSummary = registry.define({
  name: 'search_analytics.summary',
  surface: 'admin',
  kind: 'read_action',
  title: 'Summarize search analytics',
  summary:
    'Searches of a date range (store-local days, at most 92; without `from` the last `days`, default 30, up to `to`, default today): totals with the same-length previous period, top queries, zero-result queries and low-CTR queries (CTR under 5 % with at least 50 searches; empty until click attribution), each with suggested actions as data. Bot traffic and later result pages are not counted. Filter by channel and locale.',
  input: z.object({
    ...RangeShape,
    limit: z.number().int().min(1).max(100).optional(),
  }),
  output: z.object({
    from: LocalDate,
    to: LocalDate,
    totals: SearchKpisSchema,
    previous: SearchKpisSchema,
    top_queries: z.array(SearchQueryStatSchema),
    zero_result_queries: z.array(SearchQueryStatSchema),
    low_ctr_queries: z.array(SearchQueryStatSchema),
  }),
  permissions: ['analytics:read'],
  http: { method: 'POST', path: '/search-analytics/summary' },
});

export const SearchFilterUseSchema = z.object({
  /** The facet key, or a built-in filter (`brand_ids`, `purchasable_only`…). */
  key: z.string(),
  searches: z.number().int(),
});

export const searchAnalyticsQuery = registry.define({
  name: 'search_analytics.query',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the search analytics of one query',
  summary:
    'One normalized query in a date range (as `search_analytics.summary` takes it): its totals, searches per day, the filters shoppers used with it, the merchandising rules applied, and the queries it was corrected to. Bot traffic and later result pages are not counted.',
  input: z.object({ query: z.string().trim().min(1).max(200), ...RangeShape }),
  output: z.object({
    query: z.string(),
    from: LocalDate,
    to: LocalDate,
    totals: SearchKpisSchema,
    /** Every day of the range, days without searches included. */
    days: z.array(
      z.object({
        date: LocalDate,
        searches: z.number().int(),
        zero_result_searches: z.number().int(),
      }),
    ),
    filters: z.array(SearchFilterUseSchema),
    rules: z.array(
      z.object({
        id: z.string(),
        /** Null when the rule was deleted. */
        name: z.string().nullable(),
        searches: z.number().int(),
      }),
    ),
    corrected_to: z.array(z.object({ query: z.string(), searches: z.number().int() })),
  }),
  permissions: ['analytics:read'],
  http: { method: 'POST', path: '/search-analytics/query' },
});
export type SearchAnalyticsQuery = z.infer<typeof searchAnalyticsQuery.output>;

const BrowseContextShape = {
  type: z.enum(['category', 'collection', 'brand', 'all']),
  /** Null for `all` (the whole channel). */
  id: z.string().nullable(),
  /** Null for `all`, and when the category, collection or brand no longer exists or is hidden. */
  name: z.string().nullable(),
};

export const searchAnalyticsBrowse = registry.define({
  name: 'search_analytics.browse',
  surface: 'admin',
  kind: 'read_action',
  title: 'Summarize browse analytics',
  summary:
    'Category, collection and brand listings of a date range (as `search_analytics.summary` takes it): how often each was opened, how often with filters, the filters used most, and the filter combinations that found nothing. Counted from logged listings: `sample_rate` is the share the search settings log. Bot traffic and later pages are not counted.',
  input: z.object({ ...RangeShape, limit: z.number().int().min(1).max(100).optional() }),
  output: z.object({
    from: LocalDate,
    to: LocalDate,
    /** `query_log.browse_sample_rate`, 0 when browse logging is off. */
    sample_rate: z.number(),
    contexts: z.array(
      z.object({
        ...BrowseContextShape,
        views: z.number().int(),
        filtered_views: z.number().int(),
        zero_result_views: z.number().int(),
        /** At most 5, the most used first. */
        top_filters: z.array(SearchFilterUseSchema),
      }),
    ),
    zero_result_filters: z.array(
      z.object({
        ...BrowseContextShape,
        filters: z.array(z.object({ key: z.string(), values: z.array(z.string()) })),
        views: z.number().int(),
        last_seen: LocalDate,
      }),
    ),
  }),
  permissions: ['analytics:read'],
  http: { method: 'POST', path: '/search-analytics/browse' },
});
export type SearchAnalyticsBrowse = z.infer<typeof searchAnalyticsBrowse.output>;
