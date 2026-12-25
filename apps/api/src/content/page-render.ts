import {
  decodePublicId,
  encodePublicId,
  type PublicAsset,
  type StorefrontPage,
} from '@commerce/contracts';
import {
  FIELD_POLICIES,
  normalizeDocument,
  renderHtml,
  type RenderAsset,
} from '@commerce/rich-text';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import type { LayoutStorefrontReads } from '../layouts/storefront-reads.js';
import { channelUrls } from './entity-urls.js';
import { visiblePages } from './storefront.js';

// F21.11 (part 1): `content_format: html` and `expand_assets` of the Storefront page read
// (§8.1.5). The references come from the stored document (the F21.1 normalizer lists them);
// entity links resolve to their storefront paths in the channel and locale (BR-F21-22: not
// visible → a broken-link marker), assets through F09 `media.assets` (public ones only).

type Channel = { id: string; locale: string; defaultLocale: string };

export type PageExtras = { content_html: string | null; assets: PublicAsset[] | null };

export function pageRenderer(handlers: OperationHandlers, reads: LayoutStorefrontReads) {
  return async function extras(
    page: StorefrontPage,
    channel: Channel,
    environmentId: string,
    context: OperationContext,
    options: { html: boolean; assets: boolean },
  ): Promise<PageExtras> {
    if (!options.html && !options.assets) return { content_html: null, assets: null };
    // A page can be only its attributes (a store): there is nothing to render.
    if (page.content === null) return { content_html: null, assets: options.assets ? [] : null };
    let refs: { assets: string[]; entities: { entity_type: string; id: string }[] } = {
      assets: [],
      entities: [],
    };
    try {
      const normalized = normalizeDocument(page.content, {
        policy: FIELD_POLICIES['page.content'],
        canWriteHtml: true,
      });
      refs = {
        assets: [...new Set(normalized.asset_refs.map((ref) => ref.asset_id))],
        entities: normalized.entity_refs,
      };
    } catch {
      // A document the current rules refuse still renders; it only has no resolved references.
    }
    const scope = { context, channel: encodePublicId('chn', channel.id), locale: channel.locale };
    const assets = refs.assets.length > 0 ? await reads.assets(scope, refs.assets) : new Map();
    if (!options.html) return { content_html: null, assets: [...assets.values()] };

    // The channel's URL builder is read only when the document links to entities.
    const urls = refs.entities.length > 0 ? await channelUrls(handlers, context, channel.id) : null;
    const hrefs = new Map<string, string | null>();
    for (const ref of refs.entities) {
      const key = `${ref.entity_type}:${ref.id}`;
      if (hrefs.has(key)) continue;
      hrefs.set(key, await hrefOf(ref.entity_type, ref.id));
    }
    async function hrefOf(type: string, id: string): Promise<string | null> {
      if (urls === null) return null;
      switch (type) {
        case 'product': {
          const found = await reads.product(scope, { id });
          return found ? urls.of('product', { slug: found.slug, id }, channel.locale).path : null;
        }
        case 'category': {
          const found = await reads.category(scope, { id });
          return found
            ? urls.of('category', { slug: found.slug, path: found.slug_path }, channel.locale).path
            : null;
        }
        case 'collection': {
          const found = await reads.collection(scope, { id });
          return found ? urls.of('collection', { slug: found.slug }, channel.locale).path : null;
        }
        case 'brand': {
          const found = await reads.brand(scope, { id });
          return found ? urls.of('brand', { slug: found.slug }, channel.locale).path : null;
        }
        case 'page': {
          const raw = decodePublicId('pag', id);
          if (raw === undefined) return null;
          const pages = await visiblePages(environmentId, [raw], channel);
          const path = pages.get(raw)?.path;
          return path ? urls.localize(path, channel.locale) : null;
        }
        default:
          return null;
      }
    }
    const html = renderHtml(page.content as Parameters<typeof renderHtml>[0], {
      entityHref: (ref) => hrefs.get(`${ref.entity_type}:${ref.id}`) ?? null,
      asset: (id): RenderAsset | null => {
        const found = assets.get(id) as PublicAsset | undefined;
        return found
          ? { url: found.url, alt: found.alt, width: found.width, height: found.height }
          : null;
      },
    });
    return { content_html: html, assets: options.assets ? [...assets.values()] : null };
  };
}
