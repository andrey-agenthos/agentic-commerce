import {
  ApiError,
  contentError,
  encodePublicId,
  type RedirectResult,
  type UrlRedirect,
} from '@commerce/contracts';
import { db, sql, type schema } from '@commerce/db';

// F21 §8.4 redirect engine (slice F21.5, MVP part): normalization, pattern rules and the lookup
// over forced, exact, pattern and prefix rules. Live entity routes come with F21.6.

type RedirectRow = schema.UrlRedirectRow;

export const rdr = (id: string) => encodePublicId('rdr', id);

/** BR-F21-46. */
export function isReservedSource(path: string): boolean {
  const p = path.toLowerCase();
  return (
    p === '/robots.txt' ||
    p === '/sitemap.xml' ||
    /^\/sitemap-[^/]*\.xml$/.test(p) ||
    p === '/.well-known' ||
    p.startsWith('/.well-known/')
  );
}

const UNRESERVED = /%(4[1-9A-F]|5[0-9A]|6[1-9A-F]|7[0-9A]|3[0-9]|2D|2E|5F|7E)/gi;

/** §8.4.1: the path part normalized; the query sorted by key when it must match. */
export function normalizePath(
  raw: string,
  options: { caseSensitive?: boolean; matchQuery?: boolean; field?: string } = {},
): string {
  const field = options.field ?? 'source_path';
  let value = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) {
    throw new ApiError({ code: 'INVALID_FORMAT', field, details: { reason: 'absolute_url' } });
  }
  const hash = value.indexOf('#');
  if (hash >= 0) value = value.slice(0, hash);
  const q = value.indexOf('?');
  const query = q >= 0 ? value.slice(q + 1) : '';
  let path = q >= 0 ? value.slice(0, q) : value;
  path = path.replace(UNRESERVED, (code) => String.fromCharCode(parseInt(code.slice(1), 16)));
  path = path.replaceAll(' ', '%20').replace(/\/{2,}/g, '/');
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1 && path.endsWith('/')) path = path.replace(/\/+$/, '') || '/';
  if (!options.caseSensitive) path = path.toLowerCase();
  if (options.matchQuery && query !== '') {
    const params = query
      .split('&')
      .filter((part) => part !== '')
      .sort((a, b) => (a.split('=')[0] ?? '').localeCompare(b.split('=')[0] ?? ''));
    path = `${path}?${params.join('&')}`;
  }
  if (path.length > 2048) throw new ApiError({ code: 'TOO_LONG', field });
  return path;
}

/** A compiled `pattern` source (§8.4.2): `*` captures `$1..$3`, `:name` one segment part. */
export type CompiledPattern = { regex: RegExp; names: string[]; stars: number; literal: number };

export function compilePattern(source: string, field = 'source_path'): CompiledPattern {
  const names: string[] = [];
  let stars = 0;
  let literal = 0;
  let regex = '';
  const tokens = source.match(/\*|:[a-z_][a-z0-9_]*|[^*:]+|:/gi) ?? [];
  for (const token of tokens) {
    if (token === '*') {
      stars += 1;
      regex += '(.*)';
    } else if (token.startsWith(':') && token.length > 1) {
      const name = token.slice(1);
      if (names.includes(name)) throw contentError('PATTERN_INVALID', field, { duplicate: name });
      names.push(name);
      regex += `(?<${name}>[^/]+)`;
    } else {
      literal += token.length;
      regex += token.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  if (stars > 3 || names.length > 5 || (stars === 0 && names.length === 0)) {
    throw contentError('PATTERN_INVALID', field, { stars, params: names.length });
  }
  return { regex: new RegExp(`^${regex}$`), names, stars, literal };
}

/** `$1..$3`, `:name` and `{suffix}` in a target path. */
export function substitute(
  target: string,
  captures: { positional: string[]; named: Record<string, string>; suffix?: string },
): string {
  let out = target.replace(
    /\$([1-3])/g,
    (_, n: string) => captures.positional[Number(n) - 1] ?? '',
  );
  out = out.replace(
    /:([a-z_][a-z0-9_]*)/gi,
    (whole, name: string) => captures.named[name] ?? whole,
  );
  if (captures.suffix !== undefined) out = out.replaceAll('{suffix}', captures.suffix);
  return out;
}

/** Whether a rule (prefix or pattern) matches a normalized path, with its captures. */
export function matchRule(
  rule: Pick<RedirectRow, 'match_type' | 'source_path_normalized' | 'case_sensitive'>,
  path: string,
): { positional: string[]; named: Record<string, string>; suffix?: string } | null {
  const candidate = rule.case_sensitive ? path : path.toLowerCase();
  const source = rule.source_path_normalized;
  if (rule.match_type === 'exact') {
    return candidate === source ? { positional: [], named: {} } : null;
  }
  if (rule.match_type === 'prefix') {
    if (candidate === source) return { positional: [], named: {}, suffix: '' };
    const base = source === '/' ? '/' : `${source}/`;
    if (!candidate.startsWith(base)) return null;
    return { positional: [], named: {}, suffix: path.slice(base.length) };
  }
  const compiled = compilePattern(source);
  const found = compiled.regex.exec(candidate);
  if (!found) return null;
  return {
    positional: found.slice(1, 1 + compiled.stars),
    named: { ...(found.groups ?? {}) },
  };
}

/** The current storefront path of an entity target, or null when it cannot be shown. */
/**
 * The path (or absolute URL) of a target entity, for the locale of a locale-prefixed request
 * (undefined: the request had no locale prefix). The resolver applies the locale itself, so
 * channel URL templates (F05 §5.2.1) can place it anywhere.
 */
export type EntityPathResolver = (
  type: string,
  id: string | null,
  locale?: string,
) => Promise<string | null>;

export const live = (now: Date) => sql`is_enabled
  and (starts_at is null or starts_at <= ${now}) and (expires_at is null or expires_at > ${now})`;
const scoped = (channelId: string | null, locale: string | null) =>
  sql`(channel_id is null ${channelId ? sql`or channel_id = ${channelId}` : sql``})
    and (locale is null ${locale ? sql`or locale = ${locale}` : sql``})`;

export type LookupTrace = { step: string; rule_id: string | null; matched: boolean }[];

/** §8.4.3 steps 2, 4, 5, 6 over the rules of the environment in the channel and locale scope. */
export async function lookupRedirect(
  environmentId: string,
  rawPath: string,
  scope: {
    channelId: string | null;
    locale: string | null;
    /** A first path segment that is a locale prefix (path-prefix strategy). */
    isLocale: (segment: string) => Promise<boolean>;
    /**
     * `path` is the default form of the requested URL (`urls.canonical`), not a URL a visitor
     * asked for: the rules of a changed URL pattern (BR-F21-53) do not apply to it.
     */
    canonical?: boolean;
  },
  resolve: EntityPathResolver,
  trace: LookupTrace = [],
  /** `forced` stops after the forced rules, `rest` skips them (route resolution, §8.4.3). */
  stage: 'all' | 'forced' | 'rest' = 'all',
): Promise<{ row: RedirectRow; result: RedirectResult } | null> {
  const now = new Date();
  const pathPart = normalizePath(rawPath, { caseSensitive: true, field: 'path' });
  const raw = rawPath.split('#')[0] ?? '';
  const query = raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : '';
  const sortedQuery = normalizePath(rawPath, {
    caseSensitive: true,
    matchQuery: true,
    field: 'path',
  });
  // A known locale as first segment (path-prefix strategy) is tried without it as well.
  const first = pathPart.split('/')[1] ?? '';
  const withoutLocale =
    first !== '' && (await scope.isLocale(first))
      ? pathPart.slice(first.length + 1) || '/'
      : undefined;
  const variants = [
    ...(withoutLocale === undefined ? [] : [{ path: withoutLocale, prefixed: true }]),
    { path: pathPart, prefixed: false },
  ];

  const finish = (row: RedirectRow, location: string | null) => {
    // A target that resolves to the requested path itself is no redirect (BR-F21-41).
    if (location !== null && location.toLowerCase() === pathPart.toLowerCase()) return null;
    let target = location;
    if (target !== null && row.preserve_query && query !== '') {
      target = mergeQuery(target, query);
    }
    return { row, result: { status: row.status_code, location: target, redirect_id: rdr(row.id) } };
  };
  const build = async (
    row: RedirectRow,
    captures: { positional: string[]; named: Record<string, string>; suffix?: string },
    prefixed: boolean,
  ) => {
    if (row.status_code === 410 || row.target_type === 'none') return finish(row, null);
    if (row.target_type === 'url') return finish(row, row.target_url);
    if (row.target_type === 'entity') {
      const locale = prefixed && row.apply_to_locale_variants ? first : undefined;
      const path = await resolve(row.target_entity_type ?? 'home', row.target_entity_id, locale);
      // Not visible (any more): home with a temporary redirect (§8.4.3 fallback).
      if (path === null) return finish({ ...row, status_code: 302 }, '/');
      return finish(row, path);
    }
    let path = substitute(row.target_path ?? '/', captures);
    if (row.match_type === 'prefix' && row.preserve_suffix && captures.suffix) {
      path = `${path.replace(/\/$/, '')}/${captures.suffix}`;
    }
    return finish(row, localize(path, prefixed ? first : undefined, row));
  };

  const exact = async (forced: boolean) => {
    for (const variant of variants) {
      const candidates = [variant.path, variant.path.toLowerCase()];
      const keys = [...new Set([...candidates, sortedQuery, sortedQuery.toLowerCase()])];
      const found = await db.execute<RedirectRow>(sql`select * from url_redirect
        where environment_id = ${environmentId} and match_type = 'exact' and ${live(now)}
          and ${scoped(scope.channelId, scope.locale)} and is_forced = ${forced}
          and source_path_normalized in (${sql.join(
            keys.map((key) => sql`${key}`),
            sql`, `,
          )})
        order by match_query desc, channel_id nulls last, locale nulls last limit 5`);
      const row = found.rows.find((r) =>
        r.match_query
          ? (r.case_sensitive ? sortedQuery : sortedQuery.toLowerCase()) ===
            r.source_path_normalized
          : (r.case_sensitive ? variant.path : variant.path.toLowerCase()) ===
            r.source_path_normalized,
      );
      trace.push({
        step: forced ? 'forced' : 'exact',
        rule_id: row ? rdr(row.id) : null,
        matched: !!row,
      });
      if (row) {
        const built = await build(row, { positional: [], named: {} }, variant.prefixed);
        if (built) return built;
      }
    }
    return null;
  };

  if (stage !== 'rest') {
    const forced = await exact(true);
    if (forced || stage === 'forced') return forced;
  }
  const plain = await exact(false);
  if (plain) return plain;

  const rules = await db.execute<RedirectRow>(sql`select * from url_redirect
    where environment_id = ${environmentId} and match_type <> 'exact' and ${live(now)}
      and ${scoped(scope.channelId, scope.locale)}
    order by priority, char_length(source_path_normalized) desc limit 500`);
  for (const type of ['pattern', 'prefix'] as const) {
    const ofType = rules.rows.filter(
      (row) =>
        row.match_type === type &&
        !(scope.canonical && type === 'pattern' && row.origin === 'auto_path_change'),
    );
    if (type === 'pattern') {
      ofType.sort(
        (a, b) =>
          a.priority - b.priority ||
          compilePattern(b.source_path_normalized).literal -
            compilePattern(a.source_path_normalized).literal,
      );
    } else {
      ofType.sort((a, b) => b.source_path_normalized.length - a.source_path_normalized.length);
    }
    for (const variant of variants) {
      for (const row of ofType) {
        const captures = matchRule(row, variant.path);
        if (captures) {
          const built = await build(row, captures, variant.prefixed);
          trace.push({ step: type, rule_id: rdr(row.id), matched: built !== null });
          if (built) return built;
        }
      }
    }
    trace.push({ step: type, rule_id: null, matched: false });
  }
  return null;
}

function localize(path: string, locale: string | undefined, row: RedirectRow): string {
  if (locale === undefined || !row.apply_to_locale_variants || !path.startsWith('/')) return path;
  return path === '/' ? `/${locale}` : `/${locale}${path}`;
}

/** Appends the request query to a target; the target's own parameters win. */
export function mergeQuery(target: string, query: string): string {
  const [base, own = ''] = target.split('?') as [string, string?];
  const ownKeys = new Set(
    own
      .split('&')
      .filter(Boolean)
      .map((p) => p.split('=')[0]),
  );
  const extra = query.split('&').filter((p) => p !== '' && !ownKeys.has(p.split('=')[0]));
  const all = [...own.split('&').filter(Boolean), ...extra];
  return all.length === 0 ? base : `${base}?${all.join('&')}`;
}

const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

const PREFIX: Record<string, string> = {
  product: 'prd',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  page: 'pag',
};
export const ENTITY_PREFIX: Readonly<Record<string, string>> = PREFIX;

export function presentRedirect(row: RedirectRow): UrlRedirect {
  return {
    id: rdr(row.id),
    match_type: row.match_type,
    source_path: row.source_path,
    source_path_normalized: row.source_path_normalized,
    match_query: row.match_query,
    case_sensitive: row.case_sensitive,
    channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
    locale: row.locale,
    apply_to_locale_variants: row.apply_to_locale_variants,
    target_type: row.target_type,
    target_path: row.target_path,
    target_url: row.target_url,
    target_entity:
      row.target_entity_type === null
        ? null
        : {
            type: row.target_entity_type,
            id:
              row.target_entity_id === null
                ? null
                : encodePublicId(PREFIX[row.target_entity_type] ?? 'ent', row.target_entity_id),
          },
    status_code: row.status_code,
    preserve_query: row.preserve_query,
    preserve_suffix: row.preserve_suffix,
    is_forced: row.is_forced,
    is_enabled: row.is_enabled,
    disabled_reason: row.disabled_reason,
    priority: row.priority,
    origin: row.origin,
    origin_entity:
      row.origin_entity_type === null || row.origin_entity_id === null
        ? null
        : {
            type: row.origin_entity_type,
            id: encodePublicId(PREFIX[row.origin_entity_type] ?? 'ent', row.origin_entity_id),
          },
    starts_at: iso(row.starts_at),
    expires_at: iso(row.expires_at),
    note: row.note,
    // Raw queries return bigint columns as text.
    hit_count: Number.parseInt(`${row.hit_count}`, 10),
    last_hit_at: iso(row.last_hit_at),
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}
