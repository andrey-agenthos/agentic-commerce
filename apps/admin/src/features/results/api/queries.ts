import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { journeyGet, journeyResults } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function journeyResultsQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, journeyResults, { id }));
}

export function journeyNameQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, journeyGet, { id }));
}
