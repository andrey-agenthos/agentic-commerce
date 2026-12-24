import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { dashboardContextQuery } from '../../dashboard';
import { ListPage, itemHandlers, type ListSearch } from '../../../shared/list';
import { StockDrawer } from '../components/stock-drawer';
import { stockListDefinition } from '../lib/stock-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/inventory/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export function StockPage() {
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));

  const base = `/${orgSlug}/${storeSlug}/${envSlug}`;
  const handlers = itemHandlers(search.item, (patch) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });
  });

  return (
    <>
      <ListPage
        definition={stockListDefinition}
        search={search}
        onSearchChange={(patch: Partial<ListSearch>) => {
          void navigate({ search: (previous) => ({ ...previous, ...patch }) });
        }}
        environmentId={environmentId}
        environmentType={context.environment.type}
        base={base}
        formatting={{
          locale: context.i18n.formatting_locale,
          timeZone: context.store_settings.timezone,
        }}
        channels={context.channels}
        channelLocked={context.channel_scope.restricted}
        onOpen={(href) => {
          // A row opens its sheet over the list as it is: search and filters stay in the URL.
          const item = new URL(href, window.location.origin).searchParams.get('item');
          if (item === null) void router.navigate({ href });
          else handlers.onOpenItem(item);
        }}
      />
      <StockDrawer stockId={search.item ?? null} onClose={handlers.onClose} />
    </>
  );
}
