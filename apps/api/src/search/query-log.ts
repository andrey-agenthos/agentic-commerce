import { isIP } from 'node:net';
import {
  afterCommit,
  currentScope,
  db,
  runCrossEnv,
  runInScope,
  schema,
  sql,
  type Scope,
} from '@commerce/db';
import { effectiveSearchSettings } from './index-builder.js';
import { fold as foldText } from './engine/analyzers.js';

// F22.10 part 1: the search query log (§5.1.5), its daily rollup (§5.2.8) and the popular queries
// of `search.suggest` (§8.8, BR-F22-028). Rows are written after the answer, outside the request's
// transaction, from a bounded queue: a write never fails or delays a search (BR-F22-026).

/** Rows waiting to be written; past this a row is dropped and counted (BR-F22-026). */
export const QUERY_LOG_MAX_QUEUE = 1000;
/** BR-F22-028: a popular query comes from at least this many sessions. */
export const POPULAR_MIN_SESSIONS = 3;
/** §8.8: popular queries per channel and locale are held this long in memory. */
const POPULAR_TTL_MS = 10 * 60 * 1000;
/** The popular queries kept per channel and locale before the prefix match. */
const POPULAR_KEEP = 500;
const TIMEZONE_TTL_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Lower case without accents (§8.2 folding). */
const fold = (text: string) => foldText(text).toLowerCase();
/** `analytics_daily_search.query_normalized` is at most this long. */
const ROLLUP_QUERY_LENGTH = 200;

const EMAIL = /[^\s@]+@([^\s@]+\.[^\s@]+)/g;
const LONG_NUMBER = /\d{12,}/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/;

/** E-10: emails become `***@domain`, runs of 12+ digits `#…#`. */
export function maskQuery(text: string): string {
  return text.replace(EMAIL, '***@$1').replace(LONG_NUMBER, '#…#');
}

/** BR-F22-028's PII guard: an email, a phone number or a 12+-digit run. */
export function hasPersonalData(text: string): boolean {
  return /[^\s@]+@[^\s@]+/.test(text) || /\d{12,}/.test(text) || PHONE.test(text);
}

/** §5.1.5 `ip_truncated`: IPv4 to /24, IPv6 to /48; anything else null. */
export function truncateIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const mapped = ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  const kind = isIP(mapped);
  if (kind === 4) {
    const parts = mapped.split('.');
    return `${parts.slice(0, 3).join('.')}.0/24`;
  }
  if (kind === 6) {
    const [head = '', tail] = mapped.split('::');
    const left = head === '' ? [] : head.split(':');
    const right = tail === undefined || tail === '' ? [] : tail.split(':');
    const groups = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return null;
}

const BOT =
  /bot\b|bot\/|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|headless|lighthouse|pingdom|uptime|curl\/|wget\/|python-requests|scrapy|httpclient|okhttp/i;

/** BR-F22-027: a user agent on the bot list. */
export function isBotAgent(userAgent: string | null | undefined): boolean {
  return userAgent !== null && userAgent !== undefined && BOT.test(userAgent);
}

/** §5.1.5 `user_agent_family`: the browser's name only, never the full string. */
export function userAgentFamily(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const mobile = /Mobile|Android|iPhone|iPad/.test(userAgent);
  const family = /Edg\//.test(userAgent)
    ? 'Edge'
    : /OPR\/|Opera/.test(userAgent)
      ? 'Opera'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Chrome\/|CriOS\//.test(userAgent)
          ? 'Chrome'
          : /Safari\//.test(userAgent)
            ? 'Safari'
            : isBotAgent(userAgent)
              ? 'Bot'
              : 'Other';
  return mobile && family !== 'Bot' && family !== 'Other' ? `${family} Mobile` : family;
}

/** The store-local date (YYYY-MM-DD) of an instant. */
export function localDateIn(instant: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(instant);
  } catch {
    return instant.toISOString().slice(0, 10);
  }
}

export type QueryLogRow = typeof schema.searchQueryLog.$inferInsert;
/** A row before the writer adds `local_date` in the store's time zone. */
export type QueryLogEntry = Omit<QueryLogRow, 'local_date' | 'environment_id'> & {
  created_at: Date;
};

export type QueryLogWriterOptions = {
  /** The store's IANA time zone (F05 store settings). */
  timezone: (environmentId: string) => Promise<string>;
  maxQueue?: number;
  onError?: (error: unknown) => void;
};

/** The bounded, asynchronous writer of `search_query_log` (BR-F22-026). */
export function queryLogWriter(options: QueryLogWriterOptions) {
  const max = options.maxQueue ?? QUERY_LOG_MAX_QUEUE;
  const zones = new Map<string, { zone: string; until: number }>();
  let waiting = 0;
  let dropped = 0;
  const pending = new Set<Promise<void>>();

  async function zoneOf(environmentId: string): Promise<string> {
    const cached = zones.get(environmentId);
    if (cached && cached.until > Date.now()) return cached.zone;
    const zone = await options.timezone(environmentId);
    zones.set(environmentId, { zone, until: Date.now() + TIMEZONE_TTL_MS });
    return zone;
  }

  async function write(scope: Scope & { kind: 'environment' }, entry: QueryLogEntry) {
    try {
      await runInScope(scope, async () => {
        const zone = await zoneOf(scope.environmentId);
        await db
          .insert(schema.searchQueryLog)
          .values({ ...entry, local_date: localDateIn(entry.created_at, zone) });
      });
    } catch (error) {
      options.onError?.(error);
    }
  }

  return {
    /**
     * Queues one row; never throws and never waits. Inside a request's transaction the row is
     * queued once it commits, so the write runs in a scope of its own.
     */
    record(scope: Scope, entry: QueryLogEntry): void {
      if (scope.kind !== 'environment') return;
      const enqueue = () => {
        if (waiting >= max) {
          dropped += 1;
          return;
        }
        waiting += 1;
        const done = new Promise<void>((resolve) => setImmediate(resolve))
          .then(() => write(scope, entry))
          .finally(() => {
            waiting -= 1;
            pending.delete(done);
          });
        pending.add(done);
      };
      if (currentScope()) afterCommit(enqueue);
      else enqueue();
    },
    /** Waits for the queued rows (tests, shutdown). */
    async flush(): Promise<void> {
      while (pending.size > 0) await Promise.all([...pending]);
    },
    /** `search_log_dropped_total`. */
    get dropped(): number {
      return dropped;
    },
  };
}
export type QueryLogWriter = ReturnType<typeof queryLogWriter>;

/** Environments of rows newer than `since`, for the rollup. */
async function environmentsWithRows(since: Date) {
  return runCrossEnv('search_query_rollup', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct l.environment_id, e.organization_id from search_query_log l
      join environment e on e.id = l.environment_id
      where l.created_at >= ${since}`);
    return found.rows;
  });
}

/** Environments of rows older than `before` (the shortest retention), for the purge. */
async function environmentsWithOldRows(before: Date) {
  return runCrossEnv('search_query_rollup', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct l.environment_id, e.organization_id from search_query_log l
      join environment e on e.id = l.environment_id
      where l.created_at < ${before}`);
    return found.rows;
  });
}

/**
 * §5.2.8: recounts `analytics_daily_search` for the store's yesterday and today from the log
 * (bot rows left out). Log rows only grow in that time, so rows are updated in place; sessions
 * never go down, because an erased customer's rows lose theirs (BR-F22-049 keeps aggregates). Only first pages count: a later page of the same search is not another
 * search. Returns the environments rebuilt.
 */
export async function rollupSearchQueries(options: {
  now?: Date;
  timezone: (environmentId: string) => Promise<string>;
}): Promise<number> {
  const now = options.now ?? new Date();
  // Two store days are at most three UTC days back.
  const since = new Date(now.getTime() - 3 * DAY_MS);
  const environments = await environmentsWithRows(since);
  for (const item of environments) {
    await runInScope(
      {
        kind: 'environment',
        organizationId: item.organization_id,
        environmentId: item.environment_id,
      },
      async () => {
        const zone = await options.timezone(item.environment_id);
        const from = localDateIn(new Date(now.getTime() - DAY_MS), zone);
        await db.execute(sql`
          insert into analytics_daily_search (
            environment_id, local_date, channel_id, locale, query_normalized, source,
            searches, unique_sessions, zero_result_searches, searches_with_click, clicks,
            sum_first_click_position, searches_with_add_to_cart, orders, revenue_rc,
            sum_result_count, redirects)
          select environment_id, local_date, channel_id, locale,
            left(coalesce(query_normalized, ''), ${ROLLUP_QUERY_LENGTH}), source,
            count(*), count(distinct session_id), count(*) filter (where is_zero_result),
            count(*) filter (where click_count > 0), coalesce(sum(click_count), 0),
            coalesce(sum(first_click_position), 0), count(*) filter (where add_to_cart_count > 0),
            count(attributed_order_id), coalesce(sum(attributed_revenue_rc), 0),
            coalesce(sum(result_count), 0), count(*) filter (where redirect_id is not null)
          from search_query_log
          where environment_id = ${item.environment_id}
            and created_at >= ${since}
            and local_date >= ${from}::date
            and not is_bot
            and page = 1
            and source in ('search', 'browse', 'suggest')
          group by 1, 2, 3, 4, 5, 6
          on conflict (environment_id, local_date, channel_id, locale, query_normalized, source)
          do update set
            searches = excluded.searches,
            unique_sessions = greatest(analytics_daily_search.unique_sessions, excluded.unique_sessions),
            zero_result_searches = excluded.zero_result_searches,
            searches_with_click = excluded.searches_with_click,
            clicks = excluded.clicks,
            sum_first_click_position = excluded.sum_first_click_position,
            searches_with_add_to_cart = excluded.searches_with_add_to_cart,
            orders = excluded.orders,
            revenue_rc = excluded.revenue_rc,
            sum_result_count = excluded.sum_result_count,
            redirects = excluded.redirects`);
      },
    );
  }
  return environments.length;
}

/** Deletes log rows past each environment's `query_log.retention_days`; returns how many. */
export async function purgeSearchQueryLog(options: { now?: Date } = {}): Promise<number> {
  const now = options.now ?? new Date();
  const environments = await environmentsWithOldRows(new Date(now.getTime() - 30 * DAY_MS));
  let deleted = 0;
  for (const item of environments) {
    deleted += await runInScope(
      {
        kind: 'environment',
        organizationId: item.organization_id,
        environmentId: item.environment_id,
      },
      async () => {
        const settings = await effectiveSearchSettings(null);
        const before = new Date(now.getTime() - settings.query_log.retention_days * DAY_MS);
        const result = await db.execute(sql`
          delete from search_query_log
          where environment_id = ${item.environment_id} and created_at < ${before}`);
        return result.rowCount ?? 0;
      },
    );
  }
  return deleted;
}

type Popular = { text: string; searches: number };
const popularCache = new Map<string, { until: number; items: Popular[] }>();

/** Forgets the held popular queries (tests). */
export function clearPopularQueries(): void {
  popularCache.clear();
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** The query with the matched word start in `<em>`, the rest escaped. */
function highlight(text: string, start: number, length: number): string {
  return `${escapeHtml(text.slice(0, start))}<em>${escapeHtml(text.slice(start, start + length))}</em>${escapeHtml(text.slice(start + length))}`;
}

/** Where `prefix` starts a word of `text` (both folded; same length as the original). */
function wordStart(text: string, prefix: string): number {
  const folded = fold(text);
  if (folded.length !== text.length) return folded.startsWith(prefix) ? 0 : -1;
  let at = folded.indexOf(prefix);
  while (at !== -1) {
    if (at === 0 || /[\s\-_/]/.test(folded[at - 1] ?? '')) return at;
    at = folded.indexOf(prefix, at + 1);
  }
  return -1;
}

type PopularScope = {
  environmentId: string;
  channelId: string;
  locale: string;
  minFrequency: number;
  blocklist: readonly string[];
  now: Date;
};

/**
 * BR-F22-028: the channel's popular queries of the last 30 days, best first, from
 * `analytics_daily_search`; blocklisted ones and those with personal data left out. Runs in the
 * request's scope; the list is held for 10 minutes.
 */
export async function popularCandidates(input: PopularScope): Promise<Popular[]> {
  const key = `${input.environmentId}|${input.channelId}|${input.locale}|${input.minFrequency}`;
  let held = popularCache.get(key);
  if (!held || held.until <= Date.now()) {
    const from = new Date(input.now.getTime() - 30 * DAY_MS).toISOString().slice(0, 10);
    const rows = await db.execute<{ query: string; searches: number }>(sql`
      with totals as (
        select query_normalized as query, sum(searches)::int as searches,
          sum(unique_sessions)::int as sessions, sum(clicks)::int as clicks,
          max(local_date) as last_date
        from analytics_daily_search
        where channel_id = ${input.channelId} and locale = ${input.locale} and source = 'search'
          and local_date >= ${from}::date and query_normalized <> ''
        group by query_normalized)
      select t.query, t.searches from totals t
      join analytics_daily_search a
        on a.channel_id = ${input.channelId} and a.locale = ${input.locale} and a.source = 'search'
        and a.query_normalized = t.query and a.local_date = t.last_date
      where a.searches > a.zero_result_searches
        and t.searches >= ${input.minFrequency} and t.sessions >= ${POPULAR_MIN_SESSIONS}
      order by t.searches * (1 + t.clicks::numeric / greatest(t.searches, 1)) desc, t.query
      limit ${POPULAR_KEEP}`);
    held = {
      until: Date.now() + POPULAR_TTL_MS,
      items: rows.rows.map((row) => ({ text: row.query, searches: row.searches })),
    };
    popularCache.set(key, held);
  }
  const blocked = new Set(input.blocklist.map((entry) => fold(entry).trim()));
  return held.items.filter((item) => !blocked.has(fold(item.text)) && !hasPersonalData(item.text));
}

/** §8.8: the popular queries starting a word with `prefix`, at most `limit`. */
export async function popularQueries(
  input: PopularScope & { prefix: string; limit: number },
): Promise<{ text: string; highlight: string; count_30d: number }[]> {
  const wanted = fold(input.prefix).trim();
  if (wanted === '' || input.limit === 0) return [];
  const items = await popularCandidates(input);
  const out: { text: string; highlight: string; count_30d: number }[] = [];
  for (const item of items) {
    if (out.length >= input.limit) break;
    const start = wordStart(item.text, wanted);
    if (start === -1) continue;
    out.push({
      text: item.text,
      highlight: highlight(item.text, start, wanted.length),
      count_30d: item.searches,
    });
  }
  return out;
}
