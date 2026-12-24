import type { NavItem } from '@commerce/contracts';
import type { MessageDescriptor } from '../../../shared/i18n';
import { navItemMessages } from '../messages';

/** The label of an item: the message of its key, or the text an app gave its own item. */
export function navItemLabel(item: NavItem, t: (message: MessageDescriptor) => string): string {
  const message = item.label_key ? navItemMessages[item.key] : undefined;
  return message ? t(message) : (item.label ?? item.key);
}
