import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  attributeList,
  menuGet,
  pageGet,
  pageTypeGet,
  pageTypeList,
  seoSettingsGet,
  type Attribute,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function pageQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, pageGet, { id }));
}

export function pageTypesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, pageTypeList, { first: 100 }),
  );
}

export function menuQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, menuGet, { id }));
}

export function seoSettingsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, seoSettingsGet, {}));
}

export function pageTypeQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, pageTypeGet, { id }));
}

/** Every attribute that pages can have (`attribute_type = page_type`), with its full definition. */
export function pageAttributesQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  return queryOptions({
    queryKey: ['attribute.list', environmentId, 'page-attributes'],
    queryFn: async () => {
      const found: Attribute[] = [];
      let after: string | undefined;
      do {
        const page = await callOperation({ ...client, environmentId }, attributeList, {
          first: 100,
          filter: { attribute_type: { eq: 'page_type' } },
          ...(after === undefined ? {} : { after }),
        });
        found.push(...page.items);
        after = page.page_info.has_next_page ? (page.page_info.end_cursor ?? undefined) : undefined;
      } while (after !== undefined);
      return found;
    },
  });
}
