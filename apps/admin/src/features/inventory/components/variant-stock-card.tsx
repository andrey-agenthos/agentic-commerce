import { useQueries, useQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { StatusBadge, type StatusTone } from '../../../shared/ui';
import { availabilityQuery, variantStockQuery } from '../api/queries';
import { inventoryMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export const AVAILABILITY_STATE: Record<string, { label: MessageDescriptor; tone: StatusTone }> = {
  in_stock: { label: m.variantCard.stateInStock, tone: 'ok' },
  low_stock: { label: m.variantCard.stateLowStock, tone: 'warn' },
  out_of_stock: { label: m.variantCard.stateOutOfStock, tone: 'bad' },
  backorder: { label: m.variantCard.stateBackorder, tone: 'info' },
  preorder: { label: m.variantCard.statePreorder, tone: 'info' },
  not_tracked: { label: m.variantCard.stateNotTracked, tone: 'neutral' },
};

type Props = { variantId: string; channels: readonly { id: string; name: string }[] };

/** F10 §12.4 C: the Inventory card embedded in the F07 variant page (stock per warehouse, availability per channel). */
export function VariantStockCard({ variantId, channels }: Props) {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const stock = useQuery(variantStockQuery(api, environmentId, variantId));
  const availability = useQueries({
    queries: channels.map((channel) =>
      availabilityQuery(api, environmentId, variantId, channel.id),
    ),
  });
  const rows = stock.data?.items ?? [];
  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.variantCard.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left text-xs">
              <th className="py-1">{t(m.variantCard.warehouse)}</th>
              <th className="py-1 text-right">{t(m.variantCard.onHand)}</th>
              <th className="py-1 text-right">{t(m.variantCard.available)}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-border border-t">
                <td className="py-1">{row.warehouse.name}</td>
                <td className="py-1 text-right tabular-nums">{row.quantity_on_hand}</td>
                <td className="py-1 text-right tabular-nums">{row.quantity_available}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ul className="flex flex-col gap-1 text-sm">
        {channels.map((channel, index) => {
          const item = availability[index]?.data?.items[0];
          const state = item === undefined ? undefined : AVAILABILITY_STATE[item.state];
          return (
            <li key={channel.id} className="flex items-center gap-2">
              <span className="text-muted-fg">{channel.name}</span>
              {state === undefined || item === undefined ? null : (
                <>
                  <StatusBadge tone={state.tone}>{t(state.label)}</StatusBadge>
                  <span className="text-muted-fg flex gap-1 text-xs">
                    <span>{t(m.variantCard.maxPurchasable)}</span>
                    <span>
                      {item.max_purchasable === null
                        ? t(m.variantCard.unlimited)
                        : String(item.max_purchasable)}
                    </span>
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
