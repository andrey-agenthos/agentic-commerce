import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { WarehouseCreatePage, warehousesMessages } from '../features/warehouses';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/warehouses/new')({
  staticData: { title: warehousesMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'warehouses:write', warehousesMessages.createTitle),
  component: WarehouseCreatePage,
});
