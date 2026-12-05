import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, Outlet, useRouter } from '@tanstack/react-router';
import { Building2, ShieldCheck } from 'lucide-react';
import { switchTargetsQuery } from '../features/dashboard';
import { roleMessages } from '../features/roles';
import { useDocumentTitle } from '../shared/hooks/use-document-title';
import { useT } from '../shared/i18n';
import { SidebarProvider } from '../shared/ui';
import { OrganizationSwitcher } from './components/organization-switcher';
import { SidebarFrame, SidebarLabel } from './components/sidebar-frame';
import { shellMessages } from './messages';

const orgRoute = getRouteApi('/o/$orgSlug');

const itemClass =
  'text-muted-fg hover:bg-subtle hover:text-fg aria-[current=page]:bg-bg aria-[current=page]:text-fg flex h-8 items-center gap-2.5 rounded-md px-2 text-sm aria-[current=page]:font-medium';

/** The organization dashboard frame (`/o/{org_slug}/…`): never shows commerce data (T-5). */
export function OrgShell() {
  const t = useT();
  const router = useRouter();
  const { orgSlug } = orgRoute.useParams();
  const { data: targets } = useSuspenseQuery(switchTargetsQuery(router.options.context.api));
  const organization = targets.organizations.find((item) => item.slug === orgSlug);
  useDocumentTitle(`${t(shellMessages.organization)} · ${organization?.name ?? orgSlug}`);

  return (
    <SidebarProvider>
      <div className="flex h-screen flex-col">
        <a href="#main" className="sr-only focus:not-sr-only">
          {t(shellMessages.skipToContent)}
        </a>
        <div className="flex min-h-0 flex-1">
          <SidebarFrame top={<OrganizationSwitcher currentSlug={orgSlug} />}>
            <nav aria-label={t(shellMessages.organization)} className="flex-1 px-2">
              <ul className="flex flex-col gap-px">
                <li>
                  <Link
                    to="/o/$orgSlug"
                    params={{ orgSlug }}
                    activeOptions={{ exact: true }}
                    className={itemClass}
                  >
                    <Building2 aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                    <SidebarLabel>{t(shellMessages.organizationStores)}</SidebarLabel>
                  </Link>
                </li>
                <li>
                  <Link to="/o/$orgSlug/roles" params={{ orgSlug }} className={itemClass}>
                    <ShieldCheck
                      aria-hidden="true"
                      className="size-4 shrink-0"
                      strokeWidth={1.75}
                    />
                    <SidebarLabel>{t(roleMessages.title)}</SidebarLabel>
                  </Link>
                </li>
              </ul>
            </nav>
          </SidebarFrame>
          <main id="main" className="min-w-0 flex-1 overflow-y-auto">
            <Outlet />
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
