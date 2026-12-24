import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useAccess } from '../../../shared/access';
import { ListPage, type ListSearch } from '../../../shared/list';
import { ZoneTemplates } from '../components/zone-templates';
import { useEnvironment } from '../hooks/use-environment';
import { zonesList } from '../lib/zones-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/shipping/');

/** `Settings › Shipping › Zones` (F17 §12.1). */
export function ZonesPage() {
  const router = useRouter();
  const { can } = useAccess();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId, dashboard, base } = useEnvironment();

  return (
    <ListPage
      definition={zonesList}
      search={search}
      onSearchChange={(patch: Partial<ListSearch>) => {
        void navigate({ search: (previous) => ({ ...previous, ...patch }) });
      }}
      environmentId={environmentId}
      environmentType={dashboard.environment.type}
      base={base}
      formatting={{
        locale: dashboard.i18n.formatting_locale,
        timeZone: dashboard.store_settings.timezone,
      }}
      channels={dashboard.channels}
      channelLocked={dashboard.channel_scope.restricted}
      onOpen={(href) => {
        void router.navigate({ href });
      }}
      emptyActions={
        can('shipping:write') ? (
          <ZoneTemplates
            onPick={(template) => {
              void router.navigate({
                href: `${base}/settings/shipping/zones/new?template=${template}`,
              });
            }}
          />
        ) : null
      }
    />
  );
}
