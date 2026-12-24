import type { Navigation, NavItem } from '@commerce/contracts';
import { storeHref, type StoreLocation } from '../../dashboard';

export type RelatedPages = {
  /** `tabs`: the pages are views of one thing (Discounts, Inventory). `menu`: side pages of the area. */
  kind: 'tabs' | 'menu';
  pages: readonly NavItem[];
  activeKey: string;
};

const TABBED: ReadonlySet<string> = new Set(['discounts', 'inventory']);

/**
 * The pages that share a sidebar item with the current page (F25 12.2), or null. Only on those
 * pages themselves: a record or a form under them keeps its own header.
 */
export function relatedPages(
  navigation: Navigation,
  location: StoreLocation,
  pathname: string,
): RelatedPages | null {
  const current = pathname.replace(/\/$/, '');
  for (const item of navigation.sections.flatMap((section) => section.items)) {
    // A route with a query is a tab of the parent page, which shows it already.
    const children = item.children.filter((child) => !child.route.includes('?'));
    if (children.length === 0) continue;
    const pages = children.some((child) => child.route === item.route)
      ? children
      : [item, ...children];
    const active = pages.find((page) => storeHref(location, page.route) === current);
    if (active) {
      return { kind: TABBED.has(item.key) ? 'tabs' : 'menu', pages, activeKey: active.key };
    }
  }
  return null;
}
