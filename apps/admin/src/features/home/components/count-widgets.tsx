import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { encodeFilter, type FilterChip } from '../../../shared/list';
import {
  NOT_CAPTURED,
  ordersToCaptureQuery,
  ordersToFulfillQuery,
  pendingReviewsQuery,
  returnCountQuery,
  shipmentCountQuery,
  TO_FULFILL,
} from '../api/queries';
import { homeMessages as m } from '../lib/messages';
import { CountBody, WidgetData, WidgetLink, type WidgetProps } from './widget-parts';

const HOUR = 3_600_000;

const listHref = (path: string, chips: FilterChip[], sort?: string) =>
  `${path}?${new URLSearchParams({
    filter: encodeFilter(chips) ?? '',
    ...(sort === undefined ? {} : { sort }),
  }).toString()}`;

function useOldest() {
  const t = useT();
  const format = useFormat();
  return (at: string | null | undefined) =>
    at ? t(m.data.oldest, { when: format.relative(at) }) : null;
}

export function OrdersToFulfill({ client, base, channelIds, config }: WidgetProps) {
  const t = useT();
  const oldest = useOldest();
  const [opened] = useState(() => Date.now());
  const hours = Number(config['older_than_hours'] ?? 0);
  const before = hours === 0 ? null : new Date(opened - hours * HOUR).toISOString();
  const query = useQuery(ordersToFulfillQuery(client, channelIds, before));
  return (
    <WidgetData query={query}>
      {(data) => (
        <CountBody
          count={data.total_count ?? 0}
          note={oldest(data.items[0]?.placed_at) ?? t(m.data.nothingToFulfill)}
          href={listHref(
            `${base}/orders`,
            [
              { field: 'status', op: 'in', value: [...TO_FULFILL] },
              { field: 'is_on_hold', op: 'eq', value: false },
            ],
            'placed_at',
          )}
        />
      )}
    </WidgetData>
  );
}

export function OrdersToCapture({ client, base, channelIds }: WidgetProps) {
  const t = useT();
  const oldest = useOldest();
  const query = useQuery(ordersToCaptureQuery(client, channelIds));
  return (
    <WidgetData query={query}>
      {(data) => (
        <CountBody
          count={data.total_count ?? 0}
          note={oldest(data.items[0]?.placed_at) ?? t(m.data.nothingToCapture)}
          href={listHref(
            `${base}/orders`,
            [
              { field: 'authorize_status', op: 'in', value: ['full'] },
              { field: 'charge_status', op: 'in', value: [...NOT_CAPTURED] },
            ],
            'placed_at',
          )}
        />
      )}
    </WidgetData>
  );
}

export function ReturnsToProcess({ client, base, channelIds }: WidgetProps) {
  const t = useT();
  const requested = useQuery(returnCountQuery(client, channelIds, 'requested'));
  const received = useQuery(returnCountQuery(client, channelIds, 'received'));
  return (
    <WidgetData query={requested}>
      {(first) => (
        <WidgetData query={received}>
          {(second) => {
            const counts = { requested: first.total_count ?? 0, received: second.total_count ?? 0 };
            const count = counts.requested + counts.received;
            return (
              <CountBody
                count={count}
                note={count === 0 ? t(m.data.noReturns) : t(m.data.returnsSplit, counts)}
                href={listHref(`${base}/returns`, [
                  { field: 'status', op: 'in', value: ['requested', 'received'] },
                ])}
              />
            );
          }}
        </WidgetData>
      )}
    </WidgetData>
  );
}

export function DeliveryExceptions({ client, base, channelIds }: WidgetProps) {
  const t = useT();
  const exceptions = useQuery(shipmentCountQuery(client, channelIds, 'exception'));
  const stuck = useQuery(shipmentCountQuery(client, channelIds, 'stuck'));
  const path = `${base}/shipments`;
  return (
    <WidgetData query={exceptions}>
      {(first) => (
        <WidgetData query={stuck}>
          {(second) => {
            const count = first.total_count ?? 0;
            const late = second.total_count ?? 0;
            return (
              <CountBody
                count={count}
                note={
                  late > 0 ? (
                    <WidgetLink
                      href={listHref(path, [{ field: 'is_stuck', op: 'eq', value: true }])}
                    >
                      {t(m.data.stuck, { count: late })}
                    </WidgetLink>
                  ) : count === 0 ? (
                    t(m.data.noProblems)
                  ) : null
                }
                href={listHref(path, [
                  { field: 'tracking_status', op: 'in', value: ['exception'] },
                ])}
              />
            );
          }}
        </WidgetData>
      )}
    </WidgetData>
  );
}

export function ReviewsPending({ client, base, channelIds }: WidgetProps) {
  const t = useT();
  const oldest = useOldest();
  const query = useQuery(pendingReviewsQuery(client, channelIds));
  return (
    <WidgetData query={query}>
      {(data) => (
        <CountBody
          count={data.total_count ?? 0}
          note={oldest(data.items[0]?.created_at) ?? t(m.data.noReviews)}
          href={`${base}/reviews`}
        />
      )}
    </WidgetData>
  );
}
