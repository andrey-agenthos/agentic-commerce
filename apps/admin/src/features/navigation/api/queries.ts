import { dashboardNavigation } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

/** Badges are cached 60 s on the server too (F25 8.1); the sidebar refreshes at the same pace. */
const STALE_MS = 60_000;

export function navigationQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions({
    ...operationQueryOptions({ ...client, environmentId }, dashboardNavigation, {}),
    staleTime: STALE_MS,
    refetchInterval: STALE_MS,
  });
}
