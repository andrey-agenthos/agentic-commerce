import { permissionList, roleList } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

const STALE_MS = 60_000;

export function rolesQuery(client: ApiClientOptions) {
  return queryOptions({
    ...operationQueryOptions(client, roleList, { first: 100 }),
    staleTime: STALE_MS,
  });
}

export function permissionCatalogQuery(client: ApiClientOptions) {
  return queryOptions({
    ...operationQueryOptions(client, permissionList, {}),
    staleTime: STALE_MS,
  });
}
