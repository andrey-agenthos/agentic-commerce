import type { RedirectEdgeExport, urlRedirectExportEdge } from '@commerce/contracts';
import type { z } from 'zod';

// F21 §9.6 `url_redirect.export_edge` (slice F21.6): redirect rules in the syntax of the platforms
// in front of a storefront. The rules arrive in the order in which the lookup (§8.4.3) tries them.

export type EdgeFormat = z.output<typeof urlRedirectExportEdge.input>['format'];
export type SkipReason = RedirectEdgeExport['skipped'][number]['reason'];

export type EdgeRule = {
  /** The redirect it comes from (`rdr_…`). */
  id: string;
  match: 'exact' | 'prefix' | 'pattern';
  /** §8.4.1 normalized source; with its query when the query must match. */
  source: string;
  /** Path or URL, `$1..$3`, `:name` and `{suffix}` for captures; null is 410 Gone. */
  target: string | null;
  status: number;
  forced: boolean;
  preserveQuery: boolean;
  caseSensitive: boolean;
};

export const EDGE_LIMITS: Record<EdgeFormat, number> = {
  json: 10_000,
  nginx: 10_000,
  netlify: 10_000,
  // vercel.com/docs/routing/redirects/configuration-redirects
  vercel: 2_048,
};

type Part = { literal: string } | { star: number } | { name: string };

/** A pattern source or a target, split at its captures. */
function sourceParts(source: string): Part[] {
  let star = 0;
  return (source.match(/\*|:[a-z_][a-z0-9_]*|[^*:]+|:/gi) ?? []).map((token) => {
    if (token === '*') return { star: (star += 1) };
    return token.length > 1 && token.startsWith(':')
      ? { name: token.slice(1) }
      : { literal: token };
  });
}

/** The captures of the source in a target; what is not one of them stays text. */
function fillTarget(
  target: string,
  rule: EdgeRule,
  text: (literal: string) => string,
  capture: (key: string) => string,
): string {
  const keys = new Set(
    rule.match === 'pattern'
      ? sourceParts(rule.source).flatMap((part) =>
          'star' in part ? [`$${String(part.star)}`] : 'name' in part ? [`:${part.name}`] : [],
        )
      : rule.match === 'prefix'
        ? ['{suffix}']
        : [],
  );
  return target
    .split(/(\$[1-3]|:[a-z_][a-z0-9_]*|\{suffix\})/i)
    .map((token) => (keys.has(token) ? capture(token) : text(token)))
    .join('');
}

/** Requests and `Location` headers are ASCII: other characters percent-encoded, `%XX` kept. */
const ascii = (value: string) => encodeURI(value).replaceAll('%25', '%');
const escapeRegex = (value: string) => value.replace(/[.+?^${}()|[\]\\*]/g, '\\$&');
const powerOfTwo = (value: number) => 2 ** Math.ceil(Math.log2(value));

/** Why a platform other than `json` cannot hold the rule. */
function refused(format: EdgeFormat, rule: EdgeRule): SkipReason | null {
  if (format === 'json') return null;
  if (rule.source.includes('?')) return 'query';
  if (format === 'nginx') return null;
  if (rule.target === null) return 'gone';
  // Netlify: one `*`, at the end, and `:name` for whole segments only.
  if (format === 'netlify' && rule.match === 'pattern') {
    const fits = rule.source
      .split('/')
      .every(
        (segment, index, all) =>
          !/[*:]/.test(segment) ||
          /^:[a-z_][a-z0-9_]*$/i.test(segment) ||
          (segment === '*' && index === all.length - 1),
      );
    if (!fits) return 'pattern';
  }
  return null;
}

function json(rules: readonly EdgeRule[]): string {
  const redirects = rules.map((rule) => ({
    match: rule.match,
    source: rule.source,
    target: rule.target,
    status: rule.status,
    forced: rule.forced,
    preserve_query: rule.preserveQuery,
    case_sensitive: rule.caseSensitive,
  }));
  return `${JSON.stringify({ redirects }, null, 2)}\n`;
}

/**
 * One map from path to `<status>[<query flag>] <target>`, so exact rules win over patterns whatever
 * their status, and one condition per kind of answer. The path is read from `$request_uri`: `$uri`
 * is decoded, and a decoded line break in a target would split the header.
 */
function nginx(rules: readonly EdgeRule[]): string {
  const answers = new Set<string>();
  const seen = new Set<string>();
  const lines: string[] = [];
  let longest = 0;
  const captureName = (key: string) =>
    key === '{suffix}' ? 'redirect_suffix' : `redirect_${key.slice(1).toLowerCase()}`;
  const push = (key: string, value: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    longest = Math.max(longest, key.length);
    lines.push(`    "${key}" "${value}";`);
  };
  for (const rule of rules) {
    const source = ascii(rule.source);
    const valueOf = (target: string | null) => {
      if (target === null) {
        answers.add('410');
        return '410';
      }
      const location = fillTarget(
        target,
        rule,
        (literal) => ascii(literal).replaceAll('$', '%24'),
        (key) => `\${${captureName(key)}}`,
      );
      const answer = `${String(rule.status)}${rule.preserveQuery ? (target.includes('?') ? 'a' : 'q') : ''}`;
      answers.add(answer);
      return `${answer} ${location}`;
    };
    const regex = rule.caseSensitive ? '~' : '~*';
    if (rule.match === 'exact') {
      const value = valueOf(rule.target);
      if (rule.caseSensitive) push(`~^${escapeRegex(source)}/?$`, value);
      else for (const key of source === '/' ? ['/'] : [source, `${source}/`]) push(key, value);
    } else if (rule.match === 'prefix') {
      const base = source === '/' ? '' : escapeRegex(source);
      push(`${regex}^${base}/?$`, valueOf(withoutSuffix(rule.target)));
      push(`${regex}^${base}/(?<redirect_suffix>.+)$`, valueOf(rule.target));
    } else {
      const body = sourceParts(source)
        .map((part) =>
          'star' in part
            ? `(?<${captureName(`$${String(part.star)}`)}>.*)`
            : 'name' in part
              ? `(?<${captureName(`:${part.name}`)}>[^/]+)`
              : escapeRegex(part.literal),
        )
        .join('');
      push(`${regex}^${body}/?$`, valueOf(rule.target));
    }
  }
  const conditions = [...answers].sort().map((answer) => {
    if (answer === '410') return 'if ($redirect_to = "410") { return 410; }';
    const query = answer.endsWith('q') ? '$is_args$args' : answer.endsWith('a') ? '&$args' : '';
    return `if ($redirect_to ~ "^${answer} (.*)$") { return ${answer.slice(0, 3)} $1${query}; }`;
  });
  return [
    '# In the http block:',
    `map_hash_max_size ${String(Math.max(2048, powerOfTwo(lines.length + 1)))};`,
    `map_hash_bucket_size ${String(Math.max(128, powerOfTwo(longest + 32)))};`,
    'map $request_uri $redirect_path {',
    '    "~^(?<redirect_uri>[^?]*)" $redirect_uri;',
    '}',
    'map $redirect_path $redirect_to {',
    '    default "";',
    ...lines,
    '}',
    '',
    '# In the server block, before the locations:',
    ...conditions.map((line) => `# ${line}`),
    '',
  ].join('\n');
}

/** A prefix target for a request of the prefix itself, which has no suffix. */
const withoutSuffix = (target: string | null) =>
  target === null ? null : target.replace(/\/?\{suffix\}/g, '') || '/';

function netlify(rules: readonly EdgeRule[]): string {
  // Netlify knows 301 and 302; it matches a trailing slash and passes the query on by itself.
  const lines = rules.map((rule) => {
    const source = ascii(rule.source);
    const from = rule.match === 'prefix' ? `${source.replace(/\/$/, '')}/*` : source;
    const to = fillTarget(rule.target ?? '/', rule, ascii, (key) =>
      key.startsWith(':') ? key : ':splat',
    );
    const status = [301, 308].includes(rule.status) ? 301 : 302;
    return `${from} ${to} ${String(status)}${rule.forced ? '!' : ''}`;
  });
  return `${lines.join('\n')}\n`;
}

function vercel(rules: readonly EdgeRule[]): string {
  const literal = (value: string) => ascii(value).replace(/[(){}:*+?\\]/g, '\\$&');
  const redirects = rules.map((rule) => {
    const source =
      rule.match === 'prefix'
        ? `${literal(rule.source).replace(/\/$/, '')}/:suffix*`
        : rule.match === 'pattern'
          ? sourceParts(rule.source)
              .map((part) =>
                'star' in part
                  ? `:w${String(part.star)}(.*)`
                  : 'name' in part
                    ? `:${part.name}([^/]+)`
                    : literal(part.literal),
              )
              .join('')
          : literal(rule.source);
    const destination = fillTarget(rule.target ?? '/', rule, ascii, (key) =>
      key.startsWith(':') ? key : key === '{suffix}' ? ':suffix*' : `:w${key.slice(1)}*`,
    );
    return { source, destination, statusCode: rule.status };
  });
  return `${JSON.stringify({ redirects }, null, 2)}\n`;
}

const FILES: Record<
  EdgeFormat,
  {
    filename: string;
    type: RedirectEdgeExport['content_type'];
    write: (rules: readonly EdgeRule[]) => string;
  }
> = {
  json: { filename: 'redirects.json', type: 'application/json', write: json },
  nginx: { filename: 'redirects.conf', type: 'text/plain', write: nginx },
  netlify: { filename: '_redirects', type: 'text/plain', write: netlify },
  vercel: { filename: 'vercel.json', type: 'application/json', write: vercel },
};

export function edgeFile(format: EdgeFormat, rules: readonly EdgeRule[]): RedirectEdgeExport {
  const skipped = new Map<string, RedirectEdgeExport['skipped'][number]>();
  const fitting = rules.filter((rule) => {
    const reason = refused(format, rule);
    if (reason !== null && !skipped.has(rule.id)) {
      skipped.set(rule.id, { id: rule.id, source_path: rule.source, reason });
    }
    return reason === null;
  });
  const kept = fitting.slice(0, EDGE_LIMITS[format]);
  const file = FILES[format];
  return {
    filename: file.filename,
    content_type: file.type,
    rules: kept.length,
    truncated: kept.length < fitting.length,
    skipped: [...skipped.values()],
    content: file.write(kept),
  };
}
