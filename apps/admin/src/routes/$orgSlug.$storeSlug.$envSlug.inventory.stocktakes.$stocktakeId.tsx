import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { stocktakeMessages, StocktakePage, stocktakeQuery } from '../features/inventory';

/** F10 §12.9 one stocktake: counting, review, result. */
export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/inventory/stocktakes/$stocktakeId',
)({
  staticData: { title: stocktakeMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'inventory:read', stocktakeMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      stocktakeQuery({ ...context.api, environmentId: context.environmentId }, params.stocktakeId),
    ),
  component: StocktakePage,
});
