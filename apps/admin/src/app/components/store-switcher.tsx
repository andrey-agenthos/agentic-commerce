import type { DashboardContext, SwitchTargets } from '@commerce/contracts';
import { useRouter } from '@tanstack/react-router';
import { Building2, Check, ChevronsUpDown } from 'lucide-react';
import { defaultEnvironment, storeHref, type StoreLocation } from '../../features/dashboard';
import { useT } from '../../shared/i18n';
import { cn, useSidebar } from '../../shared/ui';
import { shellMessages } from '../messages';
import { useEnvironmentSwitch } from '../use-environment-switch';
import { EnvironmentPill } from './environment-pill';
import { Menu, MenuItem, MenuLabel, MenuSeparator } from './menu';

type StoreSwitcherProps = {
  targets: SwitchTargets;
  organization: SwitchTargets['organizations'][number];
  location: StoreLocation;
  currentStoreId: string;
  storeName: string;
  current: DashboardContext['environment'];
  channels: DashboardContext['channels'];
};

/**
 * One popover for where you are: the stores of the organization, and the environments of the
 * current store nested under it with a check on the current one (F25 12.3). Picking another
 * store opens its default environment; picking an environment keeps the section and its list state.
 */
export function StoreSwitcher({
  targets,
  organization,
  location,
  currentStoreId,
  storeName,
  current,
  channels,
}: StoreSwitcherProps) {
  const t = useT();
  const router = useRouter();
  const switchEnvironment = useEnvironmentSwitch();
  const { collapsed } = useSidebar();
  const stores = targets.stores.filter((store) => store.organization_id === organization.id);
  const environments = targets.environments.filter(
    (environment) => environment.store_id === currentStoreId,
  );

  return (
    <Menu
      label={t(shellMessages.storeSwitcherLabel)}
      className={cn('min-h-9 w-full px-1.5', collapsed && 'justify-center')}
      trigger={
        <>
          <span
            aria-hidden="true"
            className="bg-bg border-border-strong text-fg flex size-6 shrink-0 items-center justify-center rounded-md border text-xs font-semibold"
          >
            {storeName.slice(0, 1).toUpperCase()}
          </span>
          {collapsed ? (
            <span className="sr-only">{storeName}</span>
          ) : (
            <>
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-1 text-left">
                <span className="max-w-full truncate">{storeName}</span>
                <EnvironmentPill type={current.type} />
              </span>
              <ChevronsUpDown aria-hidden="true" className="text-muted-fg size-3.5" />
            </>
          )}
        </>
      }
    >
      {stores.map((store) => {
        if (store.id === currentStoreId) {
          return (
            <div key={store.id}>
              <MenuLabel>
                <span className="text-fg font-medium">{store.name}</span>
              </MenuLabel>
              {environments.map((environment) => {
                const available = environment.status === 'active';
                return (
                  <MenuItem
                    key={environment.id}
                    nested
                    disabled={!available}
                    onSelect={() => {
                      if (environment.id === current.id) return;
                      void switchEnvironment({
                        sourceChannels: channels,
                        target: {
                          ...location,
                          envSlug: environment.slug,
                          environmentId: environment.id,
                        },
                      });
                    }}
                  >
                    <span
                      className="flex items-center gap-2"
                      aria-current={environment.id === current.id ? 'true' : undefined}
                    >
                      <EnvironmentPill type={environment.type} />
                      {environment.name}
                    </span>
                    {!available ? (
                      <span className="text-xs">
                        {t(shellMessages.environmentUnavailable, { status: environment.status })}
                      </span>
                    ) : environment.id === current.id ? (
                      <Check aria-hidden="true" className="size-4" />
                    ) : null}
                  </MenuItem>
                );
              })}
            </div>
          );
        }
        const environment = defaultEnvironment(targets, store.id);
        return (
          <MenuItem
            key={store.id}
            disabled={environment === undefined}
            onSelect={() => {
              if (environment) {
                void router.navigate({
                  href: storeHref({
                    orgSlug: organization.slug,
                    storeSlug: store.slug,
                    envSlug: environment.slug,
                  }),
                });
              }
            }}
          >
            {store.name}
          </MenuItem>
        );
      })}
      <MenuSeparator />
      <MenuItem
        onSelect={() => {
          void router.navigate({ to: '/o/$orgSlug', params: { orgSlug: organization.slug } });
        }}
      >
        <span className="flex items-center gap-2">
          <Building2 aria-hidden="true" className="size-4" strokeWidth={1.75} />
          {t(shellMessages.organization)}
        </span>
      </MenuItem>
    </Menu>
  );
}
