import { discountSettingsGet, promotionGet, promotionList } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function promotionQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, promotionGet, { id }));
}

export function discountSettingsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, discountSettingsGet, {}));
}

/** The promotions the calendar draws: the first 100 by start (F13 §12.1 calendar). */
export function promotionCalendarQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, promotionList, {
      first: 100,
      sort: [{ field: 'starts_at', direction: 'asc', nulls: 'last' }],
    }),
  );
}
