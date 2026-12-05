import { dashboardContext, dashboardSwitchTargets } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

/** The caches are per user and short-lived: permissions and targets can change (F25 13). */
const STALE_MS = 60_000;

export function switchTargetsQuery(client: ApiClientOptions) {
  return queryOptions({
    ...operationQueryOptions(client, dashboardSwitchTargets, {}),
    staleTime: STALE_MS,
  });
}

export function dashboardContextQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions({
    ...operationQueryOptions({ ...client, environmentId }, dashboardContext, {}),
    staleTime: STALE_MS,
  });
}
