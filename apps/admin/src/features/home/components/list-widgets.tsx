import { HOME_QUICK_ACTIONS, type HomeQuickAction } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { encodeFilter } from '../../../shared/list';
import { StatusBadge, buttonVariants } from '../../../shared/ui';
import {
  checkoutStatsQuery,
  incomingTransfersQuery,
  lowStockQuery,
  loyaltyQuery,
  openStocktakesQuery,
} from '../api/queries';
import { QUICK_ACTIONS } from '../lib/actions';
import { homeMessages as m } from '../lib/messages';
import { EmptyNote, WidgetData, WidgetLink, type WidgetProps } from './widget-parts';

const DAY = 86_400_000;

function MiniTable({ head, children }: { head: readonly string[]; children: ReactNode }) {
  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="text-muted-fg text-xs">
          {head.map((label, index) => (
            <th
              key={label}
              scope="col"
              className={`pb-1 font-medium ${index > 1 ? 'text-right' : ''}`}
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

export function LowStock({ client, base, config }: WidgetProps) {
  const t = useT();
  const format = useFormat();
  const query = useQuery(lowStockQuery(client, Number(config['limit'] ?? 10)));
  const all = `${base}/inventory?filter=${
    encodeFilter([{ field: 'stock_status', op: 'in', value: ['low'] }]) ?? ''
  }`;
  return (
    <WidgetData query={query}>
      {(data) =>
        data.items.length === 0 ? (
          <EmptyNote>{t(m.data.noLowStock)}</EmptyNote>
        ) : (
          <div className="flex flex-col gap-2">
            <MiniTable
              head={[t(m.data.sku), t(m.data.warehouse), t(m.data.sellable), t(m.data.reorderAt)]}
            >
              {data.items.map((row) => (
                <tr key={row.id} className="border-border border-t">
                  <td className="py-1.5 pr-2">
                    <WidgetLink
                      href={`${base}/inventory?item=${row.id}`}
                      className="font-medium hover:underline"
                    >
                      {row.variant.sku ?? row.variant.product_name}
                    </WidgetLink>
                  </td>
                  <td className="text-muted-fg pr-2">{row.warehouse.name}</td>
                  <td className="num text-right">{format.number(row.quantity_sellable)}</td>
                  <td className="num text-muted-fg text-right">
                    {row.reorder_point === null ? null : format.number(row.reorder_point)}
                  </td>
                </tr>
              ))}
            </MiniTable>
            {(data.total_count ?? 0) > data.items.length ? (
              <WidgetLink href={all}>{t(m.data.viewAll)}</WidgetLink>
            ) : null}
          </div>
        )
      }
    </WidgetData>
  );
}

function Rows({ children }: { children: ReactNode }) {
  return <ul className="divide-border flex flex-col divide-y">{children}</ul>;
}

export function IncomingTransfers({ client, base }: WidgetProps) {
  const t = useT();
  const format = useFormat();
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const query = useQuery(incomingTransfersQuery(client));
  return (
    <WidgetData query={query}>
      {(data) =>
        data.items.length === 0 ? (
          <EmptyNote>{t(m.data.noTransfers)}</EmptyNote>
        ) : (
          <Rows>
            {data.items.map((row) => {
              const expected = row.expected_arrival_on;
              return (
                <li key={row.id} className="flex items-center gap-2 py-1.5 text-sm">
                  <WidgetLink
                    href={`${base}/inventory/transfers?item=${row.id}`}
                    className="font-medium hover:underline"
                  >
                    {row.number}
                  </WidgetLink>
                  <span className="text-muted-fg min-w-0 flex-1 truncate text-xs">
                    {[
                      t(m.data.received, {
                        received: format.number(row.total_received),
                        total: format.number(row.total_quantity),
                      }),
                      expected === null ? '' : t(m.data.expected, { date: format.date(expected) }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {expected !== null && expected < today ? (
                    <StatusBadge tone="bad">{t(m.data.late)}</StatusBadge>
                  ) : null}
                </li>
              );
            })}
          </Rows>
        )
      }
    </WidgetData>
  );
}

export function OpenStocktakes({ client, base }: WidgetProps) {
  const t = useT();
  const format = useFormat();
  const query = useQuery(openStocktakesQuery(client));
  return (
    <WidgetData query={query}>
      {(data) =>
        data.items.length === 0 ? (
          <EmptyNote>{t(m.data.noStocktakes)}</EmptyNote>
        ) : (
          <Rows>
            {data.items.map((row) => {
              const progress = t(m.data.counted, {
                counted: format.number(row.counted_line_count),
                total: format.number(row.line_count),
              });
              const share = row.line_count === 0 ? 0 : row.counted_line_count / row.line_count;
              return (
                <li key={row.id} className="flex flex-col gap-1 py-1.5 text-sm">
                  <span className="flex items-baseline justify-between gap-2">
                    <WidgetLink
                      href={`${base}/inventory/stocktakes/${row.id}`}
                      className="truncate font-medium hover:underline"
                    >
                      {row.name}
                    </WidgetLink>
                    <span className="text-muted-fg text-xs whitespace-nowrap">{progress}</span>
                  </span>
                  <span
                    role="progressbar"
                    aria-label={row.name}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(share * 100)}
                    className="bg-subtle block h-1.5 overflow-hidden rounded-full"
                  >
                    <span
                      className="bg-fg block h-full"
                      style={{ width: `${String(share * 100)}%` }}
                    />
                  </span>
                </li>
              );
            })}
          </Rows>
        )
      }
    </WidgetData>
  );
}

function CheckoutRow({
  client,
  channel,
  from,
}: {
  client: WidgetProps['client'];
  channel: WidgetProps['channels'][number];
  from: string;
}) {
  const format = useFormat();
  const query = useQuery(checkoutStatsQuery(client, channel.id, from));
  return (
    <tr className="border-border border-t">
      <th scope="row" className="py-1.5 pr-2 font-medium">
        {channel.name}
      </th>
      {query.data === undefined ? (
        <td colSpan={3}>
          <WidgetData query={query}>{() => null}</WidgetData>
        </td>
      ) : (
        <>
          <td className="num">{format.number(query.data.abandoned_count)}</td>
          <td className="num text-right">
            {format.money(query.data.abandoned_value, query.data.currency)}
          </td>
          <td className="num text-right">{format.number(query.data.recovered_count)}</td>
        </>
      )}
    </tr>
  );
}

export function AbandonedCheckouts({ client, channels, config }: WidgetProps) {
  const t = useT();
  const [opened] = useState(() => Date.now());
  const days = Number(config['days'] ?? 7);
  const from = new Date(opened - days * DAY).toISOString();
  const active = channels.filter((channel) => channel.status === 'active');
  if (active.length === 0) return <EmptyNote>{t(m.data.noChannels)}</EmptyNote>;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-fg text-xs">{t(m.config.days, { count: days })}</p>
      <MiniTable
        head={[t(m.data.channel), t(m.data.abandoned), t(m.data.value), t(m.data.recovered)]}
      >
        {active.map((channel) => (
          <CheckoutRow key={channel.id} client={client} channel={channel} from={from} />
        ))}
      </MiniTable>
    </div>
  );
}

export function LoyaltyOverviewCard({ client, base }: WidgetProps) {
  const t = useT();
  const format = useFormat();
  const query = useQuery(loyaltyQuery(client));
  return (
    <WidgetData query={query}>
      {({ current }) => (
        <div className="flex flex-col gap-2">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            {(
              [
                [m.data.members, current.members_total],
                [m.data.newMembers, current.members_new],
                [m.data.earned, current.points_earned],
                [m.data.redeemed, current.points_redeemed],
              ] as const
            ).map(([label, value]) => (
              <div key={label.key}>
                <dt className="text-muted-fg text-xs">{t(label)}</dt>
                <dd className="num text-lg font-semibold">{format.number(value)}</dd>
              </div>
            ))}
          </dl>
          <WidgetLink href={`${base}/loyalty`}>{t(m.data.viewAll)}</WidgetLink>
        </div>
      )}
    </WidgetData>
  );
}

export function QuickActions({ base, config, allowed }: WidgetProps) {
  const t = useT();
  const chosen = (config['actions'] ?? []) as HomeQuickAction[];
  const actions = HOME_QUICK_ACTIONS.filter(
    (key) =>
      (chosen.length === 0 || chosen.includes(key)) && allowed(QUICK_ACTIONS[key].permission),
  );
  if (actions.length === 0) return <EmptyNote>{t(m.data.noActions)}</EmptyNote>;
  return (
    <div className="flex flex-wrap gap-2">
      {actions.map((key) => (
        <WidgetLink
          key={key}
          href={`${base}${QUICK_ACTIONS[key].path}`}
          className={buttonVariants({ variant: 'secondary' })}
        >
          {t(m.actions[key])}
        </WidgetLink>
      ))}
    </div>
  );
}
