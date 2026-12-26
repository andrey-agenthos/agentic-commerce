import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { stocktakeMessages, StocktakesPage } from '../features/inventory';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/inventory/stocktakes/')({
  validateSearch: listSearchSchema,
  staticData: { title: stocktakeMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'inventory:read', stocktakeMessages.title),
  component: StocktakesPage,
});
