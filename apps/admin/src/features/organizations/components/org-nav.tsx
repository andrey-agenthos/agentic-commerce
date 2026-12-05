import type { SwitchTargets } from '@commerce/contracts';
import { useLocation, useRouter } from '@tanstack/react-router';
import { ChevronDown, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { cn, useSidebar } from '../../../shared/ui';
import { orgLayoutMessages } from '../layout-messages';
import {
  ORG_NAVIGATION,
  STORES_ITEM,
  isOrgItemActive,
  visibleOrgItems,
  type OrgNavItem,
} from '../lib/org-navigation';

type OrgNavProps = {
  orgSlug: string;
  organizationId: string;
  targets: SwitchTargets;
  /** Organization-level permissions when known (see `visibleOrgItems`). */
  permissions?: ReadonlySet<string> | null;
};

const MAX_ENVIRONMENTS = 8;
const linkClass =
  'text-muted-fg hover:bg-subtle hover:text-fg aria-[current=page]:bg-bg aria-[current=page]:text-fg flex h-8 items-center gap-2.5 rounded-md px-2 text-sm aria-[current=page]:font-medium';

function NavLink({
  href,
  current,
  title,
  children,
}: {
  href: string;
  current: boolean;
  title?: string | undefined;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <a
      href={href}
      title={title}
      aria-current={current ? 'page' : undefined}
      className={linkClass}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void router.navigate({ href });
      }}
    >
      {children}
    </a>
  );
}

/**
 * The organization sidebar (F25 12.1): Home, Stores with their environments nested, the
 * organization pages, developers. Never shows commerce data.
 */
export function OrgNav({ orgSlug, organizationId, targets, permissions = null }: OrgNavProps) {
  const t = useT();
  const { pathname } = useLocation();
  const { collapsed } = useSidebar();
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const base = `/o/${orgSlug}`;
  const relative = pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
  const stores = targets.stores.filter((store) => store.organization_id === organizationId);

  function entry(item: OrgNavItem) {
    const Icon = item.icon;
    const label = t(item.label);
    return (
      <li key={item.key}>
        <NavLink
          href={`${base}${item.path}`}
          current={isOrgItemActive(item, relative)}
          title={collapsed ? label : undefined}
        >
          <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
          <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>{label}</span>
        </NavLink>
      </li>
    );
  }

  const [home, ...rest] = ORG_NAVIGATION;
  return (
    <nav
      aria-label={t(orgLayoutMessages.navLabel)}
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
    >
      {home ? (
        <ul className="flex flex-col gap-px">
          {visibleOrgItems(home.items, permissions).map(entry)}
        </ul>
      ) : null}
      {visibleOrgItems([STORES_ITEM], permissions).length > 0 ? (
        <section className="mt-3" aria-labelledby="org-nav-stores">
          <div className="flex items-center">
            <h2 id="org-nav-stores" className="min-w-0 flex-1">
              <NavLink
                href={`${base}${STORES_ITEM.path}`}
                current={relative === STORES_ITEM.path}
                title={collapsed ? t(STORES_ITEM.label) : undefined}
              >
                <STORES_ITEM.icon
                  aria-hidden="true"
                  className="size-4 shrink-0"
                  strokeWidth={1.75}
                />
                <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>
                  {t(STORES_ITEM.label)}
                </span>
              </NavLink>
            </h2>
            {collapsed ? null : (
              <a
                href={`${base}/stores/new`}
                aria-label={t(orgLayoutMessages.createStore)}
                title={t(orgLayoutMessages.createStore)}
                className="text-muted-fg hover:bg-subtle hover:text-fg flex size-8 items-center justify-center rounded-md"
              >
                <Plus aria-hidden="true" className="size-4" strokeWidth={1.75} />
              </a>
            )}
          </div>
          {collapsed ? null : (
            <ul className="flex flex-col gap-px">
              {stores.map((store) => {
                const environments = targets.environments.filter(
                  (environment) => environment.store_id === store.id,
                );
                const live = environments.some(
                  (environment) =>
                    environment.type === 'production' && environment.status === 'active',
                );
                const open = !folded.has(store.id);
                const href = `${base}/stores/${store.slug}`;
                return (
                  <li key={store.id}>
                    <div className="flex items-center">
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={store.name}
                        onClick={() => {
                          const next = new Set(folded);
                          if (open) next.add(store.id);
                          else next.delete(store.id);
                          setFolded(next);
                        }}
                        className="text-muted-fg hover:text-fg flex size-6 items-center justify-center"
                      >
                        <ChevronDown
                          aria-hidden="true"
                          className={cn('size-3.5 transition-transform', !open && '-rotate-90')}
                        />
                      </button>
                      <div className="min-w-0 flex-1">
                        <NavLink href={href} current={relative === `/stores/${store.slug}`}>
                          <span className="flex-1 truncate">{store.name}</span>
                          <span className="border-border-strong rounded-sm border px-1 text-[11px]">
                            {t(live ? orgLayoutMessages.storeLive : orgLayoutMessages.storeTest)}
                          </span>
                        </NavLink>
                      </div>
                    </div>
                    {open ? (
                      <ul className="border-border ml-3 flex flex-col gap-px border-l pl-2">
                        {environments.slice(0, MAX_ENVIRONMENTS).map((environment) => (
                          <li key={environment.id}>
                            <NavLink href={`${href}#env-${environment.slug}`} current={false}>
                              <span className="truncate">{environment.name}</span>
                            </NavLink>
                          </li>
                        ))}
                        {environments.length > MAX_ENVIRONMENTS ? (
                          <li>
                            <NavLink href={href} current={false}>
                              {t(orgLayoutMessages.viewAllEnvironments, {
                                count: environments.length,
                              })}
                            </NavLink>
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}
      {rest.map((section) => {
        const items = visibleOrgItems(section.items, permissions);
        if (items.length === 0) return null;
        const headingId = `org-nav-${section.key}`;
        return (
          <section key={section.key} className="mt-3" aria-labelledby={headingId}>
            <h2
              id={headingId}
              className={cn(
                'text-muted-fg px-2 py-1 text-[11px] font-medium uppercase',
                collapsed && 'sr-only',
              )}
            >
              {section.label ? t(section.label) : null}
            </h2>
            <ul className="flex flex-col gap-px">{items.map(entry)}</ul>
          </section>
        );
      })}
    </nav>
  );
}
