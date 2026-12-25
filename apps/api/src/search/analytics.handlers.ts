import {
  encodePublicId,
  type SearchKpis,
  type SearchQueryStat,
  type searchAnalyticsBrowse,
  type searchAnalyticsQuery,
  type searchAnalyticsSummary,
} from '@commerce/contracts';
import { db, sql, type SQL } from '@commerce/db';
import { environmentOf, invalid } from '../attributes/support.js';
import { DbEnvironmentLocales } from '../channels/db-ports.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { effectiveSearchSettings } from './index-builder.js';
import { rawOf } from './merchandising.js';
import type { SearchDependencies } from './ports.js';
import { localDateIn } from './query-log.js';
import { databaseFacetLabels, storeTimezone } from './storefront-labels.js';
import { channelIds, locales } from './support.js';

// F22 §12.7 search analytics (F22.10): the summary over `analytics_daily_search` (search source
// only; the rollup leaves out bots and later pages), one query and the browse listings with their
// filters and rules, which only the query log has. Clicks, add-to-cart, orders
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

const SUMS = sql`sum(searches)::int as searches, sum(unique_sessions)::int as sessions,
  sum(zero_result_searches)::int as zero, coalesce(sum(sum_result_count), 0)::text as results,
  sum(redirects)::int as redirects, sum(searches_with_click)::int as with_click`;

type RangeInput = {
  from?: string | undefined;
  to?: string | undefined;
  days?: number | undefined;
  channel?: string | undefined;
  locale?: string | undefined;
};

/** The labelled contexts and filter values of a browse row. */
const CONTEXT_PREFIX = { category: 'cat', collection: 'col', brand: 'brd' } as const;
const TOP_FILTERS = 5;

type BrowseType = 'category' | 'collection' | 'brand' | 'all';
type ContextRow = { type: BrowseType; id: string | null };

/** One filter's value as texts: a list, the bounds of a range ("20–", "–50"), or "true". */
function filterValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'object' && value !== null) {
    const { min, max } = value as { min?: unknown; max?: unknown };
    const text = (bound: unknown) =>
      typeof bound === 'string' || typeof bound === 'number' ? String(bound) : '';
    return [`${text(min)}–${text(max)}`];
  }
  return [String(value)];
}

/** The names behind contexts and filter values (public ids), from the modules that own them. */
async function namesOf(publicIds: readonly string[], locale: string): Promise<Map<string, string>> {
  const raw = (prefix: string) =>
    publicIds.flatMap((id) => (id.startsWith(`${prefix}_`) ? (rawOf(prefix, id) ?? []) : []));
  const labels = databaseFacetLabels;
  const [categories, collections, brands, tags, values] = await Promise.all([
    labels.categories(raw('cat'), locale),
    labels.collections(raw('col'), locale),
    labels.brands(raw('brd'), locale),
    labels.tags(raw('tag')),
    labels.values(raw('atv'), locale),
  ]);
  return new Map([
    ...[...categories].map(([id, node]) => [encodePublicId('cat', id), node.name] as const),
    ...[...collections].map(([id, name]) => [encodePublicId('col', id), name] as const),
    ...[...brands].map(([id, name]) => [encodePublicId('brd', id), name] as const),
    ...[...tags].map(([id, name]) => [encodePublicId('tag', id), name] as const),
    ...[...values].map(([id, value]) => [encodePublicId('atv', id), value.label] as const),
  ]);
}

export function searchAnalyticsHandlers(deps: SearchDependencies) {
  /** The store-local range (§12.7, at most 92 days) and the channel and locale condition. */
  async function rangeOf(environmentId: string, input: RangeInput) {
    const today = localDateIn(new Date(), await storeTimezone(environmentId));
    const to = input.to ?? today;
    const from = input.from ?? addDays(to, -((input.days ?? DEFAULT_DAYS) - 1));
    const days = daysBetween(from, to);
    if (days < 1) throw invalid('from', 'after_to');
    if (days > MAX_DAYS) throw invalid('from', 'range_too_large');
    const channel =
      input.channel === undefined
        ? null
        : ((await channelIds(deps, environmentId, [input.channel], 'channel'))[0] ?? null);
    const locale =
      input.locale === undefined ? null : (locales([input.locale], 'locale')[0] ?? null);
    const scoped: SQL = sql`${channel === null ? sql`` : sql`and channel_id = ${channel}::uuid`}
      ${locale === null ? sql`` : sql`and locale = ${locale}`}`;
    return { from, to, days, channel, locale, scoped };
  }
  /** Log rows of the range that count: first pages, no bots (as the daily rollup). */
  const logged = (range: { from: string; to: string; scoped: SQL }) => sql`
    local_date between ${range.from}::date and ${range.to}::date and not is_bot and page = 1
    ${range.scoped}`;

  return {
    summary: (async (input, context) => {
      const range = await rangeOf(environmentOf(context).id, input);
      const { from, to, days } = range;
      const limit = input.limit ?? DEFAULT_LIMIT;

      const where = (start: string, end: string): SQL => sql`source = 'search'
        and local_date between ${start}::date and ${end}::date
        and query_normalized <> ''
        ${range.scoped}`;
      const previousTo = addDays(from, -1);
      const previousFrom = addDays(from, -days);
      const [current, previous] = await Promise.all(
        [where(from, to), where(previousFrom, previousTo)].map(async (filter) => {
          const rows = await db.execute<Totals>(
            sql`select ${SUMS} from analytics_daily_search where ${filter}`,
          );
          return rows.rows[0];
        }),
      );
      const byQuery = (having: SQL, order: SQL) =>
        db.execute<QueryRow>(sql`
          select query_normalized as query, ${SUMS}, max(local_date)::text as last_seen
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

    query: (async (input, context) => {
      const range = await rangeOf(environmentOf(context).id, input);
      const query = input.query.toLowerCase();
      // One after another: the request runs in one database transaction.
      const daily = sql`source = 'search' and query_normalized = ${query}
        and local_date between ${range.from}::date and ${range.to}::date ${range.scoped}`;
      const totals = await db.execute<Totals>(
        sql`select ${SUMS} from analytics_daily_search where ${daily}`,
      );
      const days = await db.execute<{ date: string; searches: number; zero: number }>(sql`
        select local_date::text as date, sum(searches)::int as searches,
          sum(zero_result_searches)::int as zero
          from analytics_daily_search where ${daily} group by local_date`);
      const rows = sql`search_query_log where ${logged(range)} and source = 'search'
        and left(query_normalized, 200) = ${query}`;
      const filters = await db.execute<{ key: string; searches: number }>(sql`
        select f.key, count(*)::int as searches
          from (select filters from ${rows}) l, lateral jsonb_object_keys(l.filters) as f(key)
         group by f.key order by count(*) desc, f.key limit 20`);
      const rules = await db.execute<{ id: string; name: string | null; searches: number }>(sql`
        select a.id, r.name, count(*)::int as searches
          from (select applied_rule_ids from ${rows}) l
          cross join lateral unnest(l.applied_rule_ids) as a(id)
          left join search_merchandising_rule r on r.id = a.id
         group by a.id, r.name order by count(*) desc, a.id limit 20`);
      const corrected = await db.execute<{ query: string; searches: number }>(sql`
        select corrected_query as query, count(*)::int as searches
          from ${rows} and corrected_query is not null
         group by corrected_query order by count(*) desc, corrected_query limit 5`);
      const byDate = new Map(days.rows.map((row) => [row.date, row]));
      return {
        query,
        from: range.from,
        to: range.to,
        totals: kpis(totals.rows[0]),
        days: Array.from({ length: range.days }, (_, index) => {
          const date = addDays(range.from, index);
          const row = byDate.get(date);
          return { date, searches: row?.searches ?? 0, zero_result_searches: row?.zero ?? 0 };
        }),
        filters: filters.rows,
        rules: rules.rows.map((row) => ({ ...row, id: encodePublicId('smr', row.id) })),
        corrected_to: corrected.rows,
      };
    }) satisfies OperationHandler<typeof searchAnalyticsQuery>,

    browse: (async (input, context) => {
      const environment = environmentOf(context);
      const range = await rangeOf(environment.id, input);
      const limit = input.limit ?? DEFAULT_LIMIT;
      const settings = (await effectiveSearchSettings(range.channel)).query_log;
      // One after another: the request runs in one database transaction.
      const views = sql`(select
          case when context_type = 'none' then 'all' else context_type end as type,
          context_id as id, filters, filters <> '{}'::jsonb as filtered, is_zero_result, local_date
        from search_query_log where ${logged(range)} and source = 'browse') l`;
      const contexts = await db.execute<
        ContextRow & { views: number; filtered: number; zero: number }
      >(sql`
        select type, id, count(*)::int as views, count(*) filter (where filtered)::int as filtered,
          count(*) filter (where is_zero_result)::int as zero
          from ${views} group by type, id order by count(*) desc, type, id limit ${limit}`);
      const used = await db.execute<ContextRow & { key: string; searches: number }>(sql`
        select type, id, key, searches from (
          select l.type, l.id, f.key, count(*)::int as searches,
            row_number() over (partition by l.type, l.id order by count(*) desc, f.key) as rank
            from ${views}, lateral jsonb_object_keys(l.filters) as f(key)
           group by l.type, l.id, f.key) ranked
         where rank <= ${TOP_FILTERS} order by rank`);
      const zero = await db.execute<
        ContextRow & { filters: Record<string, unknown>; views: number; last_seen: string }
      >(sql`
        select type, id, filters, count(*)::int as views, max(local_date)::text as last_seen
          from ${views} where filtered and is_zero_result
         group by type, id, filters
         order by count(*) desc, max(local_date) desc, type, id limit ${limit}`);

      const idOf = (row: ContextRow) =>
        row.type === 'all' || row.id === null
          ? null
          : encodePublicId(CONTEXT_PREFIX[row.type], row.id);
      const zeroRows = zero.rows.map((row) => ({
        ...row,
        entries: Object.entries(row.filters).map(([key, value]) => ({
          key,
          values: filterValues(value),
        })),
      }));
      const names = await namesOf(
        [
          ...[...contexts.rows, ...zero.rows].flatMap((row) => idOf(row) ?? []),
          ...zeroRows.flatMap((row) => row.entries.flatMap((entry) => entry.values)),
        ],
        range.locale ?? (await new DbEnvironmentLocales().defaultLocale()) ?? 'en',
      );
      const contextOf = (row: ContextRow) => {
        const id = idOf(row);
        return { type: row.type, id, name: id === null ? null : (names.get(id) ?? null) };
      };
      return {
        from: range.from,
        to: range.to,
        sample_rate: settings.log_browse ? settings.browse_sample_rate : 0,
        contexts: contexts.rows.map((row) => ({
          ...contextOf(row),
          views: row.views,
          filtered_views: row.filtered,
          zero_result_views: row.zero,
          top_filters: used.rows
            .filter((entry) => entry.type === row.type && entry.id === row.id)
            .map(({ key, searches }) => ({ key, searches })),
        })),
        zero_result_filters: zeroRows.map((row) => ({
          ...contextOf(row),
          filters: row.entries.map(({ key, values }) => ({
            key,
            values: values.map((value) => names.get(value) ?? value),
          })),
          views: row.views,
          last_seen: row.last_seen,
        })),
      };
    }) satisfies OperationHandler<typeof searchAnalyticsBrowse>,
  };
}
