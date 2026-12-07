import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ZonesPage, shippingMessages } from '../features/shipping';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/shipping/')({
  validateSearch: listSearchSchema,
  staticData: { title: shippingMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'shipping:read', shippingMessages.title),
  component: ZonesPage,
});
