import type { Navigation, NavItem } from '@commerce/contracts';
import { useLocation, useRouter } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { cn, useSidebar } from '../../../shared/ui';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { activeItemKey, navItemHref } from '../lib/nav-links';
import { navIcon, sectionIcon } from '../lib/nav-icons';
import { navItemMessages, navSectionMessages, navUiMessages } from '../messages';
import type { StoreLocation } from '../../dashboard';

type NavSidebarProps = { navigation: Navigation; location: StoreLocation };

/**
 * The grouped navigation inside the dark sidebar (F25 12.2; design README §2): group labels, items
 * with icons, badges and Upgrade tags. The active item is a lighter tile with a glowing accent dot.
 * In the 56 px rail only the icons remain.
 */
export function NavSidebar({ navigation, location }: NavSidebarProps) {
  const t = useT();
  const router = useRouter();
  const { pathname } = useLocation();
  const { collapsed } = useSidebar();
  // Sections the user opened; every section starts folded. In the icon rail nothing is folded.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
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
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 [scrollbar-width:thin]"
    >
      {navigation.sections.map((section) => {
        const heading = navSectionMessages[section.key];
        const headingId = `nav-section-${section.key}`;
        const SectionIcon = sectionIcon(section.key);
        const isFolded = !collapsed && section.key !== 'home' && !opened.has(section.key);
        return (
          <section key={section.key} aria-labelledby={headingId} className="mt-3 first:mt-0">
            {section.key === 'home' ? null : (
              <h2 id={headingId} className={cn(collapsed && 'sr-only')}>
                <button
                  type="button"
                  aria-expanded={!isFolded}
                  onClick={() => {
                    const next = new Set(opened);
                    if (isFolded) next.add(section.key);
                    else next.delete(section.key);
                    setOpened(next);
                  }}
                  className="text-muted-fg hover:bg-subtle hover:text-fg flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-sm font-medium"
                >
                  <SectionIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                  <span className="flex-1 truncate text-left">
                    {heading ? t(heading) : section.key}
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    className={cn('size-4 shrink-0 transition-transform', isFolded && '-rotate-90')}
                  />
                </button>
              </h2>
            )}
            <ul
              className={cn(
                'flex flex-col gap-px',
                isFolded && 'hidden',
                // Children sit under the group on a hairline rail.
                !collapsed && section.key !== 'home' && 'border-border mt-px ml-4 border-l pl-2',
              )}
            >
              {section.items.map((item) => {
                const href = navItemHref(location, item);
                // Only top-level entries carry an icon (Home items, section rows); children do not.
                // In the icon rail the hierarchy is gone and the icon is all that remains.
                const Icon = section.key === 'home' || collapsed ? navIcon(item.key) : null;
                const text = label(item);
                return (
                  <li key={item.key}>
                    <a
                      href={href}
                      aria-current={item.key === active ? 'page' : undefined}
                      title={collapsed ? text : undefined}
                      onClick={(event) => {
                        if (event.defaultPrevented || event.button !== 0) return;
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                          return;
                        event.preventDefault();
                        void router.navigate({ href });
                      }}
                      className={cn(
                        'text-muted-fg hover:bg-subtle hover:text-fg aria-[current=page]:bg-bg aria-[current=page]:text-fg group relative flex h-8 items-center gap-2.5 rounded-md px-2 text-sm aria-[current=page]:font-medium',
                        collapsed && 'justify-center',
                      )}
                    >
                      {Icon ? (
                        <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                      ) : null}
                      <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>{text}</span>
                      {item.key === active ? (
                        <span
                          aria-hidden="true"
                          className="bg-accent absolute top-1/2 left-px size-1.5 -translate-y-1/2 rounded-full shadow-[0_0_8px_var(--accent)]"
                        />
                      ) : null}
                      {collapsed ? null : item.upsell ? (
                        <span className="border-border-strong rounded-sm border px-1 text-[11px]">
                          {t(navUiMessages.upgrade)}
                        </span>
                      ) : item.badge ? (
                        <span className="num bg-subtle text-muted-fg rounded-full px-1.5">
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
