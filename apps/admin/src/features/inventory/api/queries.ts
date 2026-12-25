import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  assetPreviewUrls,
  channelInventorySettingsGet,
  channelWarehouseList,
  inventoryAvailability,
  inventoryAdjustmentReasonList,
  stockGet,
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
  /** Instants: created at or after `from`, before `to`. */
  from: string | null;
  to: string | null;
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
          ...(filter.from === null ? {} : { created_from: filter.from }),
          ...(filter.to === null ? {} : { created_to: filter.to }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** Preview URLs of up to 200 thumbnails, by asset id. */
export function thumbnailsQuery(
  client: ApiClientOptions,
  environmentId: string,
  assetIds: readonly string[],
) {
  const ids = [...new Set(assetIds)].sort();
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [assetPreviewUrls.name, 'inventory', environmentId, ids] as const,
    queryFn: async ({ signal }) => {
      const batches = await Promise.all(
        [ids.slice(0, 100), ids.slice(100, 200)]
          .filter((batch) => batch.length > 0)
          .map((batch) =>
            callOperation(
              { ...client, environmentId },
              assetPreviewUrls,
              { ids: batch },
              { signal },
            ),
          ),
      );
      return new Map(
        batches.flatMap((answer) =>
          answer.items.flatMap((item) => (item.url === null ? [] : [[item.id, item.url] as const])),
        ),
      );
    },
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
  });
}
