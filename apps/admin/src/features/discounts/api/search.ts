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
type Lookup = { first: number; search?: string; filter?: Record<string, unknown> };

function entityOptions(
  client: Client,
  entity: IdEntity,
  lookup: Lookup,
  signal?: AbortSignal,
): Promise<PickerOption[]> {
  const options = signal ? { signal } : {};
  const named = async (items: Promise<{ items: { id: string; name: string }[] }>) =>
    (await items).items.map((item) => ({ id: item.id, label: item.name }));
  switch (entity) {
    case 'product':
      return named(callOperation(client, productList, lookup, options));
    case 'variant':
      return callOperation(client, variantList, lookup, options).then((page) =>
        page.items.map((item) => ({
          id: item.id,
          label: item.display_name,
          secondary: item.sku ?? undefined,
        })),
      );
    case 'category':
      return named(callOperation(client, categoryList, lookup, options));
    case 'collection':
      return named(callOperation(client, collectionList, lookup, options));
    case 'brand':
      return named(callOperation(client, brandList, lookup, options));
    case 'tag':
      return named(callOperation(client, tagList, lookup, options));
    case 'product_type':
      return named(callOperation(client, productTypeList, lookup, options));
    case 'customer_group':
      return named(callOperation(client, customerGroupList, lookup, options));
  }
}

/** The picker search of an id field of the condition builder (each entity's `*.list` op). */
export function entitySearch(client: Client, entity: IdEntity): Search {
  return (search, signal) => entityOptions(client, entity, { first: 20, search }, signal);
}

/** The names of saved ids, up to the 100 rows a list page holds. */
export function entityNames(
  client: Client,
  entity: IdEntity,
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<PickerOption[]> {
  const asked = ids.slice(0, 100);
  // `customer_group.list` has no filter: a store has few groups, the first page holds them.
  const lookup =
    entity === 'customer_group' ? { first: 100 } : { first: 100, filter: { id: { in: asked } } };
  return entityOptions(client, entity, lookup, signal);
}
