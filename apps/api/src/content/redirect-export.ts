import { encodePublicId, type urlRedirectExportEdge } from '@commerce/contracts';
import { db, sql, type schema } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import { CATEGORY_ROUTE_PREFIX } from '../categories/ports.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import type { LayoutStorefrontReads } from '../layouts/storefront-reads.js';
import { resolveStorefrontChannel, type StorefrontChannel } from '../storefront/channel.js';
import { channelUrls, type ChannelUrls, type EntityKind } from './entity-urls.js';
import { EDGE_LIMITS, edgeFile, type EdgeRule } from './redirect-formats.js';
import { compilePattern, ENTITY_PREFIX, live, rdr } from './redirects.js';
import { visiblePages } from './storefront.js';

// F21 §9.6 `url_redirect.export_edge` (slice F21.6): the rules that answer in a channel now, with
// entity targets as paths, for a platform that redirects before the storefront is asked.

type RedirectRow = schema.UrlRedirectRow;

/** The default URL forms redirects are stored in (§8.3.1). */
const DEFAULT_FORMS: [Exclude<EntityKind, 'page'>, string][] = [
  ['product', '/products/'],
  ['category', CATEGORY_ROUTE_PREFIX],
  ['collection', '/collections/'],
  ['brand', '/brands/'],
];

/** The source in the channel's own URL form (F05 templates, URL patterns), when it has one. */
function ownForm(urls: ChannelUrls, source: string): string | null {
  for (const [kind, prefix] of DEFAULT_FORMS) {
    const value = source.startsWith(prefix) ? source.slice(prefix.length) : '';
    if (value === '' || /[*:?]/.test(value)) continue;
    const { path } = urls.of(kind, { slug: value, path: value }, urls.defaultLocale);
    return urls.canonical(path) === source ? path : null;
  }
  return null;
}

/** The current path of each entity target visible in the channel, by `type:id`. */
async function entityPaths(
  rows: readonly RedirectRow[],
  context: OperationContext,
  channel: StorefrontChannel,
  urls: ChannelUrls,
  reads: LayoutStorefrontReads,
  locale: string,
): Promise<Map<string, string>> {
  const scope = { context, channel: encodePublicId('chn', channel.id), locale };
  const wanted = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.target_type !== 'entity' || !row.target_entity_type || !row.target_entity_id) continue;
    const ids = wanted.get(row.target_entity_type) ?? new Set();
    wanted.set(row.target_entity_type, ids.add(row.target_entity_id));
  }
  const out = new Map<string, string>([['home:', urls.localize('/', locale)]]);
  const publicId = (type: string, id: string) => encodePublicId(ENTITY_PREFIX[type] ?? 'ent', id);
  const products = [...(wanted.get('product') ?? [])];
  const found = await reads.products(
    scope,
    products.map((id) => publicId('product', id)),
  );
  for (const id of products) {
    const item = found.get(publicId('product', id));
    if (item) {
      const path = urls.of('product', { slug: item.slug, id: item.id }, locale).path;
      out.set(`product:${id}`, path);
    }
  }
  for (const id of wanted.get('category') ?? []) {
    const item = await reads.category(scope, { id: publicId('category', id) });
    if (item) {
      const path = urls.of('category', { slug: item.slug, path: item.slug_path }, locale).path;
      out.set(`category:${id}`, path);
    }
  }
  for (const type of ['collection', 'brand'] as const) {
    for (const id of wanted.get(type) ?? []) {
      const item = await reads[type](scope, { id: publicId(type, id) });
      if (item) out.set(`${type}:${id}`, urls.of(type, { slug: item.slug }, locale).path);
    }
  }
  const pages = [...(wanted.get('page') ?? [])];
  if (pages.length > 0) {
    const shown = await visiblePages(environmentOf(context).id, pages, { ...channel, locale });
    for (const [id, page] of shown) {
      if (page.path) out.set(`page:${id}`, urls.localize(page.path, locale));
    }
  }
  return out;
}

const RANK = { exact: 1, pattern: 2, prefix: 3 } as const;
const literalLength = (row: RedirectRow) =>
  row.match_type === 'pattern'
    ? compilePattern(row.source_path_normalized).literal
    : row.source_path_normalized.length;
/** The order in which the lookup tries rules (§8.4.3); the narrower scope first. */
function byPrecedence(a: RedirectRow, b: RedirectRow): number {
  const rank = (row: RedirectRow) =>
    row.match_type === 'exact' && row.is_forced ? 0 : RANK[row.match_type];
  const wide = (row: RedirectRow) => (row.channel_id === null ? 2 : 0) + (row.locale ? 0 : 1);
  return (
    rank(a) - rank(b) ||
    (a.match_type === 'pattern' && b.match_type === 'pattern' ? a.priority - b.priority : 0) ||
    (a.match_type === 'exact' ? 0 : literalLength(b) - literalLength(a)) ||
    wide(a) - wide(b)
  );
}

export function redirectExportHandler(
  handlers: OperationHandlers,
  reads: LayoutStorefrontReads,
): OperationHandler<typeof urlRedirectExportEdge> {
  return async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, { channel: input.channel });
    const urls = await channelUrls(handlers, context, channel.id);
    const found = await db.execute<RedirectRow>(sql`select * from url_redirect
      where environment_id = ${environment.id} and ${live(new Date())}
        and (channel_id is null or channel_id = ${channel.id})
      order by is_forced desc, match_type = 'exact' desc, hit_count desc, id
      limit ${EDGE_LIMITS.json + 1}`);
    const rows = found.rows.sort(byPrecedence);

    // Without a prefix the default language, then the others below theirs.
    const languages = urls.locales
      .map((locale) => ({ locale, prefix: urls.localize('/', locale).replace(/\/$/, '') }))
      .sort((a, b) => a.prefix.length - b.prefix.length)
      .filter((one, index, all) => all.findIndex((o) => o.prefix === one.prefix) === index);
    const targets = new Map<string, Map<string, string>>();
    for (const { locale } of languages) {
      targets.set(locale, await entityPaths(rows, context, channel, urls, reads, locale));
    }

    const rules: EdgeRule[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const own = ownForm(urls, row.source_path_normalized);
      for (const { locale, prefix } of languages) {
        if (row.locale !== null && row.locale !== locale) continue;
        let status = row.status_code;
        let target: string | null;
        if (row.status_code === 410 || row.target_type === 'none') target = null;
        else if (row.target_type === 'url') target = row.target_url;
        else if (row.target_type === 'entity') {
          const key = `${row.target_entity_type ?? 'home'}:${row.target_entity_id ?? ''}`;
          const language = row.apply_to_locale_variants ? locale : urls.defaultLocale;
          target = targets.get(language)?.get(key) ?? null;
          // Not visible (any more): home with a temporary redirect (§8.4.3 fallback).
          if (target === null) [target, status] = ['/', 302];
        } else {
          const path = row.target_path ?? '/';
          target = row.apply_to_locale_variants && prefix !== '' ? prefix + path : path;
          if (path === '/' && target !== '/') target = prefix;
          if (row.match_type === 'prefix' && row.preserve_suffix) {
            target = `${target.replace(/\/$/, '')}/{suffix}`;
          }
        }
        for (const source of own === null
          ? [row.source_path_normalized]
          : [row.source_path_normalized, own]) {
          const from = source === '/' && prefix !== '' ? prefix : prefix + source;
          const key = `${row.match_type}:${from}`;
          if (seen.has(key) || target?.toLowerCase() === from.toLowerCase()) continue;
          seen.add(key);
          rules.push({
            id: rdr(row.id),
            match: row.match_type,
            source: from,
            target,
            status,
            forced: row.is_forced,
            preserveQuery: row.preserve_query,
            caseSensitive: row.case_sensitive,
          });
        }
      }
    }
    const file = edgeFile(input.format, rules);
    return { ...file, truncated: file.truncated || found.rows.length > EDGE_LIMITS.json };
  };
}
