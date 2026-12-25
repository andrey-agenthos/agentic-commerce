// F22 §12.7 search analytics (slice F22.10, part 2a): the summary behind the Search analytics page
// and the MCP tool `search_analytics_summary` (§9.3), read from `analytics_daily_search`.
// Handlers: apps/api/src/search/analytics.handlers.ts.
import { z } from 'zod';
import { registry } from './registry.js';

const LocalDate = z.iso.date();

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
    from: LocalDate.optional(),
    to: LocalDate.optional(),
    /** Without `from`: the last `days` days up to `to` (default 30). */
    days: z.number().int().min(1).max(92).optional(),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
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
