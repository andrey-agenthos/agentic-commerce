import { getRouteApi, useRouter } from '@tanstack/react-router';
import { itemHandlers, ListPage, type ListSearch } from '../../../shared/list';
import { StocktakeDialog } from '../components/stocktake-dialog';
import { useInventory } from '../hooks/use-inventory';
import { stocktakesListFor } from '../lib/stocktakes-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/inventory/stocktakes/');

/** Inventory › Stocktakes (F10 §12.9): the list and the create dialog; a row opens its page. */
export function StocktakesPage() {
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId, dashboard, base, warehouses, allowed } = useInventory();
  const change = (patch: Partial<ListSearch>) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });
  };
  const items = itemHandlers(search.item, change);

  return (
    <>
      <ListPage
        definition={stocktakesListFor(warehouses)}
        search={search}
        onSearchChange={change}
        environmentId={environmentId}
        environmentType={dashboard.environment.type}
        base={base}
        formatting={{
          locale: dashboard.i18n.formatting_locale,
          timeZone: dashboard.store_settings.timezone,
        }}
        onOpen={(href) => {
          const item = new URL(href, window.location.origin).searchParams.get('item');
          if (item === null) void router.navigate({ href });
          else items.onOpenItem(item);
        }}
      />
      {search.item === 'new' && allowed('inventory:stocktake') ? (
        <StocktakeDialog
          onClose={items.onClose}
          onSaved={(take) => {
            void router.navigate({ href: `${base}/inventory/stocktakes/${take.id}` });
          }}
        />
      ) : null}
    </>
  );
}
