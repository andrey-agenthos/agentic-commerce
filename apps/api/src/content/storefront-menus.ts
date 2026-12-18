import {
  encodePublicId,
  type StorefrontMenuItem,
  type storefrontMenuGet,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema } from '@commerce/db';
import { environmentOf, notFound } from '../attributes/support.js';
import type { OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import type { LayoutStorefrontReads } from '../layouts/storefront-reads.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { channelUrls, localized, type EntityKind, type EntityValues } from './entity-urls.js';
import { itemsOf, mni, mnu, targetOf } from './menus.js';
import { visiblePages } from './storefront.js';

// F21 §9.6 Storefront `menu.get` (slice F21.7, MVP part): BR-F21-32 at request time. Linked
// targets are checked through their owners' Storefront operations (03 C-24 b), pages through
// F21's own visibility. URLs follow the channel's F05 URL templates, else the §8.3.1 defaults
// (entity-urls.ts), until F21.4 stores URL patterns.

type MenuItemRow = schema.MenuItemRow;
type Resolved = { slug: string; name: string; path: string | null };

export function storefrontMenuHandlers(reads: LayoutStorefrontReads, handlers: OperationHandlers) {
  const get: OperationHandler<typeof storefrontMenuGet> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, input);
    const [menu] = await db
      .select()
      .from(schema.menu)
      .where(and(eq(schema.menu.environment_id, environment.id), eq(schema.menu.slug, input.slug)))
      .limit(1);
    if (!menu) throw notFound();
    if (menu.channel_visibility === 'selected' && !menu.channel_ids.includes(channel.id)) {
      throw notFound();
    }
    const now = Date.now();
    const rows = (await itemsOf(menu.id)).filter(
      (row) =>
        row.is_visible &&
        (row.visible_from === null || new Date(row.visible_from).getTime() <= now) &&
        (row.visible_until === null || new Date(row.visible_until).getTime() > now) &&
        (row.channel_visibility === 'all' || row.channel_ids.includes(channel.id)),
    );

    // Targets visible in the channel, by public id.
    const scope = {
      context,
      channel: encodePublicId('chn', channel.id),
      locale: channel.locale,
    };
    const urls = await channelUrls(handlers, context, channel.id);
    const at = (kind: EntityKind, values: EntityValues) =>
      urls.of(kind, values, channel.locale).path;
    const resolved = new Map<string, Resolved>();
    const targets = rows.map(targetOf).filter((target) => target !== null);
    const productIds = targets.filter((t) => t.type === 'product').map((t) => t.id);
    for (const [id, product] of await reads.products(scope, productIds)) {
      resolved.set(id, {
        slug: product.slug,
        name: product.name,
        path: at('product', { slug: product.slug, id }),
      });
    }
    for (const target of targets) {
      if (resolved.has(target.id)) continue;
      if (target.type === 'category') {
        const found = await reads.category(scope, { id: target.id });
        if (found) {
          resolved.set(target.id, {
            slug: found.slug,
            name: found.name,
            path: at('category', { slug: found.slug, path: found.slug_path }),
          });
        }
      } else if (target.type === 'collection') {
        const found = await reads.collection(scope, { id: target.id });
        if (found) {
          resolved.set(target.id, {
            slug: found.slug,
            name: found.name,
            path: at('collection', { slug: found.slug }),
          });
        }
      } else if (target.type === 'brand') {
        const found = await reads.brand(scope, { id: target.id });
        if (found) {
          resolved.set(target.id, {
            slug: found.slug,
            name: found.name,
            path: at('brand', { slug: found.slug }),
          });
        }
      }
    }
    const pageIds = rows.map((row) => row.page_id).filter((id) => id !== null);
    for (const [raw, page] of await visiblePages(environment.id, pageIds, channel)) {
      resolved.set(encodePublicId('pag', raw), {
        slug: page.slug,
        name: page.title,
        path: page.path === null ? null : localized(page.path, channel.locale, urls.defaultLocale),
      });
    }

    // Labels and URLs in the locale.
    const translations =
      channel.locale === channel.defaultLocale || rows.length === 0
        ? []
        : await db
            .select()
            .from(schema.menuItemTranslation)
            .where(
              and(
                inArray(
                  schema.menuItemTranslation.menu_item_id,
                  rows.map((row) => row.id),
                ),
                eq(schema.menuItemTranslation.locale, channel.locale),
                eq(schema.menuItemTranslation.status, 'published'),
              ),
            );
    const translated = new Map(translations.map((t) => [t.menu_item_id, t]));

    const build = (row: MenuItemRow): StorefrontMenuItem | null => {
      const target = targetOf(row);
      const found = target ? resolved.get(target.id) : undefined;
      if (target && !found && menu.hide_unavailable_targets) return null;
      const children = rows
        .filter((child) => child.parent_id === row.id)
        .map(build)
        .filter((child) => child !== null);
      if (row.link_type === 'none' && children.length === 0) return null;
      const t = translated.get(row.id);
      const badge = t?.badge ?? row.badge;
      return {
        id: mni(row.id),
        name: row.use_target_name && found ? found.name : (t?.name ?? row.name),
        url: row.link_type === 'url' ? (t?.url ?? row.url) : (found?.path ?? null),
        link_type: row.link_type,
        target: target && found ? { type: target.type, id: target.id, slug: found.slug } : null,
        open_in_new_tab: row.open_in_new_tab,
        rel: row.rel,
        badge: badge === null ? null : { text: badge, style: row.badge_style },
        image_asset_id:
          row.image_asset_id === null ? null : encodePublicId('ast', row.image_asset_id),
        description: t?.description ?? row.description,
        style_hint: row.style_hint,
        children,
      };
    };
    return {
      id: mnu(menu.id),
      slug: menu.slug,
      name: menu.name,
      locale: channel.locale,
      items: rows
        .filter((row) => row.parent_id === null)
        .map(build)
        .filter((item) => item !== null),
    };
  };
  return { get };
}
