import type { SwitchTargets } from '@commerce/contracts';
import { useRouter } from '@tanstack/react-router';
import { defaultEnvironment, storeHref } from '../../features/dashboard';
import { useT } from '../../shared/i18n';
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
  const stores = targets.stores.filter((store) => store.organization_id === organization.id);

  return (
    <Menu label={t(shellMessages.storeSwitcherLabel)} trigger={<span>{storeName}</span>}>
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
