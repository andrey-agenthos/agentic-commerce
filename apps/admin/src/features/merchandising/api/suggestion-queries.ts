import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { relationList } from '@commerce/contracts';
import { infiniteQueryOptions } from '@tanstack/react-query';
import { allOf } from '../../../shared/list';
import { suggestionFilter, type SuggestionsSearch } from '../lib/suggestion-search';

/** §12.3: suggested relations of one tab, highest score first. */
export function suggestionsQuery(
  client: ApiClientOptions,
  environmentId: string,
  search: SuggestionsSearch,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [relationList.name, 'suggestions', environmentId, search] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        relationList,
        {
          first: 50,
          include_total: true,
          filter: allOf(suggestionFilter(search)),
          sort: [{ field: 'score', direction: 'desc' }],
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}
