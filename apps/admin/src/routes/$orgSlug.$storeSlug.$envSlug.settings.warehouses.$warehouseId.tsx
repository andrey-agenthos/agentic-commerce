import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { WarehousePage, warehouseQuery, warehousesMessages } from '../features/warehouses';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/settings/warehouses/$warehouseId',
)({
  staticData: { title: warehousesMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'warehouses:read', warehousesMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      warehouseQuery(context.api, context.environmentId, params.warehouseId),
    ),
  component: WarehousePage,
});
