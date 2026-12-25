import type { SearchKpis, SearchQueryStat, searchAnalyticsSummary } from '@commerce/contracts';
import { db, sql, type SQL } from '@commerce/db';
import { environmentOf, invalid } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import type { SearchDependencies } from './ports.js';
import { localDateIn } from './query-log.js';
import { storeTimezone } from './storefront-labels.js';
import { channelIds, locales } from './support.js';

// F22 §12.7 search analytics, part 2a of F22.10: the summary over `analytics_daily_search`
// (search source only; the rollup leaves out bots and later pages). Clicks, add-to-cart, orders
// and revenue are 0 until §8.20 attribution, so CTR stays null and the low-CTR list empty.

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 92;
const DEFAULT_LIMIT = 20;
/** §12.7 Low CTR: at least 50 searches and a CTR under 5 %. */
const LOW_CTR_MIN_SEARCHES = 50;
const LOW_CTR_MAX = 0.05;

type Totals = {
  searches: number;
  sessions: number;
  zero: number;
  results: string;
  redirects: number;
  with_click: number;
};

type QueryRow = Totals & { query: string; last_seen: string };

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;

function kpis(row: Totals | undefined): SearchKpis {
  const searches = row?.searches ?? 0;
  return {
    searches,
    unique_sessions: row?.sessions ?? 0,
    zero_result_searches: row?.zero ?? 0,
    zero_result_rate: searches === 0 ? null : (row?.zero ?? 0) / searches,
    avg_results: searches === 0 ? null : Number(row?.results ?? 0) / searches,
    redirects: row?.redirects ?? 0,
    ctr: searches === 0 || !row?.with_click ? null : row.with_click / searches,
  };
}

function stat(row: QueryRow): SearchQueryStat {
  const zeroRate = row.zero / Math.max(row.searches, 1);
  const ctr = row.with_click === 0 ? null : row.with_click / row.searches;
  const actions: SearchQueryStat['suggested_actions'] =
    zeroRate >= 0.5
      ? ['add_synonym', 'add_redirect']
      : ctr !== null && ctr < LOW_CTR_MAX
        ? ['create_rule', 'add_synonym']
        : ['create_rule'];
  return {
    query: row.query,
    searches: row.searches,
    unique_sessions: row.sessions,
    zero_result_searches: row.zero,
    zero_result_rate: zeroRate,
    avg_results: Number(row.results) / Math.max(row.searches, 1),
    ctr,
    last_seen: row.last_seen,
    suggested_actions: actions,
  };
}

export function searchAnalyticsHandlers(deps: SearchDependencies) {
  return {
    summary: (async (input, context) => {
      const environmentId = environmentOf(context).id;
      const today = localDateIn(new Date(), await storeTimezone(environmentId));
      const to = input.to ?? today;
      const from = input.from ?? addDays(to, -((input.days ?? DEFAULT_DAYS) - 1));
      const days = daysBetween(from, to);
      if (days < 1) throw invalid('from', 'after_to');
      if (days > MAX_DAYS) throw invalid('from', 'range_too_large');
      const limit = input.limit ?? DEFAULT_LIMIT;
      const channel =
        input.channel === undefined
          ? null
          : ((await channelIds(deps, environmentId, [input.channel], 'channel'))[0] ?? null);
      const locale = input.locale === undefined ? null : locales([input.locale], 'locale')[0];

      const where = (start: string, end: string): SQL => sql`source = 'search'
        and local_date between ${start}::date and ${end}::date
        and query_normalized <> ''
        ${channel === null ? sql`` : sql`and channel_id = ${channel}::uuid`}
        ${locale === null || locale === undefined ? sql`` : sql`and locale = ${locale}`}`;
      const sums = sql`sum(searches)::int as searches, sum(unique_sessions)::int as sessions,
        sum(zero_result_searches)::int as zero, coalesce(sum(sum_result_count), 0)::text as results,
        sum(redirects)::int as redirects, sum(searches_with_click)::int as with_click`;

      const previousTo = addDays(from, -1);
      const previousFrom = addDays(from, -days);
      const [current, previous] = await Promise.all(
        [where(from, to), where(previousFrom, previousTo)].map(async (filter) => {
          const rows = await db.execute<Totals>(
            sql`select ${sums} from analytics_daily_search where ${filter}`,
          );
          return rows.rows[0];
        }),
      );
      const byQuery = (having: SQL, order: SQL) =>
        db.execute<QueryRow>(sql`
          select query_normalized as query, ${sums}, max(local_date)::text as last_seen
            from analytics_daily_search where ${where(from, to)}
           group by query_normalized
          having ${having}
           order by ${order}, query_normalized
           limit ${limit}`);
      const [top, zero, lowCtr] = await Promise.all([
        byQuery(sql`true`, sql`sum(searches) desc`),
        byQuery(sql`sum(zero_result_searches) > 0`, sql`sum(zero_result_searches) desc`),
        byQuery(
          sql`sum(searches) >= ${LOW_CTR_MIN_SEARCHES} and sum(searches_with_click) > 0
            and sum(searches_with_click)::numeric / sum(searches) < ${LOW_CTR_MAX}`,
          sql`sum(searches) desc`,
        ),
      ]);
      return {
        from,
        to,
        totals: kpis(current),
        previous: kpis(previous),
        top_queries: top.rows.map(stat),
        zero_result_queries: zero.rows.map(stat),
        low_ctr_queries: lowCtr.rows.map(stat),
      };
    }) satisfies OperationHandler<typeof searchAnalyticsSummary>,
  };
}
