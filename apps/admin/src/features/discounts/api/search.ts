import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  brandList,
  categoryList,
  collectionList,
  customerGroupList,
  productList,
  productTypeList,
  tagList,
  variantList,
} from '@commerce/contracts';
import type { PickerOption } from '../../../shared/inputs';
import type { IdEntity } from '../lib/predicate';

export type Client = ApiClientOptions & { environmentId: string };
type Search = (query: string, signal: AbortSignal) => Promise<PickerOption[]>;

/** The picker search of an id field of the condition builder (each entity's `*.list` op). */
export function entitySearch(client: Client, entity: IdEntity): Search {
  const named = async (items: Promise<{ items: { id: string; name: string }[] }>) =>
    (await items).items.map((item) => ({ id: item.id, label: item.name }));
  switch (entity) {
    case 'product':
      return (search) => named(callOperation(client, productList, { first: 20, search }));
    case 'variant':
      return async (search) => {
        const page = await callOperation(client, variantList, { first: 20, search });
        return page.items.map((item) => ({
          id: item.id,
          label: item.display_name,
          secondary: item.sku ?? undefined,
        }));
      };
    case 'category':
      return (search) => named(callOperation(client, categoryList, { first: 20, search }));
    case 'collection':
      return (search) => named(callOperation(client, collectionList, { first: 20, search }));
    case 'brand':
      return (search) => named(callOperation(client, brandList, { first: 20, search }));
    case 'tag':
      return (search) => named(callOperation(client, tagList, { first: 20, search }));
    case 'product_type':
      return (search) => named(callOperation(client, productTypeList, { first: 20, search }));
    case 'customer_group':
      return (search) => named(callOperation(client, customerGroupList, { first: 20, search }));
  }
}
