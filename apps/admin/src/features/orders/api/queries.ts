import {
  channelList,
  channelOrderSettingsGet,
  draftOrderGet,
  orderEditGet,
  orderGet,
  orderTimeline,
  returnGet,
  returnReasonList,
  warehouseList,
} from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function orderQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, orderGet, { id }));
}

export function orderTimelineQuery(
  client: ApiClientOptions,
  environmentId: string,
  id: string,
  types?: string[],
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, orderTimeline, {
      id,
      first: 100,
      ...(types ? { types } : {}),
    }),
  );
}

/** F18 §12.9: the order settings of one channel (the §5.14 defaults until first saved). */
export function channelOrderSettingsQuery(
  client: ApiClientOptions,
  environmentId: string,
  channelId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelOrderSettingsGet, {
      channel_id: channelId,
    }),
  );
}

/** F18 §12.10: every return and refund reason, active or not. */
export function allReturnReasonsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, returnReasonList, { first: 100 }),
  );
}

/** The channels of the environment (order settings overview). */
export function draftChannelsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelList, { first: 100 }),
  );
}

/** F18 §12.5: one return with its lines. */
export function returnQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, returnGet, { id }));
}

/** F18 §12.6: one draft order with what completion still needs. */
export function draftQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, draftOrderGet, { id }));
}

/** F18 §12.7: one order edit with its staged operations and last preview. */
export function orderEditQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, orderEditGet, { edit_id: id }),
  );
}

/** The warehouses goods can come back to. */
export function returnWarehousesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, warehouseList, { first: 100 }),
  );
}
