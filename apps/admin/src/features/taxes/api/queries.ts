import { taxClassList, taxRateList } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function taxClassesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxClassList, {}));
}

export function taxRatesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, taxRateList, {}));
}
