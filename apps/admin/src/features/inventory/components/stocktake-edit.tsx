import { callOperation } from '@commerce/api-client';
import { productTypeList, variantList, type Stocktake } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import type { Client } from '../api/count-queries';
import { StocktakeDialog } from './stocktake-dialog';

/** The edit dialog of a draft, opened once the names of its products and types are known. */
export function StocktakeEdit({
  client,
  take,
  onClose,
}: {
  client: Client;
  take: Stocktake;
  onClose: () => void;
}) {
  const variantIds = take.scope.variant_ids ?? [];
  const typeIds = take.scope.product_type_ids ?? [];
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const names = useQuery({
    queryKey: ['stocktake-scope-names', client.environmentId, variantIds, typeIds],
    queryFn: async ({ signal }) => {
      const byId = (ids: readonly string[]) => ({ first: 100, filter: { id: { in: ids } } });
      const [variants, types] = await Promise.all([
        variantIds.length === 0
          ? []
          : callOperation(client, variantList, byId(variantIds), { signal }).then((page) =>
              page.items.map((item) => ({ id: item.id, label: item.display_name })),
            ),
        typeIds.length === 0
          ? []
          : callOperation(client, productTypeList, byId(typeIds), { signal }).then((page) =>
              page.items.map((item) => ({ id: item.id, label: item.name })),
            ),
      ]);
      return { variants, types };
    },
  });
  if (names.isPending) return null;
  // Without the right to read products the ids stand in, so saving keeps the scope.
  const label = (found: readonly { id: string; label: string }[] | undefined, id: string) =>
    found?.find((item) => item.id === id) ?? { id, label: id };
  return (
    <StocktakeDialog
      edited={{
        take,
        variants: variantIds.map((id) => label(names.data?.variants, id)),
        types: typeIds.map((id) => label(names.data?.types, id)),
      }}
      onClose={onClose}
      onSaved={onClose}
    />
  );
}
