import type { Navigation, NavItem } from '@commerce/contracts';
import type { MessageDescriptor } from '../../../shared/i18n';
import type { StoreLocation } from '../../dashboard';
import { navSectionMessages, navUiMessages } from '../messages';
import { navItemLabel } from './nav-label';
import { navItemHref } from './nav-links';

export type NavTarget = { id: string; label: string; group: string; href: string };

/** Every page the user may open, for the ⌘K command palette: the sidebar's items and the pages under them. */
export function navTargets(
  navigation: Navigation,
  location: StoreLocation,
  t: (message: MessageDescriptor, values?: Record<string, string>) => string,
): NavTarget[] {
  return navigation.sections.flatMap((section) => {
    const sectionMessage = navSectionMessages[section.key];
    const group = sectionMessage ? t(sectionMessage) : section.key;
    const target = (item: NavItem, label: string): NavTarget => ({
      id: item.key,
      label,
      group,
      href: navItemHref(location, item),
    });
    return section.items.flatMap((item) => {
      const label = navItemLabel(item, t);
      if (section.key === 'settings') {
        // "Coverage" alone says little in a long list: pages of a settings area carry its name.
        return [
          target(item, label),
          ...item.children
            .filter((child) => child.route !== item.route)
            .map((child) =>
              target(
                child,
                t(navUiMessages.areaPage, { area: label, page: navItemLabel(child, t) }),
              ),
            ),
        ];
      }
      return [
        // A parent that only groups its pages (Discounts opens Promotions) would be a duplicate.
        ...(item.children.some((child) => child.route === item.route) ? [] : [target(item, label)]),
        ...item.children.map((child) => target(child, navItemLabel(child, t))),
      ];
    });
  });
}
