import { getRouteApi, Link, Outlet, useMatches, useRouter } from '@tanstack/react-router';
import { useSuspenseQuery } from '@tanstack/react-query';
import { dashboardContextQuery, pageTitle, switchTargetsQuery } from '../features/dashboard';
import { navigationQuery, NavSidebar } from '../features/navigation';
import { AccessProvider } from '../shared/access';
import { useDocumentTitle } from '../shared/hooks/use-document-title';
import { LanguageSync, useT } from '../shared/i18n';
import { EnvironmentBanner } from './components/environment-banner';
import { EnvironmentSwitcher } from './components/environment-switcher';
import { StoreSwitcher } from './components/store-switcher';
import { shellMessages } from './messages';
import { useEnvironmentSwitch } from './use-environment-switch';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The store dashboard frame: banner, header, and the page (F25 12.3). One environment, always. */
export function StoreShell() {
  const t = useT();
  const router = useRouter();
  const location = storeRoute.useParams();
  const { environmentId, organizationId, storeId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: targets } = useSuspenseQuery(switchTargetsQuery(api));
  const { data: navigation } = useSuspenseQuery(navigationQuery(api, environmentId));
  const switchEnvironment = useEnvironmentSwitch();

  const pageMessage = useMatches({
    select: (matches) => matches.findLast((match) => match.staticData.title)?.staticData.title,
  });
  useDocumentTitle(
    pageTitle({
      environmentType: context.environment.type,
      page: pageMessage ? t(pageMessage) : null,
      store: context.store_settings.store_name,
    }),
  );

  const organization = targets.organizations.find((item) => item.id === organizationId);
  const production = targets.environments.find(
    (environment) => environment.store_id === storeId && environment.type === 'production',
  );
  const banner = context.environment.banner;

  return (
    <div className="flex min-h-screen flex-col">
      <LanguageSync api={api} environmentId={environmentId} />
      <a href="#main" className="sr-only focus:not-sr-only">
        {t(shellMessages.skipToContent)}
      </a>
      {banner && context.environment.type !== 'production' ? (
        <EnvironmentBanner
          type={context.environment.type}
          dataMayBeReset={banner.data_may_be_reset}
          onSwitchToProduction={
            production
              ? () => {
                  void switchEnvironment({
                    sourceChannels: context.channels,
                    target: { ...location, envSlug: production.slug, environmentId: production.id },
                  });
                }
              : null
          }
        />
      ) : null}
      <header
        aria-label={t(shellMessages.header)}
        className="border-border bg-panel flex h-12 items-center gap-2 border-b px-3"
      >
        <Link
          to="/$orgSlug/$storeSlug/$envSlug"
          params={location}
          className="mr-2 text-sm font-semibold"
        >
          {t(shellMessages.appName)}
        </Link>
        {organization ? (
          <StoreSwitcher
            targets={targets}
            organization={organization}
            currentStoreId={storeId}
            storeName={context.store_settings.store_name}
          />
        ) : null}
        <EnvironmentSwitcher
          targets={targets}
          location={location}
          storeId={storeId}
          current={context.environment}
          channels={context.channels}
        />
        <Link
          to="/o/$orgSlug"
          params={{ orgSlug: location.orgSlug }}
          className="text-muted-fg ml-auto text-sm"
        >
          {t(shellMessages.organization)}
        </Link>
      </header>
      <AccessProvider permissions={context.permissions}>
        <div className="flex flex-1">
          <NavSidebar navigation={navigation} location={location} />
          <main id="main" className="flex-1">
            <Outlet />
          </main>
        </div>
      </AccessProvider>
    </div>
  );
}
