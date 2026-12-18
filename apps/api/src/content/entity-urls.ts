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

// Storefront URLs of linked entities for F21 (menus, redirects, sitemaps). Until F21.4 stores
// `url_patterns`, the channel's F05 URL templates (§5.2.1, `effective_url_templates`) decide:
// a channel with a `category` template gets e.g. `/sr/kategorija/{category_path}`. Without a
// template the §8.3.1 defaults apply. The path-prefix locale strategy (default locale without
// prefix) applies to defaults and to templates without a `{locale}` / `{locale_short}`
// placeholder. Brands have no F05 template key and always use the default.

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

/** The locale prefix of the path-prefix strategy. */
export function localized(path: string, locale: string, defaultLocale: string): string {
  if (locale.toLowerCase() === defaultLocale.toLowerCase()) return path;
  const prefix = `/${locale.toLowerCase()}`;
  return path === '/' ? prefix : `${prefix}${path}`;
}

export type ChannelUrls = {
  baseUrl: string | null;
  locales: string[];
  defaultLocale: string;
  /** The URL and path of an entity in a locale of the channel. */
  of: (kind: EntityKind, entity: EntityValues, locale: string) => EntityUrl;
  /**
   * A storefront path in the §8.3.1 default form (`/kategorija/a/b` → `/c/a/b` when the
   * channel's category template is `{base_url}/kategorija/{category_path}`), so redirects stored
   * against default paths (automatic ones, BR-F21-44) match the channel's own URLs. Null when no
   * template prefix matches. A leading locale segment is kept.
   */
  canonical: (path: string) => string | null;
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
  const production = environmentOf(context).kind === 'production';
  const baseUrl = channel.storefront_base_url;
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
        const path = localized(
          `${parsed.pathname}${parsed.search}`,
          locale,
          channel.default_locale,
        );
        return { url: `${parsed.origin}${path}`, path };
      }
    }
    const path = localized(DEFAULTS[kind](entity), locale, channel.default_locale);
    return { url: baseUrl ? `${baseUrl}${path}` : null, path };
  };
  const locales = channel.locales.length > 0 ? channel.locales : [channel.default_locale];

  // Template prefix → default prefix, for templates of the form `{base_url}/<prefix>{value}`.
  const prefixes: [string, string][] = [];
  for (const kind of ['product', 'category', 'collection'] as const) {
    const key = TEMPLATE_KEY[kind];
    const template = key ? channel.effective_url_templates[key] : undefined;
    if (!key || !template || /\{locale(_short)?\}/.test(template)) continue;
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

  return { baseUrl, locales, defaultLocale: channel.default_locale, of, canonical };
}
