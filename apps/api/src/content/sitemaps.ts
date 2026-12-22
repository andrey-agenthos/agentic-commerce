import {
  ApiError,
  storefrontBrandList,
  storefrontCategoryTree,
  storefrontCollectionList,
  storefrontProductList,
  type Operation,
  type SITEMAP_TYPE_VALUES,
  type SitemapConfig,
  type SitemapConfigLevel,
  type storefrontRobotsTxt,
  type storefrontSitemapEntries,
  type storefrontSitemapIndex,
} from '@commerce/contracts';
import type { z } from 'zod';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { CATEGORY_ROUTE_PREFIX } from '../categories/ports.js';
import { resolveStorefrontChannel, type StorefrontChannel } from '../storefront/channel.js';
import { channelUrls, type EntityKind, type EntityValues } from './entity-urls.js';
import { loadSeoSettings, presentSeoSettings } from './seo-settings.js';
import { sitemapPageIds, visiblePages } from './storefront.js';

// F21 §8.6, §8.7 sitemaps and robots.txt (slice F21.9). `seo_settings.sitemap_config` (default
// merged with the channel's override) over the §8.6.1 defaults, `robots_txt` (the channel's text,
// else `default`, else the §8.7 template); locales use the path-prefix strategy (default locale
// without prefix), entity URLs the channel's F05 URL templates (entity-urls.ts). Entities come
// from their owners' Storefront operations (03 C-24 b), pages from F21's own visibility.

type SitemapType = (typeof SITEMAP_TYPE_VALUES)[number];
/** An entity (URL from the channel's templates) or a page / home (own path). */
type Entry = {
  id: string;
  kind: EntityKind | null;
  values: EntityValues;
  path: string;
  lastmod: string | null;
  /** A custom URL's own values over the type's. */
  priority?: number;
  changefreq?: string;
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

type TypeSettings = { enabled: boolean; priority: number; changefreq: string };
/** The sitemap settings of one channel: §8.6.1 defaults ← `default` ← the channel's override. */
export type EffectiveSitemapConfig = {
  enabled: boolean;
  maxUrlsPerFile: number;
  types: Record<SitemapType, TypeSettings>;
  customUrls: { path: string; priority: number; changefreq: string }[];
  excludePaths: RegExp[];
};

/** `*` matches any characters; the rest is literal. */
const glob = (pattern: string) =>
  new RegExp(
    `^${pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i',
  );

export function effectiveSitemapConfig(
  config: SitemapConfig,
  channelSlug: string,
): EffectiveSitemapConfig {
  const levels: SitemapConfigLevel[] = [config.default ?? {}, config.channels?.[channelSlug] ?? {}];
  const pick = <K extends keyof SitemapConfigLevel>(key: K) =>
    levels.reduce<SitemapConfigLevel[K] | undefined>(
      (value, level) => level[key] ?? value,
      undefined,
    );
  const types = Object.fromEntries(
    TYPES.map((type) => {
      // `custom` holds the home page (`home` in the settings) and the custom URLs.
      const key = type === 'custom' ? 'home' : type;
      const own = levels.map((level) => level.entity_types?.[key] ?? {});
      const base = SITEMAP_DEFAULTS[type];
      return [
        type,
        {
          enabled: own.reduce<boolean>((value, level) => level.enabled ?? value, true),
          priority: own.reduce<number>((value, level) => level.priority ?? value, base.priority),
          changefreq: own.reduce<string>(
            (value, level) => level.changefreq ?? value,
            base.changefreq,
          ),
        },
      ];
    }),
  ) as Record<SitemapType, TypeSettings>;
  return {
    enabled: pick('enabled') ?? true,
    maxUrlsPerFile: pick('max_urls_per_file') ?? MAX_URLS_PER_FILE,
    types,
    customUrls: (pick('custom_urls') ?? []).map((url) => ({
      path: url.path,
      priority: url.priority ?? SITEMAP_DEFAULTS.custom.priority,
      changefreq: url.changefreq ?? SITEMAP_DEFAULTS.custom.changefreq,
    })),
    excludePaths: (pick('exclude_paths') ?? []).map(glob),
  };
}

const TYPES: readonly SitemapType[] = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'custom',
];

const ROBOTS_TEMPLATE = [
  'User-agent: *',
  'Disallow: /cart',
  'Disallow: /checkout',
  'Disallow: /account',
  'Disallow: /search',
  'Disallow: /*?*sort=',
  'Allow: /',
  '',
  'Sitemap: {sitemap_index_url}',
  '',
].join('\n');

/**
 * §8.7: the channel's text, else `default`, else the template; variables substituted and a
 * `Sitemap:` line added when missing while sitemaps are on.
 */
export function renderRobots(
  production: boolean,
  vars: { sitemapIndexUrl: string; storefrontUrl: string },
  options: { text?: string | undefined; sitemaps?: boolean } = {},
): string {
  // BR-F21-50: non-production environments are closed to crawlers.
  if (!production) return 'User-agent: *\nDisallow: /\n';
  const own = options.text?.trim() ? options.text : undefined;
  // The template's own Sitemap line goes when sitemaps are off.
  const source =
    own ??
    (options.sitemaps === false
      ? ROBOTS_TEMPLATE.replace(/\n\nSitemap: .*\n$/, '\n')
      : ROBOTS_TEMPLATE);
  let text = source
    .replaceAll('{sitemap_index_url}', vars.sitemapIndexUrl)
    .replaceAll('{storefront_url}', vars.storefrontUrl);
  if (!text.endsWith('\n')) text += '\n';
  if (options.sitemaps !== false && !/^sitemap:/im.test(text)) {
    text += `\nSitemap: ${vars.sitemapIndexUrl}\n`;
  }
  return text;
}

/** The path of an entry in a locale (exclusions match the default locale's paths). */
function pathIn(urls: Awaited<ReturnType<typeof channelUrls>>, entry: Entry, locale: string) {
  return entry.kind === null ? entry.path : urls.of(entry.kind, entry.values, locale).path;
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

  async function settingsOf(context: OperationContext, channel: StorefrontChannel) {
    const settings = presentSeoSettings(await loadSeoSettings(environmentOf(context).id));
    return { settings, config: effectiveSitemapConfig(settings.sitemap_config, channel.slug) };
  }

  /**
   * The entries of a type after the settings: types switched off are empty, `custom` is the home
   * page (unless off) and the custom URLs, and paths matching `exclude_paths` are left out.
   */
  async function listed(
    type: SitemapType,
    context: OperationContext,
    channel: StorefrontChannel,
    locale: string,
    config: EffectiveSitemapConfig,
    pathOf: (entry: Entry) => string,
  ): Promise<Entry[]> {
    const own = config.types[type];
    let found: Entry[] = [];
    if (own.enabled) found = await entities(type, context, channel, locale);
    if (type === 'custom') {
      found = [
        ...found,
        ...config.customUrls.map((url) => ({
          id: url.path,
          kind: null,
          values: { slug: url.path },
          path: url.path,
          lastmod: null,
          priority: url.priority,
          changefreq: url.changefreq,
        })),
      ];
    }
    if (config.excludePaths.length === 0) return found;
    return found.filter((entry) => {
      const path = pathOf(entry);
      return !config.excludePaths.some((pattern) => pattern.test(path));
    });
  }

  const production = (context: OperationContext) => environmentOf(context).kind === 'production';

  const index: OperationHandler<typeof storefrontSitemapIndex> = async (input, context) => {
    if (!production(context)) return { files: [] };
    const channel = await resolveStorefrontChannel(context, input);
    const { config } = await settingsOf(context, channel);
    if (!config.enabled) return { files: [] };
    const urls = await channelUrls(handlers, context, channel.id);
    const { locales } = urls;
    const wanted = input.locale ? locales.filter((l) => l === input.locale) : locales;
    const size = config.maxUrlsPerFile;
    const files: z.output<typeof storefrontSitemapIndex.output>['files'] = [];
    for (const type of TYPES) {
      // Visibility does not depend on the locale (BR-F21-51); counts come from the default one.
      const found = await listed(type, context, channel, channel.defaultLocale, config, (entry) =>
        pathIn(urls, entry, channel.defaultLocale),
      );
      for (const locale of wanted) {
        for (let n = 0; n * size < found.length; n += 1) {
          const chunk = found.slice(n * size, (n + 1) * size);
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
    const { config } = await settingsOf(context, channel);
    if (!config.enabled) return { entries: [] };
    const urls = await channelUrls(handlers, context, channel.id);
    const locale = input.locale ?? channel.defaultLocale;
    if (!urls.locales.includes(locale)) {
      throw new ApiError({ code: 'LOCALE_NOT_SUPPORTED', field: 'locale' });
    }
    const found = await listed(input.type, context, channel, locale, config, (entry) =>
      pathIn(urls, entry, channel.defaultLocale),
    );
    const size = config.maxUrlsPerFile;
    const chunk = found.slice((input.page - 1) * size, input.page * size);
    const own = config.types[input.type];
    return {
      entries: chunk.map((entry) => {
        const target =
          entry.kind === null
            ? (() => {
                const path = urls.localize(entry.path, locale);
                return { url: urls.baseUrl ? `${urls.baseUrl}${path}` : null, path };
              })()
            : urls.of(entry.kind, entry.values, locale);
        return {
          loc: target.url ?? target.path,
          path: target.path,
          lastmod: entry.lastmod,
          changefreq: entry.changefreq ?? own.changefreq,
          priority: entry.priority ?? own.priority,
        };
      }),
    };
  };

  const robots: OperationHandler<typeof storefrontRobotsTxt> = async (input, context) => {
    const channel = await resolveStorefrontChannel(context, input);
    const { baseUrl } = await channelUrls(handlers, context, channel.id);
    const { settings, config } = await settingsOf(context, channel);
    const text = settings.robots_txt[channel.slug] ?? settings.robots_txt['default'];
    return {
      text: renderRobots(
        production(context),
        { sitemapIndexUrl: `${baseUrl ?? ''}/sitemap.xml`, storefrontUrl: baseUrl ?? '' },
        { text, sitemaps: config.enabled },
      ),
    };
  };

  return { index, entries, robots };
}
