import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { WarehousesPage, warehousesMessages } from '../features/warehouses';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/warehouses/')({
  validateSearch: listSearchSchema,
  staticData: { title: warehousesMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'warehouses:read', warehousesMessages.title),
  component: WarehousesPage,
});
