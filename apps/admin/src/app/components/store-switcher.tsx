import type { SwitchTargets } from '@commerce/contracts';
import { useRouter } from '@tanstack/react-router';
import { defaultEnvironment, storeHref } from '../../features/dashboard';
import { ChevronsUpDown } from 'lucide-react';
import { useT } from '../../shared/i18n';
import { cn, useSidebar } from '../../shared/ui';
import { shellMessages } from '../messages';
import { Menu, MenuItem, MenuSeparator } from './menu';

type StoreSwitcherProps = {
  targets: SwitchTargets;
  organization: SwitchTargets['organizations'][number];
  currentStoreId: string;
  storeName: string;
};

/** Stores of the current organization; picking one opens its default environment (F25 12.3). */
export function StoreSwitcher({
  targets,
  organization,
  currentStoreId,
  storeName,
}: StoreSwitcherProps) {
  const t = useT();
  const router = useRouter();
  const { collapsed } = useSidebar();
  const stores = targets.stores.filter((store) => store.organization_id === organization.id);

  return (
    <Menu
      label={t(shellMessages.storeSwitcherLabel)}
      className={cn('h-9 w-full px-1.5', collapsed && 'justify-center')}
      trigger={
        <>
          <span
            aria-hidden="true"
            className="bg-bg border-border-strong text-fg flex size-6 shrink-0 items-center justify-center rounded-md border text-xs font-semibold"
          >
            {storeName.slice(0, 1).toUpperCase()}
          </span>
          {collapsed ? null : (
            <>
              <span className="flex-1 truncate text-left">{storeName}</span>
              <ChevronsUpDown aria-hidden="true" className="text-muted-fg size-3.5" />
            </>
          )}
        </>
      }
    >
      {stores.map((store) => {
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
            <span aria-current={store.id === currentStoreId ? 'true' : undefined}>
              {store.name}
            </span>
          </MenuItem>
        );
      })}
      <MenuSeparator />
      <MenuItem
        onSelect={() => {
          void router.navigate({ href: '/' });
        }}
      >
        {t(shellMessages.allOrganizations)}
      </MenuItem>
    </Menu>
  );
}
