import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  categoryGet,
  categoryProducts,
  categoryTree,
  productList,
  type CategoryNode,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { PickerOption } from '../../../shared/inputs';
import { allRows, searchRows } from '../lib/tree';

export type Client = ApiClientOptions & { environmentId: string };

export function categoryQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, categoryGet, { id }));
}

export function categoryTreeQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, categoryTree, { include_counts: true }),
  );
}

export type ProductsFilter = { id: string; search: string; descendants: boolean };

/** The products of a category in storefront order: the pinned ones first. */
export function categoryProductsQuery(client: Client, filter: ProductsFilter) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  return infiniteQueryOptions({
    queryKey: [categoryProducts.name, client.environmentId, filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        categoryProducts,
        {
          id: filter.id,
          first: 50,
          include_descendants: filter.descendants,
          ...(filter.search === '' ? {} : { search: filter.search }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (page) =>
      page.page_info.has_next_page ? (page.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** Categories by name for a picker, each with the path above it; from the tree already loaded. */
export function categoryOptions(
  nodes: readonly CategoryNode[],
  query: string,
  allowed: (id: string) => boolean = () => true,
): PickerOption[] {
  const { matches } = searchRows(allRows(nodes), query);
  return allRows(nodes)
    .filter(({ node }) => matches.has(node.id) && allowed(node.id))
    .slice(0, 20)
    .map(({ node }) => ({ id: node.id, label: node.name, secondary: node.slug_path }));
}

export function productSearch(client: Client) {
  return async (query: string, signal: AbortSignal): Promise<PickerOption[]> => {
    const page = await callOperation(client, productList, { first: 20, search: query }, { signal });
    return page.items.map((item) => ({ id: item.id, label: item.name, secondary: item.slug }));
  };
}
