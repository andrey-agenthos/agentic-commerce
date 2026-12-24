import type { NavItem } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { navUiMessages } from '../messages';

/** What follows an item's label: the Upgrade tag, or the badge count. */
export function NavMarker({ item }: { item: NavItem }) {
  const t = useT();
  if (item.upsell) {
    return (
      <span className="border-border-strong rounded-sm border px-1 text-[11px]">
        {t(navUiMessages.upgrade)}
      </span>
    );
  }
  if (!item.badge) return null;
  return (
    <span className="num bg-subtle text-muted-fg rounded-full px-1.5">
      {item.badge.capped
        ? t(navUiMessages.badgeCapped, { count: item.badge.count })
        : item.badge.count}
    </span>
  );
}
