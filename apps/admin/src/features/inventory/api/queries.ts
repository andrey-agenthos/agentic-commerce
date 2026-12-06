import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  channelInventorySettingsGet,
  channelWarehouseList,
  inventoryAdjustmentReasonList,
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
