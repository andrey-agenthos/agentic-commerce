import { encodePublicId, type storefrontRedirectLookup } from '@commerce/contracts';
import { environmentOf } from '../attributes/support.js';
import type { OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import type { LayoutStorefrontReads } from '../layouts/storefront-reads.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { channelUrls, localized } from './entity-urls.js';
import type { ContentDependencies } from './ports.js';
import { ENTITY_PREFIX, lookupRedirect, type EntityPathResolver } from './redirects.js';
import { visiblePages } from './storefront.js';

// F21 §9.6 Storefront redirect lookup (slice F21.5, MVP part). Entity targets resolve through
// their owners' Storefront reads (03 C-24 b), pages through F21's own visibility; a target not
// visible in the channel falls back to home with 302 (§8.4.3). Entity URLs follow the channel's F05
// URL templates (entity-urls.ts), so a shop with `/kategorija/{category_path}` gets that path.

export function storefrontRedirectHandlers(
  deps: ContentDependencies,
  reads: LayoutStorefrontReads,
  handlers: OperationHandlers,
) {
  const lookup: OperationHandler<typeof storefrontRedirectLookup> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, input);
    const scope = { context, channel: encodePublicId('chn', channel.id), locale: channel.locale };
    const urls = await channelUrls(handlers, context, channel.id);
    const resolve: EntityPathResolver = async (type, rawId, prefix) => {
      const locale = prefix ?? input.locale ?? urls.defaultLocale;
      const own = (path: string) => localized(path, locale, urls.defaultLocale);
      if (type === 'home') return own('/');
      if (rawId === null) return null;
      const id = encodePublicId(ENTITY_PREFIX[type] ?? 'ent', rawId);
      switch (type) {
        case 'product': {
          const found = await reads.product(scope, { id });
          return found ? urls.of('product', { slug: found.slug, id }, locale).path : null;
        }
        case 'category': {
          const found = await reads.category(scope, { id });
          return found
            ? urls.of('category', { slug: found.slug, path: found.slug_path }, locale).path
            : null;
        }
        case 'collection': {
          const found = await reads.collection(scope, { id });
          return found ? urls.of('collection', { slug: found.slug }, locale).path : null;
        }
        case 'brand': {
          const found = await reads.brand(scope, { id });
          return found ? urls.of('brand', { slug: found.slug }, locale).path : null;
        }
        case 'page': {
          const pages = await visiblePages(environment.id, [rawId], channel);
          const path = pages.get(rawId)?.path;
          return path ? own(path) : null;
        }
        default:
          return null;
      }
    };
    const scopeOf = {
      channelId: channel.id,
      locale: input.locale ?? null,
      isLocale: (segment: string) => deps.locales.isTranslatable(segment),
    };
    const found = await lookupRedirect(environment.id, input.path, scopeOf, resolve);
    if (found) return { redirect: found.result };
    // The channel's own URL form (F05 templates) against rules stored in the default form.
    const canonical = urls.canonical(input.path);
    if (canonical === null) return { redirect: null };
    const again = await lookupRedirect(environment.id, canonical, scopeOf, resolve);
    if (again?.result.location === input.path.split('?')[0]) return { redirect: null };
    return { redirect: again?.result ?? null };
  };
  return { lookup };
}
