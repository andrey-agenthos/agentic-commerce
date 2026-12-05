import { organizationCreate, organizationListMine } from '@commerce/contracts';
import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import type { z } from 'zod';

const STALE_MS = 60_000;

export function myOrganizationsQuery(client: ApiClientOptions) {
  return queryOptions({
    ...operationQueryOptions(client, organizationListMine, { first: 100 }),
    staleTime: STALE_MS,
  });
}

export async function createOrganization(
  client: ApiClientOptions,
  queryClient: QueryClient,
  input: z.input<typeof organizationCreate.input>,
) {
  const created = await callOperation(client, organizationCreate, input);
  await queryClient.invalidateQueries({ queryKey: [organizationListMine.name] });
  return created;
}
