import {
  ApiError,
  decodePublicId,
  mediaAssets,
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
import { parseInput } from '../gateway/invoke.js';
import { CATEGORY_ROUTE_PREFIX } from '../categories/ports.js';
import { resolveStorefrontChannel, type StorefrontChannel } from '../storefront/channel.js';
import {
  channelUrls,
  type ChannelUrls,
  type EntityKind,
  type EntityUrl,
  type EntityValues,
} from './entity-urls.js';
import type { ProductStock } from './product-stock.js';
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
  /** The entity's own canonical URL; one elsewhere keeps it out (BR-F21-51). */
  canonical?: string | null | undefined;
  /** The picture: its URL, or the asset to read it from. */
  image?: { url: string; title: string | null } | { asset: string } | null | undefined;
  /** A custom URL's own values over the type's. */
  priority?: number;
  changefreq?: string;
};

export const MAX_URLS_PER_FILE = 10_000;
/** Entities read per type, so one request stays bounded (§8.6.2 index ≤ 50 000 files). */
const MAX_ENTITIES = 100_000;
/** Products whose stock is asked at once. */
const STOCK_BATCH = 500;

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
  excludeOutOfStock: boolean;
  images: boolean;
  alternates: boolean;
  /** Page types in the sitemap by raw id; null is every type. */
  pageTypes: string[] | null;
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
  const pageTypes = levels.reduce<string[] | null>((value, level) => {
    const own = level.entity_types?.page?.page_type_ids;
    return own === undefined ? value : own;
  }, null);
  return {
    enabled: pick('enabled') ?? true,
    maxUrlsPerFile: pick('max_urls_per_file') ?? MAX_URLS_PER_FILE,
    excludeOutOfStock: pick('exclude_out_of_stock') ?? false,
    images: pick('include_images') ?? true,
    alternates: pick('include_alternates') ?? true,
    pageTypes:
      pageTypes?.flatMap((id) => {
        const raw = decodePublicId('ptp', id);
        return raw === undefined ? [] : [raw];
      }) ?? null,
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

/** The URL and path of an entry; `prefix: false` keeps an own path without its locale prefix. */
function targetOf(urls: ChannelUrls, entry: Entry, locale: string, prefix = true): EntityUrl {
  if (entry.kind !== null) return urls.of(entry.kind, entry.values, locale);
  const path = prefix ? urls.localize(entry.path, locale) : entry.path;
  return { url: urls.baseUrl ? `${urls.baseUrl}${path}` : null, path };
}

/** Entity lists of sitemaps are read again after this long (§8.6.2: files change in 15 minutes). */
const CACHE_MS = Number(process.env['SITEMAP_CACHE_SECONDS'] ?? 900) * 1000;
/** Entries held in memory over all lists; the oldest lists go first. */
const CACHE_ENTRIES = 300_000;

/** The entity lists of sitemap files, so an index and its files read the catalog once. */
export class EntityCache<T> {
  private readonly held = new Map<string, { at: number; list: Promise<T[]>; size: number }>();

  constructor(
    private readonly ttl = CACHE_MS,
    private readonly max = CACHE_ENTRIES,
    private readonly now = () => Date.now(),
  ) {}

  read(key: string, load: () => Promise<T[]>): Promise<T[]> {
    const found = this.held.get(key);
    if (found && this.now() - found.at < this.ttl) return found.list;
    const entry = { at: this.now(), list: load(), size: 0 };
    this.held.delete(key);
    if (this.ttl <= 0) return entry.list;
    this.held.set(key, entry);
    entry.list.then(
      (list) => {
        entry.size = list.length;
        this.trim();
      },
      () => {
        if (this.held.get(key) === entry) this.held.delete(key);
      },
    );
    return entry.list;
  }

  private trim() {
    let total = 0;
    for (const entry of this.held.values()) total += entry.size;
    for (const [key, entry] of this.held) {
      if (total <= this.max && this.now() - entry.at < this.ttl) return;
      this.held.delete(key);
      total -= entry.size;
    }
  }
}

const byId = (a: Entry, b: Entry) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function sitemapHandlers(
  handlers: OperationHandlers,
  stock: ProductStock,
  cache: EntityCache<Entry> = new EntityCache(),
) {
  async function call<O extends Operation>(
    operation: O,
    input: z.input<O['input']>,
    context: OperationContext,
  ): Promise<z.output<O['output']>> {
    const handler = handlers.get(operation.name);
    if (!handler) throw new ApiError({ code: 'INTERNAL' });
    const value = await handler(parseInput(operation.input, input), {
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

  /** The products (public ids) that can be bought in the channel now, asked in parts. */
  async function available(ids: readonly string[], environmentId: string, channelId: string) {
    const raw = new Map(
      ids.flatMap((id) => {
        const uuid = decodePublicId('prd', id);
        return uuid === undefined ? [] : [[uuid, id] as const];
      }),
    );
    const uuids = [...raw.keys()];
    const out = new Set<string>();
    for (let at = 0; at < uuids.length; at += STOCK_BATCH) {
      const part = uuids.slice(at, at + STOCK_BATCH);
      for (const id of await stock.available(environmentId, part, channelId)) {
        out.add(raw.get(id) ?? '');
      }
    }
    return out;
  }

  /** The visible entities of a type in the channel and locale, ordered by id. */
  async function load(
    type: SitemapType,
    context: OperationContext,
    channel: StorefrontChannel,
    locale: string,
    config: EffectiveSitemapConfig,
  ): Promise<Entry[]> {
    const environment = environmentOf(context);
    const scope = { channel: channel.slug, locale };
    switch (type) {
      case 'product': {
        const items = await all((after) =>
          call(
            storefrontProductList,
            {
              ...scope,
              first: 100,
              ...(config.excludeOutOfStock ? { filter: { in_stock: true } } : {}),
              ...(after ? { after } : {}),
            },
            context,
          ),
        );
        const sellable = config.excludeOutOfStock
          ? await available(
              items.map((p) => p.id),
              environment.id,
              channel.id,
            )
          : null;
        return items
          .filter((p) => p.noindex !== true && sellable?.has(p.id) !== false)
          .map((p) => ({
            id: p.id,
            kind: 'product' as const,
            values: { slug: p.slug, id: p.id },
            path: '',
            lastmod: p.updated_at,
            canonical: p.canonical_url,
            image: p.thumbnail ? { url: p.thumbnail.url, title: p.thumbnail.alt } : null,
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
            if (node.noindex !== true) {
              out.push({
                id: node.id,
                kind: 'category',
                values: { slug: node.slug, path },
                path: '',
                lastmod: null,
                canonical: node.canonical_url,
              });
            }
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
          .filter((c) => !c.seo.noindex)
          .map((c) => ({
            id: c.id,
            kind: 'collection' as const,
            values: { slug: c.slug },
            path: '',
            lastmod: null,
            canonical: c.seo.canonical_url,
            image: c.background_image ? { asset: c.background_image.asset_id } : null,
          }))
          .sort(byId);
      }
      case 'brand': {
        const items = await all((after) =>
          call(storefrontBrandList, { ...scope, first: 100, ...(after ? { after } : {}) }, context),
        );
        return items
          .filter((b) => !b.seo.noindex)
          .map((b) => ({
            id: b.id,
            kind: 'brand' as const,
            values: { slug: b.slug },
            path: '',
            lastmod: null,
            canonical: b.seo.canonical_url,
          }))
          .sort(byId);
      }
      case 'page': {
        const ids = await sitemapPageIds(environment.id, channel.id, config.pageTypes);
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
              canonical: page.seo.canonical_url,
              image: page.seo.og_image_asset_id ? { asset: page.seo.og_image_asset_id } : null,
            });
          }
        }
        return out;
      }
      case 'custom':
        return [{ id: 'home', kind: null, values: { slug: 'home' }, path: '/', lastmod: null }];
    }
  }

  /** The entities of a type, held for a while (§8.6.2); a change of the settings reads them again. */
  function entities(
    type: SitemapType,
    context: OperationContext,
    channel: StorefrontChannel,
    locale: string,
    config: EffectiveSitemapConfig,
  ): Promise<Entry[]> {
    const { excludeOutOfStock, pageTypes } = config;
    const key = [environmentOf(context).id, channel.id, type, locale];
    return cache.read(JSON.stringify([...key, excludeOutOfStock, pageTypes]), () =>
      load(type, context, channel, locale, config),
    );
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
    urls: ChannelUrls,
  ): Promise<Entry[]> {
    const own = config.types[type];
    let found: Entry[] = [];
    if (own.enabled) found = await entities(type, context, channel, locale, config);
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
    return found.filter((entry) => {
      if (entry.canonical) {
        const own = targetOf(urls, entry, locale);
        if (![own.url, own.path].includes(entry.canonical)) return false;
      }
      if (config.excludePaths.length === 0) return true;
      const path = targetOf(urls, entry, channel.defaultLocale, false).path;
      return !config.excludePaths.some((pattern) => pattern.test(path));
    });
  }

  const production = (context: OperationContext) => environmentOf(context).kind === 'production';

  /**
   * §8.6.4 of an entry: its URL in every locale it is listed in (each with its own slug) and
   * `x-default`; none when there is only one.
   */
  async function alternatesOf(
    type: SitemapType,
    context: OperationContext,
    channel: StorefrontChannel,
    config: EffectiveSitemapConfig,
    urls: ChannelUrls,
  ): Promise<(entry: Entry) => { hreflang: string; href: string }[]> {
    if (!config.alternates || urls.locales.length < 2) return () => [];
    const byLocale: { locale: string; entries: Map<string, Entry> }[] = [];
    for (const locale of urls.locales) {
      const found = await listed(type, context, channel, locale, config, urls);
      byLocale.push({ locale, entries: new Map(found.map((entry) => [entry.id, entry])) });
    }
    return (entry) => {
      const found = byLocale.flatMap(({ locale, entries: held }) => {
        const other = held.get(entry.id);
        if (!other) return [];
        const target = targetOf(urls, other, locale);
        return [{ hreflang: locale, href: target.url ?? target.path }];
      });
      if (new Set(found.map(({ href }) => href)).size < 2) return [];
      const main = found.find(({ hreflang }) => hreflang === channel.defaultLocale);
      return main ? [...found, { hreflang: 'x-default', href: main.href }] : found;
    };
  }

  /** The picture of each entry; paths without a host are served on the storefront's domain. */
  async function imagesOf(
    chunk: readonly Entry[],
    urls: ChannelUrls,
    context: OperationContext,
    locale: string,
  ): Promise<(entry: Entry) => { loc: string; title: string | null }[]> {
    const ids = [
      ...new Set(chunk.flatMap(({ image }) => (image && 'asset' in image ? [image.asset] : []))),
    ];
    const assets = new Map<string, { url: string; title: string | null }>();
    for (let at = 0; at < ids.length; at += 100) {
      const { items } = await call(mediaAssets, { ids: ids.slice(at, at + 100), locale }, context);
      for (const asset of items) assets.set(asset.id, { url: asset.url, title: asset.alt });
    }
    return ({ image }) => {
      const found = image && 'asset' in image ? assets.get(image.asset) : image;
      if (!found) return [];
      const loc = found.url.startsWith('/') ? `${urls.baseUrl ?? ''}${found.url}` : found.url;
      return [{ loc, title: found.title }];
    };
  }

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
      const found = await listed(type, context, channel, channel.defaultLocale, config, urls);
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
    const found = await listed(input.type, context, channel, locale, config, urls);
    const size = config.maxUrlsPerFile;
    const chunk = found.slice((input.page - 1) * size, input.page * size);
    const own = config.types[input.type];
    const alternates = await alternatesOf(input.type, context, channel, config, urls);
    const images = config.images ? await imagesOf(chunk, urls, context, locale) : () => [];
    return {
      entries: chunk.map((entry) => {
        const target = targetOf(urls, entry, locale);
        return {
          loc: target.url ?? target.path,
          path: target.path,
          lastmod: entry.lastmod,
          changefreq: entry.changefreq ?? own.changefreq,
          priority: entry.priority ?? own.priority,
          alternates: alternates(entry),
          images: images(entry),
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
