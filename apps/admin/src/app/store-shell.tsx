import { getRouteApi, Link, Outlet, useMatches, useRouter } from '@tanstack/react-router';
import { Building2 } from 'lucide-react';
import { useState } from 'react';
import { useSuspenseQuery } from '@tanstack/react-query';
import { dashboardContextQuery, pageTitle, switchTargetsQuery } from '../features/dashboard';
import { navigationQuery, NavSidebar, navTargets, PinnedNav } from '../features/navigation';
import { AccessProvider } from '../shared/access';
import { ChannelFilterControl, ChannelFilterProvider } from '../shared/channel-filter';
import { useNavPreferences } from '../shared/preferences';
import { SidebarProvider } from '../shared/ui';
import { useDocumentTitle } from '../shared/hooks/use-document-title';
import { LanguageSync, useT } from '../shared/i18n';
import { CommandPalette, useCommandShortcut } from './components/command-palette';
import { EnvironmentBanner } from './components/environment-banner';
import { EnvironmentSwitcher } from './components/environment-switcher';
import { SidebarFrame, SidebarLabel } from './components/sidebar-frame';
import { SidebarTools, SidebarUser } from './components/sidebar-tools';
import { StoreSwitcher } from './components/store-switcher';
import { shellMessages } from './messages';
import { useServerChannelFilterStorage } from './server-channel-filter';
import { useEnvironmentSwitch } from './use-environment-switch';
// Modules that mount screens in other features' registries (channel tabs, F05 §12.10) register on import.
import '../features/taxes';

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
  const channelStorage = useServerChannelFilterStorage(api, environmentId);
  const navPreferences = useNavPreferences(api, environmentId);
  const [paletteOpen, setPaletteOpen] = useState(false);
  useCommandShortcut(() => {
    setPaletteOpen(true);
  });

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
  const recents = navPreferences.recent.map((item) => ({
    id: `recent:${item.entity_type}:${item.entity_id}`,
    label: item.label,
    group: t(shellMessages.recentGroup),
    run: () => {
      void router.navigate({ href: item.route });
    },
  }));
  const entries = [
    ...recents,
    ...navTargets(navigation, location, t).map((target) => ({
      ...target,
      run: () => {
        void router.navigate({ href: target.href });
      },
    })),
  ];

  return (
    <SidebarProvider>
      <div className="flex h-screen flex-col">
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
                      target: {
                        ...location,
                        envSlug: production.slug,
                        environmentId: production.id,
                      },
                    });
                  }
                : null
            }
          />
        ) : null}
        <AccessProvider permissions={context.permissions}>
          <ChannelFilterProvider
            key={environmentId}
            environmentId={environmentId}
            channels={context.channels}
            scope={context.channel_scope}
            storage={channelStorage}
          >
            <div className="flex min-h-0 flex-1">
              <SidebarFrame
                top={
                  <>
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
                    <ChannelFilterControl />
                  </>
                }
                tools={
                  <SidebarTools
                    onSearch={() => {
                      setPaletteOpen(true);
                    }}
                  />
                }
                bottom={
                  <>
                    <Link
                      to="/o/$orgSlug"
                      params={{ orgSlug: location.orgSlug }}
                      className="text-muted-fg hover:bg-subtle hover:text-fg flex h-8 items-center gap-2.5 rounded-md px-2 text-sm"
                    >
                      <Building2
                        aria-hidden="true"
                        className="size-4 shrink-0"
                        strokeWidth={1.75}
                      />
                      <SidebarLabel>{t(shellMessages.organization)}</SidebarLabel>
                    </Link>
                    <SidebarUser name={context.user.name} />
                  </>
                }
              >
                <PinnedNav items={navPreferences.pinned} />
                <NavSidebar navigation={navigation} location={location} />
              </SidebarFrame>
              <main id="main" className="min-w-0 flex-1 overflow-y-auto">
                <Outlet />
              </main>
            </div>
            <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} entries={entries} />
          </ChannelFilterProvider>
        </AccessProvider>
      </div>
    </SidebarProvider>
  );
}
