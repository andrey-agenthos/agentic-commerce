import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { giftCardCurrencies, giftCardEvents, giftCardGet } from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';

type Client = ApiClientOptions & { environmentId: string };

export function giftCardQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, giftCardGet, { id }));
}

export function giftCardCurrenciesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, giftCardCurrencies, {}));
}

/** The whole ledger of a card, newest first, 50 at a time (§12.9 Ledger). */
export function giftCardEventsQuery(client: Client, giftCardId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [giftCardEvents.name, client.environmentId, giftCardId] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        giftCardEvents,
        {
          gift_card_id: giftCardId,
          first: 50,
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}
