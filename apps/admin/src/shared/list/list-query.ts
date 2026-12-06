import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import type { PageInfo } from '@commerce/contracts';
import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import type { ListDefinition, ListRow } from './definition';
import { listInputFor, type ListState } from './list-state';

export type ListResult<Row extends ListRow> = {
  items: Row[];
  page_info: PageInfo;
  total_count?: number;
  total_count_is_estimate?: boolean;
};

/**
 * The list query. The key is the operation name plus its input (the client's key shape), so a
 * loader and the page share one cache entry; the previous page stays on screen while the next
 * loads (12.5 "keep previous data with a subtle progress bar").
 */
export function listQuery<Row extends ListRow>(
  api: ApiClientOptions,
  environmentId: string,
  definition: ListDefinition<Row>,
  state: ListState,
) {
  return queryOptions({
    ...operationQueryOptions(
      { ...api, environmentId },
      definition.operation,
      listInputFor(state, definition as never) as never,
    ),
    select: (data): ListResult<Row> => data as ListResult<Row>,
    placeholderData: keepPreviousData,
  });
}
