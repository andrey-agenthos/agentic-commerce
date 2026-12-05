import type { Navigation, NavItem } from '@commerce/contracts';
import { useLocation, useRouter } from '@tanstack/react-router';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { activeItemKey, navItemHref } from '../lib/nav-links';
import { navItemMessages, navSectionMessages, navUiMessages } from '../messages';
import type { StoreLocation } from '../../dashboard';

type NavSidebarProps = { navigation: Navigation; location: StoreLocation };

/** The store dashboard's left navigation (F25 12.2): sections of permitted items, badges, Upgrade tags. */
export function NavSidebar({ navigation, location }: NavSidebarProps) {
  const t = useT();
  const router = useRouter();
  const { pathname } = useLocation();
  const active = activeItemKey(
    navigation.sections.flatMap((section) => section.items),
    location,
    pathname,
  );

  function label(item: NavItem): string {
    const message: MessageDescriptor | undefined = item.label_key
      ? navItemMessages[item.key]
      : undefined;
    return message ? t(message) : (item.label ?? item.key);
  }

  return (
    <nav
      aria-label={t(navUiMessages.label)}
      className="border-border bg-panel w-60 shrink-0 border-r p-2"
    >
      {navigation.sections.map((section) => {
        const heading = navSectionMessages[section.key];
        const headingId = `nav-section-${section.key}`;
        return (
          <section key={section.key} aria-labelledby={headingId} className="mb-3">
            {section.key === 'home' ? null : (
              <h2 id={headingId} className="text-muted-fg px-2 py-1 text-xs font-medium uppercase">
                {heading ? t(heading) : section.key}
              </h2>
            )}
            <ul>
              {section.items.map((item) => {
                const href = navItemHref(location, item);
                return (
                  <li key={item.key}>
                    <a
                      href={href}
                      aria-current={item.key === active ? 'page' : undefined}
                      onClick={(event) => {
                        if (event.defaultPrevented || event.button !== 0) return;
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                          return;
                        event.preventDefault();
                        void router.navigate({ href });
                      }}
                      className="hover:bg-subtle flex items-center justify-between rounded-md px-2 py-1.5 text-sm aria-[current=page]:bg-subtle aria-[current=page]:font-medium"
                    >
                      <span>{label(item)}</span>
                      {item.upsell ? (
                        <span className="border-border-strong rounded border px-1 text-xs">
                          {t(navUiMessages.upgrade)}
                        </span>
                      ) : item.badge ? (
                        <span className="bg-subtle rounded-full px-1.5 text-xs">
                          {item.badge.capped
                            ? t(navUiMessages.badgeCapped, { count: item.badge.count })
                            : item.badge.count}
                        </span>
                      ) : null}
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </nav>
  );
}
