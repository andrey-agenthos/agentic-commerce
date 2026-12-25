import { useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { itemHandlers, ListPage, type ListSearch } from '../../../shared/list';
import { transferQuery } from '../api/count-queries';
import { TransferDialog } from '../components/transfer-dialog';
import { TransferSheet } from '../components/transfer-sheet';
import { useInventory } from '../hooks/use-inventory';
import { transfersListFor } from '../lib/transfers-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/inventory/transfers');

/** Inventory › Transfers (F10 §12.7): the list, the sheet of one, the create and edit dialog. */
export function TransfersPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { client, environmentId, dashboard, base, warehouses, allowed } = useInventory();
  const change = (patch: Partial<ListSearch>) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });
  };
  const items = itemHandlers(search.item, change);
  const id = search.item === undefined || search.item === 'new' ? undefined : search.item;
  const editing = useQuery({
    ...transferQuery(client, id ?? ''),
    enabled: id !== undefined && search.edit === '1',
  }).data;
  const canMove = allowed('inventory:transfer');

  return (
    <>
      <ListPage
        definition={transfersListFor(warehouses)}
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
          if (item !== null) items.onOpenItem(item);
        }}
      />
      {search.item === 'new' && canMove ? (
        <TransferDialog
          onClose={items.onClose}
          onSaved={(transfer) => {
            items.onOpenItem(transfer.id);
          }}
        />
      ) : null}
      {id === undefined ? null : (
        <TransferSheet
          key={id}
          id={id}
          onClose={items.onClose}
          onEdit={() => {
            items.onEdit(id);
          }}
        />
      )}
      {id !== undefined && search.edit === '1' && editing && canMove ? (
        <TransferDialog
          key={editing.id}
          transfer={editing}
          onClose={items.onCloseForm}
          onSaved={items.onCloseForm}
        />
      ) : null}
    </>
  );
}
