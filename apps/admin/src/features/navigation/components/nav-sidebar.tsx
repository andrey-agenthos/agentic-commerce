import type { Navigation, NavItem } from '@commerce/contracts';
import { useLocation } from '@tanstack/react-router';
import { ChevronDown, Settings } from 'lucide-react';
import { useState } from 'react';
import { cn, useSidebar } from '../../../shared/ui';
import { useT } from '../../../shared/i18n';
import { activeItemKey, isSettingsPath, navItemHref } from '../lib/nav-links';
import { navIcon, sectionIcon } from '../lib/nav-icons';
import { navItemLabel } from '../lib/nav-label';
import { navSectionMessages, navUiMessages } from '../messages';
import { storeHref, type StoreLocation } from '../../dashboard';
import { NavAnchor } from './nav-anchor';
import { NavMarker } from './nav-marker';

type NavSidebarProps = { navigation: Navigation; location: StoreLocation };

const linkClass =
  'text-muted-fg hover:bg-subtle hover:text-fg aria-[current=page]:bg-bg aria-[current=page]:text-fg group relative flex h-8 items-center gap-2.5 rounded-md px-2 text-sm aria-[current=page]:font-medium';

/**
 * The grouped navigation inside the dark sidebar (F25 12.2; design README §2): group labels, items
 * with icons, badges and Upgrade tags. The active item is a lighter tile.
 * Setup items (types, attributes) end their section below a divider, quiet and with a gear.
 * Pages under an item (`children`) are not listed: the page header leads to them.
 * Settings is a single link: its pages are the cards of the Settings page.
 * In the 56 px rail only the icons remain.
 */
export function NavSidebar({ navigation, location }: NavSidebarProps) {
  const t = useT();
  const { pathname } = useLocation();
  const { collapsed } = useSidebar();
  // Sections the user opened; every section starts folded. In the icon rail nothing is folded.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const active = activeItemKey(
    navigation.sections.flatMap((section) => section.items),
    location,
    pathname,
  );

  return (
    <nav
      aria-label={t(navUiMessages.label)}
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 [scrollbar-width:thin]"
    >
      {navigation.sections.map((section) => {
        const heading = navSectionMessages[section.key];
        const headingText = heading ? t(heading) : section.key;
        const headingId = `nav-section-${section.key}`;
        const SectionIcon = sectionIcon(section.key);
        if (section.key === 'settings') {
          return (
            <div key={section.key} className="mt-3 first:mt-0">
              <NavAnchor
                href={storeHref(location, '/settings')}
                aria-current={isSettingsPath(location, pathname) ? 'page' : undefined}
                title={collapsed ? headingText : undefined}
                className={cn(linkClass, 'font-medium', collapsed && 'justify-center')}
              >
                <SectionIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>{headingText}</span>
              </NavAnchor>
            </div>
          );
        }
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
                  <span className="flex-1 truncate text-left">{headingText}</span>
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
              {setupLast(section.items).map((item, index, items) => {
                // Only top-level entries carry an icon (Home items, section rows); children do not.
                // In the icon rail the hierarchy is gone and the icon is all that remains.
                const Icon =
                  section.key === 'home' || collapsed
                    ? navIcon(item.key)
                    : item.setup
                      ? Settings
                      : null;
                const startsSetup = item.setup && index > 0 && !items[index - 1]?.setup;
                const text = navItemLabel(item, t);
                return (
                  <li
                    key={item.key}
                    className={cn(
                      startsSetup && !collapsed && 'border-border mt-1 border-t border-dashed pt-1',
                    )}
                  >
                    <NavAnchor
                      href={navItemHref(location, item)}
                      aria-current={item.key === active ? 'page' : undefined}
                      title={collapsed ? text : undefined}
                      className={cn(
                        linkClass,
                        collapsed && 'justify-center',
                        item.setup && !collapsed && 'text-xs',
                      )}
                    >
                      {Icon ? (
                        <Icon
                          aria-hidden="true"
                          className={cn(
                            'shrink-0',
                            item.setup && !collapsed ? 'size-3.5' : 'size-4',
                          )}
                          strokeWidth={1.75}
                        />
                      ) : null}
                      <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>{text}</span>
                      {collapsed ? null : <NavMarker item={item} />}
                    </NavAnchor>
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

/** Daily items first, then the setup items; app items arrive after both and belong to the first. */
function setupLast(items: readonly NavItem[]): NavItem[] {
  return [...items.filter((item) => !item.setup), ...items.filter((item) => item.setup)];
}
