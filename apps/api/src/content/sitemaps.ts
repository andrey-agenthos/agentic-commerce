import {
  ApiError,
  storefrontBrandList,
  storefrontCategoryTree,
  storefrontCollectionList,
  storefrontProductList,
  type Operation,
  type SITEMAP_TYPE_VALUES,
  type storefrontRobotsTxt,
  type storefrontSitemapEntries,
  type storefrontSitemapIndex,
} from '@commerce/contracts';
import type { z } from 'zod';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { CATEGORY_ROUTE_PREFIX } from '../categories/ports.js';
import { resolveStorefrontChannel, type StorefrontChannel } from '../storefront/channel.js';
import { channelUrls, localized, type EntityKind, type EntityValues } from './entity-urls.js';
import { sitemapPageIds, visiblePages } from './storefront.js';

// F21 §8.6, §8.7 sitemaps and robots.txt (slice F21.9, MVP part). Until F21.4 stores
// `seo_settings`, the §8.6.1 defaults and the §8.7 default template apply; locales use the
// path-prefix strategy (default locale without prefix), entity URLs the channel's F05 URL templates
// (entity-urls.ts). Entities come from their owners'
// Storefront operations (03 C-24 b), pages from F21's own visibility.

type SitemapType = (typeof SITEMAP_TYPE_VALUES)[number];
/** An entity (URL from the channel's templates) or a page / home (own path). */
type Entry = {
  id: string;
  kind: EntityKind | null;
  values: EntityValues;
  path: string;
  lastmod: string | null;
};

export const MAX_URLS_PER_FILE = 10_000;
/** Entities read per type, so one request stays bounded (§8.6.2 index ≤ 50 000 files). */
const MAX_ENTITIES = 100_000;

/** §8.6.1 defaults. */
export const SITEMAP_DEFAULTS: Record<SitemapType, { priority: number; changefreq: string }> = {
  product: { priority: 0.8, changefreq: 'daily' },
  category: { priority: 0.7, changefreq: 'daily' },
  collection: { priority: 0.6, changefreq: 'weekly' },
  brand: { priority: 0.5, changefreq: 'weekly' },
  page: { priority: 0.5, changefreq: 'weekly' },
  custom: { priority: 1, changefreq: 'daily' },
};

const TYPES: readonly SitemapType[] = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'custom',
];

/** §8.7 default template. */
export function renderRobots(production: boolean, sitemapIndexUrl: string): string {
  // BR-F21-50: non-production environments are closed to crawlers.
  if (!production) return 'User-agent: *\nDisallow: /\n';
  return [
    'User-agent: *',
    'Disallow: /cart',
    'Disallow: /checkout',
    'Disallow: /account',
    'Disallow: /search',
    'Disallow: /*?*sort=',
    'Allow: /',
    '',
    `Sitemap: ${sitemapIndexUrl}`,
    '',
  ].join('\n');
}

const byId = (a: Entry, b: Entry) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function sitemapHandlers(handlers: OperationHandlers) {
  async function call<O extends Operation>(
    operation: O,
    input: z.input<O['input']>,
    context: OperationContext,
  ): Promise<z.output<O['output']>> {
    const handler = handlers.get(operation.name);
    if (!handler) throw new ApiError({ code: 'INTERNAL' });
    const value = await handler(operation.input.parse(input), {
      ...context,
      operation: operation.name,
      response: { append: () => undefined },
    });
    return operation.output.parse(value) as z.output<O['output']>;
  }

  /** Every page of a storefront list (cursor pages of 100). */
  async function all<T>(
    fetch: (after: string | undefined) => Promise<{
      items: T[];
      page_info: { has_next_page: boolean; end_cursor: string | null };
    }>,
  ): Promise<T[]> {
    const out: T[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await fetch(after);
      out.push(...page.items);
      if (!page.page_info.has_next_page || page.page_info.end_cursor === null) break;
      if (out.length >= MAX_ENTITIES) break;
      after = page.page_info.end_cursor;
    }
    return out;
  }

  /** The visible entities of a type in the channel and locale, ordered by id. */
  async function entities(
    type: SitemapType,
    context: OperationContext,
    channel: StorefrontChannel,
    locale: string,
  ): Promise<Entry[]> {
    const environment = environmentOf(context);
    const scope = { channel: channel.slug, locale };
    switch (type) {
      case 'product': {
        const items = await all((after) =>
          call(
            storefrontProductList,
            { ...scope, first: 100, ...(after ? { after } : {}) },
            context,
          ),
        );
        return items
          .map((p) => ({
            id: p.id,
            kind: 'product' as const,
            values: { slug: p.slug, id: p.id },
            path: '',
            lastmod: p.updated_at,
          }))
          .sort(byId);
      }
      case 'category': {
        const tree = await call(storefrontCategoryTree, { ...scope, max_depth: 5 }, context);
        const out: Entry[] = [];
        const walk = (nodes: readonly (typeof tree.items)[number][]) => {
          for (const node of nodes) {
            const path = node.url_path.startsWith(CATEGORY_ROUTE_PREFIX)
              ? node.url_path.slice(CATEGORY_ROUTE_PREFIX.length)
              : node.slug;
            out.push({
              id: node.id,
              kind: 'category',
              values: { slug: node.slug, path },
              path: '',
              lastmod: null,
            });
            walk(node.children as (typeof tree.items)[number][]);
          }
        };
        walk(tree.items);
        return out.sort(byId);
      }
      case 'collection': {
        const items = await all((after) =>
          call(
            storefrontCollectionList,
            { ...scope, first: 100, ...(after ? { after } : {}) },
            context,
          ),
        );
        return items
          .map((c) => ({
            id: c.id,
            kind: 'collection' as const,
            values: { slug: c.slug },
            path: '',
            lastmod: null,
          }))
          .sort(byId);
      }
      case 'brand': {
        const items = await all((after) =>
          call(storefrontBrandList, { ...scope, first: 100, ...(after ? { after } : {}) }, context),
        );
        return items
          .map((b) => ({
            id: b.id,
            kind: 'brand' as const,
            values: { slug: b.slug },
            path: '',
            lastmod: null,
          }))
          .sort(byId);
      }
      case 'page': {
        const ids = await sitemapPageIds(environment.id, channel.id);
        const pages = await visiblePages(environment.id, ids, { ...channel, locale });
        const out: Entry[] = [];
        for (const id of ids) {
          const page = pages.get(id);
          if (page?.path) {
            out.push({
              id,
              kind: null,
              values: { slug: id },
              path: page.path,
              lastmod: page.updated_at,
            });
          }
        }
        return out;
      }
      case 'custom':
        return [{ id: 'home', kind: null, values: { slug: 'home' }, path: '/', lastmod: null }];
    }
  }

  const production = (context: OperationContext) => environmentOf(context).kind === 'production';

  const index: OperationHandler<typeof storefrontSitemapIndex> = async (input, context) => {
    if (!production(context)) return { files: [] };
    const channel = await resolveStorefrontChannel(context, input);
    const { locales } = await channelUrls(handlers, context, channel.id);
    const wanted = input.locale ? locales.filter((l) => l === input.locale) : locales;
    const files: z.output<typeof storefrontSitemapIndex.output>['files'] = [];
    for (const type of TYPES) {
      // Visibility does not depend on the locale (BR-F21-51); counts come from the default one.
      const found = await entities(type, context, channel, channel.defaultLocale);
      for (const locale of wanted) {
        for (let n = 0; n * MAX_URLS_PER_FILE < found.length; n += 1) {
          const chunk = found.slice(n * MAX_URLS_PER_FILE, (n + 1) * MAX_URLS_PER_FILE);
          const dates = chunk.map((e) => e.lastmod).filter((d) => d !== null);
          files.push({
            type,
            locale,
            page: n + 1,
            path: `/sitemaps/${channel.slug}/${locale}/${type}-${String(n + 1)}.xml`,
            count: chunk.length,
            lastmod: dates.length === 0 ? null : dates.reduce((a, b) => (a > b ? a : b)),
          });
        }
      }
    }
    return { files };
  };

  const entries: OperationHandler<typeof storefrontSitemapEntries> = async (input, context) => {
    if (!production(context)) return { entries: [] };
    const channel = await resolveStorefrontChannel(context, input);
    const urls = await channelUrls(handlers, context, channel.id);
    const { locales } = urls;
    const locale = input.locale ?? channel.defaultLocale;
    if (!locales.includes(locale)) {
      throw new ApiError({ code: 'LOCALE_NOT_SUPPORTED', field: 'locale' });
    }
    const found = await entities(input.type, context, channel, locale);
    const chunk = found.slice((input.page - 1) * MAX_URLS_PER_FILE, input.page * MAX_URLS_PER_FILE);
    const defaults = SITEMAP_DEFAULTS[input.type];
    return {
      entries: chunk.map((entry) => {
        const target =
          entry.kind === null
            ? (() => {
                const path = localized(entry.path, locale, urls.defaultLocale);
                return { url: urls.baseUrl ? `${urls.baseUrl}${path}` : null, path };
              })()
            : urls.of(entry.kind, entry.values, locale);
        return {
          loc: target.url ?? target.path,
          path: target.path,
          lastmod: entry.lastmod,
          changefreq: defaults.changefreq,
          priority: defaults.priority,
        };
      }),
    };
  };

  const robots: OperationHandler<typeof storefrontRobotsTxt> = async (input, context) => {
    const channel = await resolveStorefrontChannel(context, input);
    const { baseUrl } = await channelUrls(handlers, context, channel.id);
    return { text: renderRobots(production(context), `${baseUrl ?? ''}/sitemap.xml`) };
  };

  return { index, entries, robots };
}
