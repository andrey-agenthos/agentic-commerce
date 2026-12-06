import { collectionGet } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function collectionQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, collectionGet, { id }));
}
