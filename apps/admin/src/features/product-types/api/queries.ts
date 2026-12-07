import { attributeList, productList, productTypeGet, taxClassList } from '@commerce/contracts';
import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { queryOptions } from '@tanstack/react-query';

export function productTypeQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, productTypeGet, { id }));
}

/** F12 tax classes for the Tax class select. */
export function taxClassesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions({
    ...operationQueryOptions({ ...client, environmentId }, taxClassList, {}),
    staleTime: 60_000,
  });
}

/** Product attributes for the assign dialog (F06 §12.7), filtered by search, input type and group. */
export function assignableAttributesQuery(
  client: ApiClientOptions,
  environmentId: string,
  search: string,
  inputType: string,
  groupId: string,
) {
  return queryOptions({
    ...operationQueryOptions({ ...client, environmentId }, attributeList, {
      first: 100,
      filter: {
        attribute_type: { eq: 'product_type' },
        ...(inputType === '' ? {} : { input_type: { eq: inputType } }),
        ...(groupId === '' ? {} : { group_id: { eq: groupId } }),
      },
      ...(search.trim() === '' ? {} : { search: search.trim() }),
    }),
    staleTime: 10_000,
  });
}

/** The first products of a type for the "Products using this type" card (§12.6). */
export function typeProductsQuery(client: ApiClientOptions, environmentId: string, typeId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, productList, {
      first: 5,
      filter: { product_type: { eq: typeId } },
    }),
  );
}
