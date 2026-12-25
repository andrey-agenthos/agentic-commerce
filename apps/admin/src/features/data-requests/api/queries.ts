import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { gdprRequestGet, gdprRequestList } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export type Client = ApiClientOptions & { environmentId: string };

/** A request that runs is asked again until it ends. */
const RUNNING_MS = 5_000;

export function dataRequestQuery(client: Client, id: string) {
  return queryOptions({
    ...operationQueryOptions(client, gdprRequestGet, { id }),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'pending' || status === 'processing' ? RUNNING_MS : false;
    },
  });
}

export function customerDataRequestsQuery(client: Client, customerId: string) {
  return queryOptions(
    operationQueryOptions(client, gdprRequestList, {
      filter: { customer_id: { eq: customerId } },
      first: 10,
    }),
  );
}

/** Requests nobody finished for so long that the legal month is near its end. */
export function lateDataRequestsQuery(client: Client, before: string) {
  return queryOptions(
    operationQueryOptions(client, gdprRequestList, {
      filter: {
        and: [
          { status: { in: ['pending', 'scheduled', 'processing', 'failed'] } },
          { created_at: { lt: before } },
        ],
      },
      first: 1,
      include_total: true,
    }),
  );
}
