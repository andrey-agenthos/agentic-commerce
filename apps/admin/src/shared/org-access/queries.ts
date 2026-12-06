import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { organizationGet } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

const STALE_MS = 60_000;

/** The organization with the caller's own organization permission codes (`my_permissions`, F02.4). */
export function organizationQuery(client: ApiClientOptions, orgSlug: string) {
  return queryOptions({
    ...operationQueryOptions({ ...client, organization: orgSlug }, organizationGet, {
      id: orgSlug,
    }),
    staleTime: STALE_MS,
  });
}
