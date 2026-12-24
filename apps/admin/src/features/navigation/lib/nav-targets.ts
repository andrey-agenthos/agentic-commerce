import type { Navigation } from '@commerce/contracts';
import type { MessageDescriptor } from '../../../shared/i18n';
import type { StoreLocation } from '../../dashboard';
import { navSectionMessages } from '../messages';
import { navItemLabel } from './nav-label';
import { navItemHref } from './nav-links';

export type NavTarget = { id: string; label: string; group: string; href: string };

/** Every page the user may open, for the ⌘K command palette: the same items as the sidebar. */
export function navTargets(
  navigation: Navigation,
  location: StoreLocation,
  t: (message: MessageDescriptor) => string,
): NavTarget[] {
  return navigation.sections.flatMap((section) => {
    const sectionMessage = navSectionMessages[section.key];
    const group = sectionMessage ? t(sectionMessage) : section.key;
    return section.items.map((item) => {
      return {
        id: item.key,
        label: navItemLabel(item, t),
        group,
        href: navItemHref(location, item),
      };
    });
  });
}
