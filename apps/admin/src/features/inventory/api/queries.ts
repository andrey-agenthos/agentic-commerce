import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  channelInventorySettingsGet,
  channelWarehouseList,
  inventoryAvailability,
  inventoryAdjustmentReasonList,
  stockGet,
  stockGrid,
  stockList,
  stockMovementList,
  warehouseList,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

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
