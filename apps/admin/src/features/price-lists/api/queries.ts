import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { priceListEntryList, priceListGet } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function priceListQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, priceListGet, { id }));
}

/** The entries of a list, oldest first, `limit` at a time ("Show more" raises it). */
export function priceListEntriesQuery(
  client: ApiClientOptions,
  environmentId: string,
  priceListId: string,
  limit: number,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, priceListEntryList, {
      price_list_id: priceListId,
      first: limit,
    }),
  );
}
