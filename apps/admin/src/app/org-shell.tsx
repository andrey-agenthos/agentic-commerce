import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, Outlet, useRouter } from '@tanstack/react-router';
import { switchTargetsQuery } from '../features/dashboard';
import { roleMessages } from '../features/roles';
import { useDocumentTitle } from '../shared/hooks/use-document-title';
import { useT } from '../shared/i18n';
import { OrganizationSwitcher } from './components/organization-switcher';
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
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only">
        {t(shellMessages.skipToContent)}
      </a>
      <header
        aria-label={t(shellMessages.header)}
        className="border-border bg-panel flex h-12 items-center gap-3 border-b px-3"
      >
        <Link to="/" className="text-sm font-semibold">
          {t(shellMessages.appName)}
        </Link>
        <OrganizationSwitcher currentSlug={orgSlug} />
        <Link to="/o/$orgSlug/roles" params={{ orgSlug }} className="text-sm">
          {t(roleMessages.title)}
        </Link>
      </header>
      <main id="main" className="flex-1">
        <Outlet />
      </main>
    </div>
  );
}
