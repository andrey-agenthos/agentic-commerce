import { exchangeRateList, exchangeRateSettingsGet } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function exchangeRateSettingsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, exchangeRateSettingsGet, {}),
  );
}

export function exchangeRatesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, exchangeRateList, { first: 100 }),
  );
}
