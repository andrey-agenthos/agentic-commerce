import {
  ApiError,
  encodePublicId,
  storefrontCategoryGet,
  type RouteResult,
  type storefrontRedirectLookup,
  type storefrontRouteResolve,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';
import type { LayoutStorefrontReads } from '../layouts/storefront-reads.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { channelUrls } from './entity-urls.js';
import type { ContentDependencies } from './ports.js';
import { ENTITY_PREFIX, lookupRedirect, type EntityPathResolver } from './redirects.js';
import { previewedPage } from './page-preview.js';
import { previewPage, visiblePageByPath, visiblePages } from './storefront.js';

// F21 §9.6 Storefront redirect lookup (slice F21.5, MVP part). Entity targets resolve through
// their owners' Storefront reads (03 C-24 b), pages through F21's own visibility; a target not
// visible in the channel falls back to home with 302 (§8.4.3). Entity URLs follow the channel's F05
// URL templates (entity-urls.ts), so a shop with `/kategorija/{category_path}` gets that path.

/**
 * A redirect that answered a shopper counts a hit (§5.8 `hit_count`, `last_hit_at`; US-F21-25).
 * Lookups the storefront serves from its cache are not counted, so the count is a floor.
 */
async function countHit(id: string): Promise<void> {
  await db.execute(sql`update url_redirect set hit_count = hit_count + 1, last_hit_at = now()
    where id = ${id}`);
}

export function storefrontRedirectHandlers(
  deps: ContentDependencies,
  reads: LayoutStorefrontReads,
  handlers: OperationHandlers,
) {
  /** Entity targets of redirects as paths in the channel (visible ones only). */
  async function setup(
    context: OperationContext,
    input: { channel?: string | undefined; locale?: string | undefined },
  ) {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, input);
    const scope = { context, channel: encodePublicId('chn', channel.id), locale: channel.locale };
    const urls = await channelUrls(handlers, context, channel.id);
    const resolve: EntityPathResolver = async (type, rawId, prefix) => {
      const locale = prefix ?? input.locale ?? urls.defaultLocale;
      const own = (path: string) => urls.localize(path, locale);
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
    return { environment, channel, scope, urls, resolve, scopeOf };
  }

  const lookup: OperationHandler<typeof storefrontRedirectLookup> = async (input, context) => {
    const { environment, urls, resolve, scopeOf } = await setup(context, input);
    const found = await lookupRedirect(environment.id, input.path, scopeOf, resolve);
    if (found) {
      await countHit(found.row.id);
      return { redirect: found.result };
    }
    // The channel's own URL form (F05 templates) against rules stored in the default form.
    const canonical = urls.canonical(input.path);
    if (canonical === null) return { redirect: null };
    const again = await lookupRedirect(
      environment.id,
      canonical,
      { ...scopeOf, canonical: true },
      resolve,
    );
    if (!again || again.result.location === input.path.split('?')[0]) return { redirect: null };
    await countHit(again.row.id);
    return { redirect: again.result };
  };

  const NONE = {
    entity: null,
    locale: null,
    canonical_path: null,
    location: null,
    redirect_id: null,
  } as const;
  const redirected = (
    status: number,
    location: string | null,
    redirectId: string | null,
  ): RouteResult =>
    location === null
      ? { ...NONE, type: 'gone', status: 410, redirect_id: redirectId }
      : { ...NONE, type: 'redirect', status, location, redirect_id: redirectId };

  /** §8.4.3 route resolution (slice F21.6, part 2). */
  async function resolveRoute(
    input: Parameters<OperationHandler<typeof storefrontRouteResolve>>[0],
    context: OperationContext,
    countHits: boolean,
  ): Promise<RouteResult> {
    const { environment, channel, scope, urls, resolve, scopeOf } = await setup(context, input);
    const [pathOnly = '/', query = ''] = input.path.split('#')[0]?.split('?') ?? [];
    const requested = pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`;
    const withQuery = (target: string) => (query === '' ? target : `${target}?${query}`);

    // 2. forced redirects win over live entities.
    const forced = await lookupRedirect(environment.id, input.path, scopeOf, resolve, [], 'forced');
    if (forced) {
      if (countHits) await countHit(forced.row.id);
      return redirected(forced.result.status, forced.result.location, forced.result.redirect_id);
    }

    // 1. locale prefix (path-prefix strategy).
    const first = requested.split('/')[1] ?? '';
    const prefixed =
      urls.localeStrategy.strategy === 'path_prefix'
        ? urls.locales.find((locale) => locale.toLowerCase() === first.toLowerCase())
        : undefined;
    const locale = prefixed ?? input.locale ?? urls.defaultLocale;
    const rest = prefixed ? requested.slice(first.length + 1) || '/' : requested;
    const inLocale = { ...scope, locale };
    const entity = (
      type: NonNullable<RouteResult['entity']>['type'],
      id: string | null,
      slug: string | null,
      canonical: string,
    ): RouteResult =>
      canonical.replace(/\/$/, '') !== requested.replace(/\/$/, '') && canonical !== requested
        ? redirected(301, withQuery(canonical), null)
        : {
            ...NONE,
            type: 'entity',
            status: 200,
            entity: { type, id, slug },
            locale,
            canonical_path: canonical,
          };

    // 3. live entities.
    if (rest === '/') return entity('home', null, null, urls.localize('/', locale));
    const matched = urls.match(rest);
    if (matched) {
      switch (matched.kind) {
        case 'product': {
          const found = await reads.product(inLocale, { slug: matched.value });
          if (found) {
            const path = urls.of('product', { slug: found.slug, id: found.id }, locale).path;
            return entity('product', found.id, found.slug, path);
          }
          break;
        }
        case 'category': {
          const handler = handlers.get(storefrontCategoryGet.name);
          let found: { id: string; slug: string; slug_path: string } | null = null;
          if (handler) {
            try {
              found = storefrontCategoryGet.output.parse(
                await handler(
                  parseInput(storefrontCategoryGet.input, { slug_path: matched.value, locale }),
                  {
                    ...context,
                    operation: storefrontCategoryGet.name,
                    response: { append: () => undefined },
                  },
                ),
              );
            } catch (error) {
              if (!(error instanceof ApiError)) throw error;
            }
          }
          if (found) {
            const path = urls.of(
              'category',
              { slug: found.slug, path: found.slug_path },
              locale,
            ).path;
            return entity('category', found.id, found.slug, path);
          }
          break;
        }
        case 'collection': {
          const found = await reads.collection(inLocale, { slug: matched.value });
          if (found) {
            const path = urls.of('collection', { slug: found.slug }, locale).path;
            return entity('collection', found.id, found.slug, path);
          }
          break;
        }
        case 'brand': {
          const found = await reads.brand(inLocale, { slug: matched.value });
          if (found) {
            const path = urls.of('brand', { slug: found.slug }, locale).path;
            return entity('brand', found.id, found.slug, path);
          }
          break;
        }
      }
    }
    const page = await visiblePageByPath(environment.id, rest, { ...channel, locale });
    if (page?.page.path) {
      const own =
        page.matchedLocale === locale
          ? page.page.path
          : (page.page.alternates.find((entry) => entry.locale === locale)?.path ?? page.page.path);
      return entity('page', page.page.id, page.page.slug, urls.localize(own, locale));
    }

    // A page a preview token opens, at its own path (§8.4.3 `valid_preview`).
    if (input.preview_token !== undefined) {
      const draft = await previewPage(
        await previewedPage(deps, environment.id, channel.id, input.preview_token),
        { ...channel, locale },
      );
      if (draft.path === rest.replace(/\/$/, '')) {
        return entity('page', draft.id, draft.slug, urls.localize(draft.path, locale));
      }
    }

    // 4–6. the other redirect rules, also in the default URL form of the channel.
    const found =
      (await lookupRedirect(environment.id, input.path, scopeOf, resolve, [], 'rest')) ??
      (urls.canonical(input.path) === null
        ? null
        : await lookupRedirect(
            environment.id,
            urls.canonical(input.path) as string,
            { ...scopeOf, canonical: true },
            resolve,
            [],
            'rest',
          ));
    if (found && found.result.location !== requested) {
      if (countHits) await countHit(found.row.id);
      return redirected(found.result.status, found.result.location, found.result.redirect_id);
    }
    return { ...NONE, type: 'not_found', status: 404 };
  }

  const route: OperationHandler<typeof storefrontRouteResolve> = (input, context) =>
    resolveRoute(input, context, true);
  /** The same resolution without counting hits, for `content.route_debug` (F21.15). */
  const debugRoute = (
    input: Parameters<OperationHandler<typeof storefrontRouteResolve>>[0],
    context: OperationContext,
  ) => resolveRoute(input, context, false);
  return { lookup, route, debugRoute };
}
