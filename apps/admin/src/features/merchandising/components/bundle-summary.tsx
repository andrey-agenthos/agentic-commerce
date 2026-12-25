import type { Bundle, Variant } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../../../shared/i18n';
import { bundleAvailabilityQuery, type BundleChannel, type Client } from '../api/bundle-queries';
import { bundleMargin, notSold } from '../lib/bundle-form';
import { bundleMessages as m } from '../lib/bundle-messages';

type BundleVariant = Bundle['variants'][number];

/** How many bundles can be sold, and the item that limits them. */
function Stock({
  client,
  variantId,
  channelId,
  nameOf,
}: {
  client: Client;
  variantId: string;
  channelId: string;
  nameOf: (variantId: string) => string;
}) {
  const t = useT();
  const format = useFormat();
  const { data } = useQuery(bundleAvailabilityQuery(client, variantId, channelId));
  if (!data) return <>{t(m.none)}</>;
  if (data.available_quantity === null) return <>{t(m.summary.unlimited)}</>;
  return (
    <>
      <span className={data.available_quantity === 0 ? 'text-bad-fg' : undefined}>
        {format.number(data.available_quantity)}
      </span>
      {data.limiting_component === null ? null : (
        <span className="text-muted-fg block text-xs">
          {t(m.summary.limitedBy, { name: nameOf(data.limiting_component) })}
        </span>
      )}
    </>
  );
}

/** Per channel: the items, the bundle price, savings, margin and stock of the default choice (§12.2). */
export function BundleSummary({
  client,
  bundle,
  variant,
  channels,
  items,
  nameOf,
  canReadCost,
  canReadStock,
}: {
  client: Client;
  bundle: Bundle;
  variant: BundleVariant;
  channels: readonly BundleChannel[];
  items: ReadonlyMap<string, Variant>;
  nameOf: (variantId: string) => string;
  canReadCost: boolean;
  canReadStock: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const lowest = bundle.definition.min_margin_percent;
  const rows = channels.map((channel) => ({
    channel,
    price: variant.prices.find((entry) => entry.channel_id === channel.id),
  }));
  const money = (amount: string | null | undefined, currency: string) =>
    amount === null || amount === undefined ? t(m.none) : format.money(amount, currency);
  const warnings = rows.flatMap(({ channel, price }) => [
    ...((price?.unit_price ?? null) === null
      ? [t(m.summary.noPrice, { channel: channel.name })]
      : []),
    ...(price && items.size > 0
      ? notSold(price, items).map((item) =>
          t(m.summary.notSold, { name: item.display_name, channel: channel.name }),
        )
      : []),
  ]);
  return (
    <div className="flex flex-col gap-2 overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-muted-fg text-left text-xs">
            <th className="py-1 font-normal">{t(m.summary.channel)}</th>
            <th className="px-2 text-right font-normal">{t(m.summary.components)}</th>
            <th className="px-2 text-right font-normal">{t(m.summary.price)}</th>
            <th className="px-2 text-right font-normal">{t(m.summary.savings)}</th>
            {canReadCost ? (
              <th className="px-2 text-right font-normal">{t(m.summary.margin)}</th>
            ) : null}
            {canReadStock ? (
              <th className="pl-2 text-right font-normal">{t(m.summary.stock)}</th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ channel, price }) => {
            const total = Number(price?.compare_at ?? 0);
            const saved = Number(price?.savings ?? 0);
            const margin = price ? bundleMargin(price, items) : null;
            const low = margin !== null && lowest !== null && margin < Number(lowest);
            return (
              <tr key={channel.id} className="border-border num border-t align-top">
                <td className="py-1.5">{channel.name}</td>
                <td className="px-2 py-1.5 text-right">
                  {money(price?.compare_at, channel.currency)}
                </td>
                <td className="px-2 py-1.5 text-right font-medium">
                  {money(price?.unit_price, channel.currency)}
                </td>
                <td className="px-2 py-1.5 text-right">
                  {saved > 0 && total > 0
                    ? format.number(saved / total, { style: 'percent', maximumFractionDigits: 1 })
                    : t(m.none)}
                </td>
                {canReadCost ? (
                  <td className={`px-2 py-1.5 text-right ${low ? 'text-bad-fg' : ''}`}>
                    {margin === null
                      ? t(m.none)
                      : format.number(margin / 100, {
                          style: 'percent',
                          maximumFractionDigits: 1,
                        })}
                    {low ? <span className="block text-xs">{t(m.summary.marginLow)}</span> : null}
                  </td>
                ) : null}
                {canReadStock ? (
                  <td className="py-1.5 pl-2 text-right">
                    <Stock
                      client={client}
                      variantId={variant.variant_id}
                      channelId={channel.id}
                      nameOf={nameOf}
                    />
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      {warnings.length === 0 ? null : (
        <ul className="text-warn-fg flex flex-col gap-1 text-xs">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
