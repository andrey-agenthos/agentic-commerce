import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { StockPage, inventoryMessages } from '../features/inventory';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/inventory/')({
  validateSearch: listSearchSchema,
  staticData: { title: inventoryMessages.stock.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'inventory:read', inventoryMessages.stock.title),
  component: StockPage,
});
