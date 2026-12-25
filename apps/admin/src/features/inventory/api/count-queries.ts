import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  productTypeList,
  stockList,
  stocktakeGet,
  stocktakePreviewVariances,
  stockTransferGet,
  variantList,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';
import type { PickerOption } from '../../../shared/inputs';
import { allOf } from '../../../shared/list';

export type Client = ApiClientOptions & { environmentId: string };

export function transferQuery(client: Client, id: string) {
  return queryOptions(operationQueryOptions(client, stockTransferGet, { id }));
}

export function stocktakeQuery(client: Client, id: string) {
  return queryOptions(operationQueryOptions(client, stocktakeGet, { id }));
}

/** What completing would post now; only for `inventory:stocktake_approve`. */
export function stocktakePreviewQuery(client: Client, id: string) {
  return queryOptions(operationQueryOptions(client, stocktakePreviewVariances, { id }));
}

export type PickedVariant = { id: string; name: string; sku: string | null };

async function findVariants(
  client: Client,
  lookup: { search?: string; filter?: Record<string, unknown> },
  signal?: AbortSignal,
): Promise<PickedVariant[]> {
  const page = await callOperation(
    client,
    variantList,
    { first: lookup.filter ? 100 : 20, ...lookup },
    signal ? { signal } : {},
  );
  return page.items.map((item) => ({ id: item.id, name: item.display_name, sku: item.sku }));
}

export function variantSearch(client: Client) {
  return async (query: string, signal: AbortSignal): Promise<PickerOption[]> =>
    (await findVariants(client, { search: query }, signal)).map((item) => ({
      id: item.id,
      label: item.name,
      secondary: item.sku ?? undefined,
    }));
}

export async function variantsBySku(
  client: Client,
  skus: readonly string[],
): Promise<PickedVariant[]> {
  const found: PickedVariant[] = [];
  for (let from = 0; from < skus.length; from += 100) {
    found.push(
      ...(await findVariants(client, { filter: { sku: { in: skus.slice(from, from + 100) } } })),
    );
  }
  return found;
}

/** The variant of a scanned code: its SKU, else its barcode (GTIN). */
export async function variantByCode(
  client: Client,
  code: string,
): Promise<PickedVariant | undefined> {
  const bySku = await findVariants(client, { filter: { sku: { eq: code } } });
  if (bySku[0]) return bySku[0];
  return /^\d{8,14}$/.test(code)
    ? (await findVariants(client, { filter: { gtin: { eq: code } } }))[0]
    : undefined;
}

export function productTypeSearch(client: Client) {
  return async (query: string, signal: AbortSignal): Promise<PickerOption[]> => {
    const page = await callOperation(
      client,
      productTypeList,
      { first: 20, search: query },
      { signal },
    );
    return page.items.map((item) => ({ id: item.id, label: item.name }));
  };
}

export type StockAt = { available: number; incoming: number };
export const stockKey = (variantId: string, warehouseId: string) => `${variantId}@${warehouseId}`;

/** Free and incoming units of the variants in the two warehouses of a transfer. */
export function transferStockQuery(
  client: Client,
  variantIds: readonly string[],
  warehouseIds: readonly string[],
) {
  const variants = [...variantIds].sort();
  const places = [...warehouseIds].sort();
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [stockList.name, 'transfer', client.environmentId, variants, places] as const,
    enabled: variants.length > 0 && places.length > 0,
    queryFn: async ({ signal }) => {
      const found = new Map<string, StockAt>();
      // Two warehouses: 50 variants fill a page of 100 rows.
      for (let from = 0; from < variants.length; from += 50) {
        const filter = allOf({
          variant_id: { in: variants.slice(from, from + 50) },
          warehouse_id: { in: places },
        });
        const page = await callOperation(
          client,
          stockList,
          { first: 100, ...(filter ? { filter } : {}) },
          { signal },
        );
        for (const row of page.items) {
          found.set(stockKey(row.variant.id, row.warehouse.id), {
            available: row.quantity_available,
            incoming: row.quantity_incoming,
          });
        }
      }
      return found;
    },
  });
}
