import type { Navigation, NavItem } from '@commerce/contracts';
import { storeHref, type StoreLocation } from '../../dashboard';

export type RelatedPages = {
  /** The sidebar item (or settings page) the pages belong to. */
  area: NavItem;
  pages: readonly NavItem[];
  activeKey: string;
};

const pathOf = (item: NavItem) => item.route.split('?')[0] ?? '';

/** True when the URL's query holds everything the item's route asks for (`?tab=audiences`). */
function matchesQuery(item: NavItem, search: URLSearchParams): boolean {
  const query = new URLSearchParams(item.route.split('?')[1] ?? '');
  return [...query].every(([key, value]) => search.get(key) === value);
}

/**
 * The pages that share a sidebar item with the current page (F25 12.2), or null. Only on those
 * pages themselves: a record or a form under them keeps its own header.
 */
export function relatedPages(
  navigation: Navigation,
  location: StoreLocation,
  pathname: string,
  search: string,
): RelatedPages | null {
  const current = pathname.replace(/\/$/, '');
  const query = new URLSearchParams(search);
  for (const area of navigation.sections.flatMap((section) => section.items)) {
    if (area.children.length === 0) continue;
    const named = area.children.some((child) => pathOf(child) === pathOf(area));
    const pages = named ? area.children : [area, ...area.children];
    const here = pages.filter((page) => storeHref(location, pathOf(page)) === current);
    const active = here.find((page) => matchesQuery(page, query)) ?? here[0];
    if (active && pages.length > 1) return { area, pages, activeKey: active.key };
  }
  return null;
}
