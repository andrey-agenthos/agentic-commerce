import {
  customerAddressList,
  customerGet,
  customerNoteList,
  customerTimeline,
} from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function customerQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, customerGet, { id }));
}

export function customerAddressesQuery(
  client: ApiClientOptions,
  environmentId: string,
  customerId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, customerAddressList, {
      customer_id: customerId,
    }),
  );
}

export function customerNotesQuery(
  client: ApiClientOptions,
  environmentId: string,
  customerId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, customerNoteList, {
      customer_id: customerId,
    }),
  );
}

export function customerTimelineQuery(
  client: ApiClientOptions,
  environmentId: string,
  customerId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, customerTimeline, { id: customerId }),
  );
}
