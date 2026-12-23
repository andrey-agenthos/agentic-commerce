import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  channelInventorySettingsGet,
  channelWarehouseList,
  inventoryAvailability,
  inventoryAdjustmentReasonList,
  stockGet,
  stockGrid,
  stockList,
  type STOCK_NOTIFICATION_STATUS_VALUES,
  stockMovementList,
  stockNotificationRequestList,
  stockNotificationRequestSummary,
  warehouseList,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';

export function channelWarehousesQuery(
  client: ApiClientOptions,
  environmentId: string,
  channelId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelWarehouseList, {
      channel_id: channelId,
    }),
  );
}

export function channelInventorySettingsQuery(
  client: ApiClientOptions,
  environmentId: string,
  channelId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelInventorySettingsGet, {
      channel_id: channelId,
    }),
  );
}

export function reasonsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, inventoryAdjustmentReasonList, {
      first: 100,
    }),
  );
}

export function warehouseChoicesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, warehouseList, { first: 100 }),
  );
}

export type GridQueryInput = {
  search: string;
  onlyStocked: boolean;
  warehouseIds: readonly string[];
  first: number;
};

export function stockGridQuery(
  client: ApiClientOptions,
  environmentId: string,
  input: GridQueryInput,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, stockGrid, {
      first: input.first,
      ...(input.search === '' ? {} : { search: input.search }),
      ...(input.onlyStocked ? { only_stocked: true } : {}),
      ...(input.warehouseIds.length === 0 ? {} : { warehouse_ids: [...input.warehouseIds] }),
      sort: [{ field: 'sku', direction: 'asc', nulls: 'last' }],
    }),
  );
}

export function stockDetailQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, stockGet, { id }));
}

export function stockMovementsQuery(
  client: ApiClientOptions,
  environmentId: string,
  stockId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, stockMovementList, {
      first: 20,
      filter: { stock_id: { eq: stockId } },
    }),
  );
}

export function variantStockQuery(
  client: ApiClientOptions,
  environmentId: string,
  variantId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, stockList, {
      first: 100,
      filter: { variant_id: { eq: variantId } },
    }),
  );
}

export function availabilityQuery(
  client: ApiClientOptions,
  environmentId: string,
  variantId: string,
  channelId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, inventoryAvailability, {
      variant_ids: [variantId],
      channel_id: channelId,
    }),
  );
}

export function notifyMeSummaryQuery(
  client: ApiClientOptions,
  environmentId: string,
  channelId: string | null,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, stockNotificationRequestSummary, {
      limit: 200,
      ...(channelId === null ? {} : { channel_id: channelId }),
    }),
  );
}

export type NotifyMeRequestsFilter = {
  channelId: string | null;
  status: (typeof STOCK_NOTIFICATION_STATUS_VALUES)[number] | null;
  variantId: string | null;
};

export function notifyMeRequestsQuery(
  client: ApiClientOptions,
  environmentId: string,
  filter: NotifyMeRequestsFilter,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [stockNotificationRequestList.name, environmentId, filter] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        stockNotificationRequestList,
        {
          first: 50,
          ...(pageParam === undefined ? {} : { after: pageParam }),
          ...(filter.channelId === null ? {} : { channel_id: filter.channelId }),
          ...(filter.status === null ? {} : { status: filter.status }),
          ...(filter.variantId === null ? {} : { variant_id: filter.variantId }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}
