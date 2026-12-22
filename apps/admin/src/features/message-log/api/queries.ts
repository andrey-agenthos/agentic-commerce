import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { messageGet, messageList } from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { filterOfSearch, type MessageLogSearch } from '../lib/search';

const PAGE = 50;

/** Pages of `message.list`; the search (without the opened message) is the key. */
export function messagesQuery(
  client: ApiClientOptions,
  environmentId: string,
  search: MessageLogSearch,
) {
  const filters: MessageLogSearch = { ...search, message: undefined };
  const scoped = { ...client, environmentId };
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment in the key identifies it
  return infiniteQueryOptions({
    queryKey: [messageList.name, environmentId, filters] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        scoped,
        messageList,
        {
          ...filterOfSearch(filters),
          first: PAGE,
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

export function messageQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, messageGet, { id }));
}
