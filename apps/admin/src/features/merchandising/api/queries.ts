import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { productList, relationListForProduct } from '@commerce/contracts';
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
