import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Outlet, useRouter } from '@tanstack/react-router';
import { switchTargetsQuery } from '../features/dashboard';
import { OrgNav } from '../features/organizations';
import { useDocumentTitle } from '../shared/hooks/use-document-title';
import { useT } from '../shared/i18n';
import { SidebarProvider } from '../shared/ui';
import { OrganizationSwitcher } from './components/organization-switcher';
import { SidebarFrame } from './components/sidebar-frame';
import { shellMessages } from './messages';

const orgRoute = getRouteApi('/o/$orgSlug');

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
            <OrgNav orgSlug={orgSlug} organizationId={organization?.id ?? ''} targets={targets} />
          </SidebarFrame>
          <main id="main" className="min-w-0 flex-1 overflow-y-auto">
            <Outlet />
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
