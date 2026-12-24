import type { NavItem } from '@commerce/contracts';
import { storeHref, type StoreLocation } from '../../dashboard';

/** Where an item opens: its route, or the upsell page when the plan lacks the feature (BR-F25-02). */
export function navItemHref(location: StoreLocation, item: NavItem): string {
  if (item.upsell && item.plan_feature) {
    return storeHref(location, `/upgrade/${encodeURIComponent(item.plan_feature)}`);
  }
  // The personal account is not part of a store: `/account/…` carries the environment as a query (F25 12.2).
  if (item.route.startsWith('/account/')) return `${item.route}?env=${location.envSlug}`;
  return storeHref(location, item.route === '/' ? '' : item.route);
}

/**
 * The deepest item whose route is a prefix of the current path wins (`/orders` is active on
 * `/orders/ord_1`). A page under an item (`/vouchers` under Discounts) makes that item active.
 */
export function activeItemKey(
  items: readonly NavItem[],
  location: StoreLocation,
  pathname: string,
): string | null {
  const base = storeHref(location);
  let best: { key: string; length: number } | null = null;
  for (const item of items) {
    for (const page of [item, ...item.children]) {
      const route = page.route.split('?')[0] ?? '';
      if (route.startsWith('/account/')) continue;
      const target = route === '/' ? base : `${base}${route}`;
      const matches =
        route === '/'
          ? pathname === base
          : pathname === target || pathname.startsWith(`${target}/`);
      if (matches && (best === null || target.length > best.length)) {
        best = { key: item.key, length: target.length };
      }
    }
  }
  return best?.key ?? null;
}

/** The Settings page or any page under it: the sidebar's one Settings link is active on all of them. */
export function isSettingsPath(location: StoreLocation, pathname: string): boolean {
  const base = storeHref(location, '/settings');
  return pathname === base || pathname.startsWith(`${base}/`);
}
