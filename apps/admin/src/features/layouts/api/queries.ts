import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  layoutDefinitionList,
  storefrontClientList,
  storefrontLayoutAllowedActions,
  storefrontLayoutGet,
  storefrontLayoutList,
  storefrontLayoutRevisions,
  storefrontLayoutTargets,
  storefrontLayoutValidate,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions, type QueryClient } from '@tanstack/react-query';

export type Client = ApiClientOptions & { environmentId: string };

type PageInfo = { has_next_page: boolean; end_cursor: string | null };

/** The next page of a cursor list, or undefined on the last one. */
const nextCursor = ({ page_info: info }: { page_info: PageInfo }) =>
  info.has_next_page ? (info.end_cursor ?? undefined) : undefined;

export type LayoutFilter = {
  client_key?: string;
  has_unpublished_changes?: true;
  attention_state?: 'needs_attention';
};

/** The layouts, a page at a time. */
export function layoutsQuery(client: Client, filter: LayoutFilter) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  return infiniteQueryOptions({
    queryKey: [storefrontLayoutList.name, client.environmentId, filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        storefrontLayoutList,
        { ...filter, first: 100, ...(pageParam === undefined ? {} : { after: pageParam }) },
        { signal },
      ),
    getNextPageParam: nextCursor,
  });
}

/** What a layout can be made for: the storefronts with their templates. */
export function layoutTargetsQuery(client: Client) {
  return queryOptions(operationQueryOptions(client, storefrontLayoutTargets, {}));
}

export function layoutQuery(client: Client, id: string) {
  return queryOptions(operationQueryOptions(client, storefrontLayoutGet, { id }));
}

/** The layout with the translations of one language. */
export function layoutTranslationQuery(client: Client, id: string, locale: string) {
  return queryOptions(operationQueryOptions(client, storefrontLayoutGet, { id, locale }));
}

export function allowedActionsQuery(client: Client, id: string) {
  return queryOptions(operationQueryOptions(client, storefrontLayoutAllowedActions, { id }));
}

/** What still stands in the way of publishing the saved draft. */
export function publishChecksQuery(client: Client, id: string) {
  return queryOptions(
    operationQueryOptions(client, storefrontLayoutValidate, { id, for_publish: true }),
  );
}

export function revisionsQuery(client: Client, id: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  return infiniteQueryOptions({
    queryKey: [storefrontLayoutRevisions.name, client.environmentId, id],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        storefrontLayoutRevisions,
        { id, first: 20, ...(pageParam === undefined ? {} : { after: pageParam }) },
        { signal },
      ),
    getNextPageParam: nextCursor,
  });
}

/** Everything read about layouts is stale after a write. */
export function refreshLayouts(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey: [name] }) =>
      typeof name === 'string' &&
      (name.startsWith('storefront_layout.') || name.startsWith('storefront_client.')),
  });
}

/** The storefronts of the environment; the plan allows 10 at most (§5.1). */
export function storefrontsQuery(client: Client) {
  return queryOptions(operationQueryOptions(client, storefrontClientList, { first: 100 }));
}

/** The definition versions a storefront pushed, newest first. */
export function definitionVersionsQuery(client: Client, clientKey: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  return infiniteQueryOptions({
    queryKey: [layoutDefinitionList.name, client.environmentId, clientKey],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        client,
        layoutDefinitionList,
        {
          client_key: clientKey,
          first: 10,
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: nextCursor,
  });
}
