import {
  attributeGet,
  attributeGroupList,
  attributeList,
  attributeValueList,
  attributeValidateExisting,
} from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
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
