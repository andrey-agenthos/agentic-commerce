import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MovementsPage, inventoryMessages } from '../features/inventory';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/inventory/movements')({
  validateSearch: listSearchSchema,
  staticData: { title: inventoryMessages.movements.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'inventory:read', inventoryMessages.movements.title),
  component: MovementsPage,
});
