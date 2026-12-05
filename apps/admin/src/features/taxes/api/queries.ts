import {
  channelList,
  channelTaxConfigGet,
  taxAppListAvailable,
  taxClassList,
  taxRateList,
} from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function taxClassesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxClassList, {}));
}

export function taxRatesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxRateList, {}));
}

export function channelTaxConfigQuery(
  client: ApiClientOptions,
  environmentId: string,
  channelId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, channelTaxConfigGet, {
      channel_id: channelId,
    }),
  );
}

export function taxAppsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxAppListAvailable, {}));
}

export function simulatorChannelsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, channelList, {}));
}
