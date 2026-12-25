import { useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { itemHandlers, ListPage, type ListSearch } from '../../../shared/list';
import { can } from '../../dashboard';
import { carrierAccountsQuery } from '../api/queries';
import { ShipmentSheet } from '../components/shipment-sheet';
import { useEnvironment } from '../hooks/use-environment';
import { shipmentsListFor } from '../lib/shipments-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/shipments');

/** Orders › Shipments (F17 §12.10): labels and tracked fulfillments, with the sheet of one. */
export function ShipmentsPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { api, client, environmentId, dashboard, base } = useEnvironment();
  const accounts = useQuery({
    ...carrierAccountsQuery(api, environmentId),
    enabled: can(dashboard.permissions, 'shipping:read'),
  });
  const change = (patch: Partial<ListSearch>) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });
  };
  const items = itemHandlers(search.item, change);

  return (
    <>
      <ListPage
        definition={shipmentsListFor({
          accounts: (accounts.data?.items ?? []).map((account) => ({
            value: account.id,
            label: account.name,
          })),
          channels: dashboard.channels.map((channel) => ({
            value: channel.id,
            label: channel.name,
          })),
        })}
        search={search}
        onSearchChange={change}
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
          const id = new URL(href, window.location.origin).searchParams.get('item');
          if (id !== null) items.onOpenItem(id);
        }}
      />
      {search.item === undefined ? null : (
        <ShipmentSheet
          key={search.item}
          client={client}
          id={search.item}
          canTrack={can(dashboard.permissions, 'orders:fulfill')}
          canManageLabels={can(dashboard.permissions, 'shipping:labels')}
          onClose={items.onClose}
        />
      )}
    </>
  );
}
