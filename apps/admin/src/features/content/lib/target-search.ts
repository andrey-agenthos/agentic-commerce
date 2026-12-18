import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  brandList,
  categoryList,
  collectionList,
  pageList,
  productList,
} from '@commerce/contracts';
import type { PickerOption } from '../../../shared/inputs';

export type TargetSearch = (query: string, signal: AbortSignal) => Promise<PickerOption[]>;

/** The owner list operation that finds link and redirect targets of a type (menus, redirects). */
export function targetSearch(client: ApiClientOptions, type: string): TargetSearch {
  const names = (items: readonly { id: string; name: string }[]) =>
    items.map((item) => ({ id: item.id, label: item.name }));
  switch (type) {
    case 'category':
      return async (search) =>
        names((await callOperation(client, categoryList, { first: 20, search })).items);
    case 'collection':
      return async (search) =>
        names((await callOperation(client, collectionList, { first: 20, search })).items);
    case 'brand':
      return async (search) =>
        names((await callOperation(client, brandList, { first: 20, search })).items);
    case 'product':
      return async (search) =>
        names((await callOperation(client, productList, { first: 20, search })).items);
    case 'page':
      return async (search) =>
        (await callOperation(client, pageList, { first: 20, search })).items.map((item) => ({
          id: item.id,
          label: item.title,
        }));
    default:
      return () => Promise.resolve([]);
  }
}
