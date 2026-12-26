import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  checkoutStats,
  dashboardLayoutGet,
  dashboardLayoutListShared,
  loyaltyReportOverview,
  orderList,
  returnList,
  reviewList,
  shipmentList,
  stockList,
  stockTransferList,
  stocktakeList,
} from '@commerce/contracts';
import { allOf } from '../../../shared/list';

export type Client = ApiClientOptions & { environmentId: string };

const MINUTE = 60_000;
const LIVE = { staleTime: MINUTE / 2, refetchInterval: MINUTE } as const;
const SLOW = { staleTime: MINUTE, refetchInterval: 5 * MINUTE } as const;

const filterText = (conditions: Record<string, unknown>) => {
  const filter = allOf(conditions);
  return filter === undefined ? {} : { filter: JSON.stringify(filter) };
};
/** The header channel filter as a condition; empty means every channel. */
const channelIn = (ids: readonly string[]) => (ids.length === 0 ? {} : { channel_id: { in: ids } });

export const homeLayoutQuery = (client: Client) =>
  operationQueryOptions(client, dashboardLayoutGet, {});

export const sharedLayoutsQuery = (client: Client) =>
  operationQueryOptions(client, dashboardLayoutListShared, {});

export const TO_FULFILL = ['unfulfilled', 'partially_fulfilled'] as const;
export const ordersToFulfillQuery = (
  client: Client,
  channels: readonly string[],
  placedBefore: string | null,
) => ({
  ...operationQueryOptions(client, orderList, {
    first: 1,
    include_total: true,
    sort: JSON.stringify([{ field: 'placed_at', direction: 'asc' }]),
    ...filterText({
      status: { in: TO_FULFILL },
      is_on_hold: { eq: false },
      ...channelIn(channels),
      ...(placedBefore === null ? {} : { placed_at: { lte: placedBefore } }),
    }),
  }),
  ...LIVE,
});

export const NOT_CAPTURED = ['none', 'partial'] as const;
export const ordersToCaptureQuery = (client: Client, channels: readonly string[]) => ({
  ...operationQueryOptions(client, orderList, {
    first: 1,
    include_total: true,
    sort: JSON.stringify([{ field: 'placed_at', direction: 'asc' }]),
    ...filterText({
      authorize_status: { eq: 'full' },
      charge_status: { in: NOT_CAPTURED },
      ...channelIn(channels),
    }),
  }),
  ...LIVE,
});

export const returnCountQuery = (
  client: Client,
  channels: readonly string[],
  status: 'requested' | 'received',
) => ({
  ...operationQueryOptions(client, returnList, {
    first: 1,
    include_total: true,
    ...filterText({ status: { eq: status }, ...channelIn(channels) }),
  }),
  ...LIVE,
});

export const shipmentCountQuery = (
  client: Client,
  channels: readonly string[],
  problem: 'exception' | 'stuck',
) => ({
  ...operationQueryOptions(client, shipmentList, {
    first: 1,
    include_total: true,
    ...filterText({
      ...(problem === 'stuck'
        ? { is_stuck: { eq: true } }
        : { tracking_status: { in: ['exception'] } }),
      ...channelIn(channels),
    }),
  }),
  ...SLOW,
});

export const lowStockQuery = (client: Client, limit: number) => ({
  ...operationQueryOptions(client, stockList, {
    first: limit,
    include_total: true,
    stock_status: ['low'],
    sort: JSON.stringify([{ field: 'quantity_available', direction: 'asc' }]),
  }),
  ...SLOW,
});

export const ON_THE_WAY = ['in_transit', 'partially_received'] as const;
export const incomingTransfersQuery = (client: Client) => ({
  ...operationQueryOptions(client, stockTransferList, {
    first: 10,
    include_total: true,
    ...filterText({ status: { in: ON_THE_WAY } }),
  }),
  ...SLOW,
});

export const COUNTING = ['counting', 'review'] as const;
export const openStocktakesQuery = (client: Client) => ({
  ...operationQueryOptions(client, stocktakeList, {
    first: 10,
    include_total: true,
    ...filterText({ status: { in: COUNTING } }),
  }),
  ...SLOW,
});

export const pendingReviewsQuery = (client: Client, channels: readonly string[]) => ({
  ...operationQueryOptions(client, reviewList, {
    first: 1,
    include_total: true,
    status: ['pending'],
    order: 'oldest',
    ...(channels.length === 0 ? {} : { channel_ids: [...channels] }),
  }),
  ...SLOW,
});

export const checkoutStatsQuery = (client: Client, channelId: string, from: string) => ({
  ...operationQueryOptions(client, checkoutStats, { channel_id: channelId, from }),
  ...SLOW,
});

export const loyaltyQuery = (client: Client) => ({
  ...operationQueryOptions(client, loyaltyReportOverview, { period: '30d' }),
  ...SLOW,
});
