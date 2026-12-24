import { useQuery } from '@tanstack/react-query';
import { useRouter, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { ErrorPanel, Sheet, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { stockDetailQuery, stockMovementsQuery } from '../api/queries';
import { inventoryMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const TABS = ['overview', 'allocations', 'reservations', 'movements', 'incoming'] as const;
type Tab = (typeof TABS)[number];

const TAB_LABEL = {
  overview: m.drawer.overview,
  allocations: m.drawer.allocations,
  reservations: m.drawer.reservations,
  movements: m.drawer.movements,
  incoming: m.drawer.incoming,
} as const;

type Props = { stockId: string | null; onClose: () => void };

/** F10 §12.4 B: the row drawer of the stock list (quantities, allocations, reservations, movements, incoming). */
export function StockDrawer({ stockId, onClose }: Props) {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const [tab, setTab] = useState<Tab>('overview');
  const detail = useQuery({
    ...stockDetailQuery(api, environmentId, stockId ?? ''),
    enabled: stockId !== null,
  });
  const movements = useQuery({
    ...stockMovementsQuery(api, environmentId, stockId ?? ''),
    enabled: stockId !== null && tab === 'movements',
  });
  const stock = detail.data;
  const title =
    stock === undefined
      ? t(m.drawer.overview)
      : t(m.drawer.title, {
          sku: stock.variant.sku ?? stock.variant.id,
          warehouse: stock.warehouse.name,
        });

  const figure = (label: string, value: number | string) => (
    <div className="flex flex-col">
      <dt className="text-muted-fg text-xs">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );

  return (
    <Sheet
      open={stockId !== null}
      onOpenChange={(open) => {
        if (!open) {
          setTab('overview');
          onClose();
        }
      }}
      title={title}
      size="md"
    >
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value as Tab);
        }}
      >
        <TabsList>
          {TABS.map((key) => (
            <TabsTrigger key={key} value={key}>
              {t(TAB_LABEL[key])}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {detail.isError && stock === undefined ? (
        <ErrorPanel error={detail.error} onRetry={() => void detail.refetch()} />
      ) : null}
      {stock === undefined ? null : (
        <div className="mt-4 flex flex-col gap-3">
          {tab === 'overview' ? (
            <dl className="grid grid-cols-3 gap-3">
              {figure(t(m.drawer.onHand), stock.quantity_on_hand)}
              {figure(t(m.drawer.allocated), stock.quantity_allocated)}
              {figure(t(m.drawer.reserved), stock.quantity_reserved)}
              {figure(t(m.drawer.available), stock.quantity_available)}
              {figure(t(m.drawer.sellable), stock.quantity_sellable)}
              {figure(t(m.drawer.safetyStock), stock.safety_stock)}
              {figure(t(m.drawer.reorderPoint), stock.reorder_point ?? '—')}
              {figure(t(m.drawer.binLocation), stock.bin_location ?? '—')}
            </dl>
          ) : null}
          {tab === 'allocations' ? (
            <p className="text-sm">
              {t(m.drawer.allocationSummary, {
                count: String(stock.allocations.count),
                quantity: String(stock.allocations.quantity),
                backordered: String(stock.allocations.quantity_backordered),
              })}
            </p>
          ) : null}
          {tab === 'reservations' ? (
            <p className="text-sm">
              {t(m.drawer.reservationSummary, {
                count: String(stock.reservations.count),
                quantity: String(stock.reservations.quantity),
              })}
            </p>
          ) : null}
          {tab === 'movements' ? (
            movements.data === undefined || movements.data.items.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.drawer.noMovements)}</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {movements.data.items.map((item) => (
                  <li key={item.id}>
                    {t(m.drawer.movementLine, {
                      reason: item.reason,
                      delta: String(item.on_hand_delta),
                      after: String(item.on_hand_after),
                    })}
                  </li>
                ))}
              </ul>
            )
          ) : null}
          {tab === 'incoming' ? (
            <p className="text-sm">
              {stock.quantity_incoming === 0
                ? t(m.drawer.noIncoming)
                : t(m.drawer.incomingQuantity, { quantity: String(stock.quantity_incoming) })}
            </p>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}
