import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { ListPage, type ListSearch } from '../../../shared/list';
import { allReturnReasonsQuery, returnWarehousesQuery } from '../api/queries';
import { returnsListFor } from '../lib/returns-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/returns/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The returns list (§12.5): the F25.4 framework over F18 `return.list`. */
export function ReturnsPage() {
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const reasons = useQuery(allReturnReasonsQuery(api, environmentId));
  const warehouses = useQuery({
    ...returnWarehousesQuery(api, environmentId),
    enabled: can(context.permissions, 'warehouses:read'),
  });

  return (
    <ListPage
      definition={returnsListFor({
        reasons: (reasons.data?.items ?? []).map((reason) => ({
          value: reason.id,
          label: reason.name,
        })),
        warehouses: (warehouses.data?.items ?? []).map((warehouse) => ({
          value: warehouse.id,
          label: warehouse.name,
        })),
        channels: context.channels.map((channel) => ({ value: channel.id, label: channel.name })),
      })}
      search={search}
      onSearchChange={(patch: Partial<ListSearch>) => {
        void navigate({ search: (previous) => ({ ...previous, ...patch }) });
      }}
      environmentId={environmentId}
      environmentType={context.environment.type}
      base={`/${orgSlug}/${storeSlug}/${envSlug}`}
      formatting={{
        locale: context.i18n.formatting_locale,
        timeZone: context.store_settings.timezone,
      }}
      channels={context.channels}
      channelLocked={context.channel_scope.restricted}
      onOpen={(href) => {
        void router.navigate({ href });
      }}
    />
  );
}
