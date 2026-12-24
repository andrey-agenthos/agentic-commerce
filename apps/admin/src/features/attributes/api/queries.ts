import {
  attributeGet,
  attributeGroupList,
  attributeList,
  attributeValueList,
  attributeUsage,
  attributeValidateExisting,
} from '@commerce/contracts';
import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

type Client = ApiClientOptions;

export function attributeQuery(client: Client, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, attributeGet, { id }));
}

export function attributeGroupsQuery(client: Client, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, attributeGroupList, { first: 100 }),
  );
}

export function attributeSlugQuery(client: Client, environmentId: string, slug: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, attributeList, {
      first: 1,
      filter: { slug: { eq: slug } },
    }),
  );
}

export function attributeUsageQuery(client: Client, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, attributeUsage, { id }));
}

export function validateExistingQuery(client: Client, environmentId: string, id: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, attributeValidateExisting, {
      id,
      first: 100,
    }),
  );
}

export const PAGE = 100;

/** One page of values for the Values tab (cursor pages of 100, F06 §12.3.2). */
export function valuesPageQuery(
  client: Client,
  environmentId: string,
  attribute: string,
  options: { after: string | undefined; search: string; archived: boolean },
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, attributeValueList, {
      attribute,
      first: PAGE,
      include_total: true,
      ...(options.after ? { after: options.after } : {}),
      ...(options.search !== '' ? { search: options.search } : {}),
      ...(options.archived ? {} : { filter: { is_archived: { eq: false } } }),
    }),
  );
}

/** Picker options of a choice attribute (F06 §12.4.2): non-archived values, 50 per page, optional search. */
export function choiceOptionsQuery(
  client: Client,
  environmentId: string,
  attribute: string,
  search: string,
) {
  return queryOptions({
    ...operationQueryOptions({ ...client, environmentId }, attributeValueList, {
      attribute,
      first: 50,
      filter: { is_archived: { eq: false } },
      ...(search === '' ? {} : { search }),
    }),
    staleTime: 30_000,
  });
}

/** The attributes of these slugs (the full definitions the renderer and the type editor need). */
export function attributesBySlugQuery(
  client: Client,
  environmentId: string,
  slugs: readonly string[],
) {
  const sorted = [...slugs].sort();
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  return queryOptions({
    queryKey: ['attribute.list', environmentId, 'by-slug', sorted],
    queryFn: async () => {
      const chunks: string[][] = [];
      for (let index = 0; index < sorted.length; index += 100) {
        chunks.push(sorted.slice(index, index + 100));
      }
      const pages = await Promise.all(
        chunks.map((chunk) =>
          callOperation({ ...client, environmentId }, attributeList, {
            first: 100,
            filter: { slug: { in: chunk } },
          }),
        ),
      );
      return pages.flatMap((page) => page.items);
    },
  });
}
