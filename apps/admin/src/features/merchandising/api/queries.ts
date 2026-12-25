import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  categoryGet,
  categoryList,
  collectionList,
  productGet,
  productList,
  relationListForProduct,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';
import type { PickerOption } from '../../../shared/inputs';

export function productRelationsQuery(
  client: ApiClientOptions,
  environmentId: string,
  productId: string,
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, relationListForProduct, {
      product_id: productId,
      include_suggested: true,
    }),
  );
}

/** The products whose name or SKU matches, for the pickers. */
export function productSearch(client: ApiClientOptions, environmentId: string) {
  return async (query: string, signal: AbortSignal): Promise<PickerOption[]> => {
    const page = await callOperation(
      { ...client, environmentId },
      productList,
      { first: 20, search: query },
      { signal },
    );
    return page.items.map((product) => ({ id: product.id, label: product.name }));
  };
}

/** The categories whose name matches, with the path that tells two of one name apart. */
export function categorySearch(client: ApiClientOptions, environmentId: string) {
  return async (query: string, signal: AbortSignal): Promise<PickerOption[]> => {
    const page = await callOperation(
      { ...client, environmentId },
      categoryList,
      { first: 20, search: query },
      { signal },
    );
    return page.items.map((category) => ({
      id: category.id,
      label: category.name,
      secondary: category.slug_path,
    }));
  };
}

/** One category by id as a picker option, for a filter or link that has only the id. */
export function categoryOptionQuery(
  client: ApiClientOptions,
  environmentId: string,
  id: string | undefined,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [categoryGet.name, environmentId, 'option', id] as const,
    queryFn: async ({ signal }): Promise<PickerOption> => {
      const category = await callOperation(
        { ...client, environmentId },
        categoryGet,
        { id: id ?? '' },
        { signal },
      );
      return { id: category.id, label: category.name };
    },
    enabled: id !== undefined,
  });
}

/** One product by id as a picker option, for a link that names it. */
export function productOptionQuery(
  client: ApiClientOptions,
  environmentId: string,
  id: string | undefined,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [productGet.name, environmentId, 'option', id] as const,
    queryFn: async ({ signal }): Promise<PickerOption> => {
      const product = await callOperation(
        { ...client, environmentId },
        productGet,
        { id: id ?? '' },
        { signal },
      );
      return { id: product.id, label: product.name };
    },
    enabled: id !== undefined,
  });
}

/** The collections whose name matches, for the `same_collection` condition. */
export function collectionSearch(client: ApiClientOptions, environmentId: string) {
  return async (query: string, signal: AbortSignal): Promise<PickerOption[]> => {
    const page = await callOperation(
      { ...client, environmentId },
      collectionList,
      { first: 20, search: query },
      { signal },
    );
    return page.items.map((collection) => ({ id: collection.id, label: collection.name }));
  };
}

/** The product an edited setting refers to, for its name; idle without one. */
export function productNameQuery(
  client: ApiClientOptions & { environmentId: string },
  id: string | null,
) {
  return queryOptions({
    ...operationQueryOptions(client, productGet, { id: id ?? '' }),
    enabled: id !== null,
  });
}
