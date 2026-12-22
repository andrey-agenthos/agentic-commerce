import {
  ApiError,
  channelGet,
  encodePublicId,
  renderUrlTemplate,
  type UrlTemplateKey,
} from '@commerce/contracts';
import { environmentOf } from '../attributes/support.js';
import { CATEGORY_ROUTE_PREFIX } from '../categories/ports.js';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { loadSeoSettings, urlPatternsOf } from './seo-settings.js';
import { literalPrefix, renderPattern } from './seo-templates.js';

// Storefront URLs of linked entities for F21 (menus, redirects, sitemaps, SEO meta). The
// channel's F05 URL templates (§5.2.1, `effective_url_templates`) decide first: a channel with a
// `category` template gets e.g. `/sr/kategorija/{category_path}`. Without one the F21.4
// `url_patterns` of `seo_settings` apply (the §8.3.1 defaults until changed). The locale strategy
// of the settings (`path_prefix`, default locale without prefix unless `prefix_default_locale`;
// or `none`) applies to patterns and to templates without a `{locale}` / `{locale_short}`
// placeholder. Brands have no F05 template key. Redirects are stored against the default form.

export type EntityKind = 'product' | 'category' | 'collection' | 'brand' | 'page';
export type EntityValues = { slug: string; path?: string | undefined; id?: string | undefined };
export type EntityUrl = { url: string | null; path: string };

const DEFAULTS: Record<EntityKind, (v: EntityValues) => string> = {
  product: (v) => `/products/${v.slug}`,
  category: (v) => `${CATEGORY_ROUTE_PREFIX}${v.path ?? v.slug}`,
  collection: (v) => `/collections/${v.slug}`,
  brand: (v) => `/brands/${v.slug}`,
  page: (v) => v.path ?? `/${v.slug}`,
};

const TEMPLATE_KEY: Partial<Record<EntityKind, UrlTemplateKey>> = {
  product: 'product',
  category: 'category',
  collection: 'collection',
};

function values(kind: EntityKind, v: EntityValues): Record<string, string> {
  switch (kind) {
    case 'product':
      return { product_slug: v.slug, ...(v.id ? { product_id: v.id } : {}) };
    case 'category':
      return { category_slug: v.slug, category_path: v.path ?? v.slug };
    case 'collection':
      return { collection_slug: v.slug };
    case 'brand':
    case 'page':
      return {};
  }
}

/** How the locale shows in a path (F21.4 `locale_url_strategy`, `prefix_default_locale`). */
export type LocaleStrategy = { strategy: 'none' | 'path_prefix'; prefixDefault: boolean };
const PATH_PREFIX: LocaleStrategy = { strategy: 'path_prefix', prefixDefault: false };

/** The locale prefix of the path-prefix strategy. */
export function localized(
  path: string,
  locale: string,
  defaultLocale: string,
  strategy: LocaleStrategy = PATH_PREFIX,
): string {
  if (strategy.strategy === 'none') return path;
  if (!strategy.prefixDefault && locale.toLowerCase() === defaultLocale.toLowerCase()) return path;
  const prefix = `/${locale.toLowerCase()}`;
  return path === '/' ? prefix : `${prefix}${path}`;
}

export type ChannelUrls = {
  baseUrl: string | null;
  locales: string[];
  defaultLocale: string;
  /** The locale strategy of the environment's SEO settings. */
  localeStrategy: LocaleStrategy;
  /** Root-relative path of a page path or `/` in a locale. */
  localize: (path: string, locale: string) => string;
  /** The URL and path of an entity in a locale of the channel. */
  of: (kind: EntityKind, entity: EntityValues, locale: string) => EntityUrl;
  /**
   * A storefront path in the §8.3.1 default form (`/kategorija/a/b` → `/c/a/b` when the
   * channel's category template is `{base_url}/kategorija/{category_path}`), so redirects stored
   * against default paths (automatic ones, BR-F21-44) match the channel's own URLs. Null when no
   * template prefix matches. A leading locale segment is kept.
   */
  canonical: (path: string) => string | null;
  /**
   * §8.4.3 step 3: the entity a path (without locale prefix) names by its URL form, the
   * channel's F05 template or else the `url_patterns` of the settings. Only forms that end in
   * the slug (or the category path) are matched; pages are matched by the caller.
   */
  match: (path: string) => { kind: Exclude<EntityKind, 'page'>; value: string } | null;
};

const MARK = 'zz0entity0zz';

/** The URL builder of a channel, from its F05 settings (`channel.get`, 03 C-27). */
export async function channelUrls(
  handlers: OperationHandlers,
  context: OperationContext,
  channelId: string,
): Promise<ChannelUrls> {
  const handler = handlers.get(channelGet.name);
  if (!handler) throw new ApiError({ code: 'INTERNAL' });
  const channel = channelGet.output.parse(
    await handler(
      { id: encodePublicId('chn', channelId) },
      { ...context, operation: channelGet.name, response: { append: () => undefined } },
    ),
  );
  const environment = environmentOf(context);
  const production = environment.kind === 'production';
  const baseUrl = channel.storefront_base_url;
  const settings = await loadSeoSettings(environment.id);
  const patterns = urlPatternsOf(settings);
  const localeStrategy: LocaleStrategy = {
    strategy: settings.locale_url_strategy === 'none' ? 'none' : 'path_prefix',
    prefixDefault: settings.prefix_default_locale,
  };
  const localize = (path: string, locale: string) =>
    localized(path, locale, channel.default_locale, localeStrategy);
  /** The pattern path of an entity (pages keep their own path). */
  const patternPath = (kind: EntityKind, v: EntityValues): string =>
    kind === 'page'
      ? DEFAULTS.page(v)
      : renderPattern(patterns[kind] ?? '', {
          slug: v.slug,
          path: v.path ?? v.slug,
          id: v.id,
        });
  const of = (kind: EntityKind, entity: EntityValues, locale: string): EntityUrl => {
    const key = TEMPLATE_KEY[kind];
    const template = key ? channel.effective_url_templates[key] : undefined;
    if (key && template) {
      const rendered = renderUrlTemplate(
        key,
        template,
        { baseUrl, channelSlug: channel.slug, locale, values: values(kind, entity) },
        { production },
      );
      if (rendered.ok) {
        const parsed = new URL(rendered.url);
        if (/\{locale(_short)?\}/.test(template)) {
          return { url: rendered.url, path: `${parsed.pathname}${parsed.search}` };
        }
        const path = localize(`${parsed.pathname}${parsed.search}`, locale);
        return { url: `${parsed.origin}${path}`, path };
      }
    }
    const path = localize(patternPath(kind, entity), locale);
    return { url: baseUrl ? `${baseUrl}${path}` : null, path };
  };
  const locales = channel.locales.length > 0 ? channel.locales : [channel.default_locale];

  // Template prefix → default prefix, for templates of the form `{base_url}/<prefix>{value}`.
  const prefixes: [string, string][] = [];
  for (const kind of ['product', 'category', 'collection'] as const) {
    const key = TEMPLATE_KEY[kind];
    const template = key ? channel.effective_url_templates[key] : undefined;
    if (!key || !template) continue;
    if (/\{locale(_short)?\}/.test(template)) continue;
    const rendered = renderUrlTemplate(
      key,
      template,
      {
        baseUrl: baseUrl ?? 'https://storefront.invalid',
        channelSlug: channel.slug,
        values: values(kind, { slug: MARK, path: MARK, id: MARK }),
      },
      { production: false },
    );
    if (!rendered.ok) continue;
    const pathname = new URL(rendered.url).pathname;
    const at = pathname.indexOf(MARK);
    if (at <= 0 || at + MARK.length !== pathname.length) continue;
    const own = pathname.slice(0, at);
    const standard = DEFAULTS[kind]({ slug: '', path: '' });
    if (own !== standard) prefixes.push([own, standard]);
  }
  // Stored patterns of kinds without an F05 template map back the same way.
  for (const kind of ['product', 'category', 'collection', 'brand'] as const) {
    const key = TEMPLATE_KEY[kind];
    if (key && channel.effective_url_templates[key]) continue;
    const pattern = patterns[kind] ?? '';
    if (!/^[^{]*\{(slug|path)\}$/.test(pattern)) continue;
    const own = literalPrefix(pattern);
    const standard = DEFAULTS[kind]({ slug: '', path: '' });
    if (own !== standard) prefixes.push([own, standard]);
  }
  const canonical = (path: string): string | null => {
    const first = path.split('/')[1] ?? '';
    const locale = locales.find((l) => l.toLowerCase() === first.toLowerCase());
    const head = locale ? `/${first}` : '';
    const rest = locale ? path.slice(head.length) || '/' : path;
    for (const [own, standard] of prefixes) {
      if (rest.startsWith(own) && rest.length > own.length) {
        return `${head}${standard}${rest.slice(own.length)}`;
      }
    }
    return null;
  };

  // The literal prefix of each kind's own URL form, longest first (§8.4.3 "literal-prefix
  // patterns first").
  const own: [Exclude<EntityKind, 'page'>, string][] = [];
  for (const kind of ['product', 'category', 'collection', 'brand'] as const) {
    const key = TEMPLATE_KEY[kind];
    const template = key ? channel.effective_url_templates[key] : undefined;
    if (key && template) {
      if (/\{locale(_short)?\}/.test(template)) continue;
      const rendered = renderUrlTemplate(
        key,
        template,
        {
          baseUrl: baseUrl ?? 'https://storefront.invalid',
          channelSlug: channel.slug,
          values: values(kind, { slug: MARK, path: MARK, id: MARK }),
        },
        { production: false },
      );
      if (!rendered.ok) continue;
      const pathname = new URL(rendered.url).pathname;
      const at = pathname.indexOf(MARK);
      if (at > 0 && at + MARK.length === pathname.length) own.push([kind, pathname.slice(0, at)]);
      continue;
    }
    const pattern = patterns[kind] ?? '';
    if (/^[^{]*\{(slug|path)\}$/.test(pattern)) own.push([kind, literalPrefix(pattern)]);
  }
  own.sort((a, b) => b[1].length - a[1].length);
  const match = (path: string) => {
    for (const [kind, prefix] of own) {
      if (prefix === '/' || !path.startsWith(prefix) || path.length <= prefix.length) continue;
      const value = path.slice(prefix.length).replace(/\/$/, '');
      if (value === '' || (kind !== 'category' && value.includes('/'))) continue;
      return { kind, value: decodeURIComponent(value) };
    }
    return null;
  };

  return {
    match,
    baseUrl,
    locales,
    defaultLocale: channel.default_locale,
    localeStrategy,
    localize,
    of,
    canonical,
  };
}
