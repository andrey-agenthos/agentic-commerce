import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { shipmentMessages, ShipmentsPage } from '../features/shipping';
import { listSearchSchema } from '../shared/list';

/** F17 §12.10 the shipments list; list state and the open shipment in the URL (F25 8.2). */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/shipments')({
  validateSearch: listSearchSchema,
  staticData: { title: shipmentMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'orders:read', shipmentMessages.title),
  component: ShipmentsPage,
});
