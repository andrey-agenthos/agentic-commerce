import type { Navigation } from '@commerce/contracts';
import type { MessageDescriptor } from '../../../shared/i18n';
import type { StoreLocation } from '../../dashboard';
import { navItemMessages, navSectionMessages } from '../messages';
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
      const message = item.label_key ? navItemMessages[item.key] : undefined;
      return {
        id: item.key,
        label: message ? t(message) : (item.label ?? item.key),
        group,
        href: navItemHref(location, item),
      };
    });
  });
}
