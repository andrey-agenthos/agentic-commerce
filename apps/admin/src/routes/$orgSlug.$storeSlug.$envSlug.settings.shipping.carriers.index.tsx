import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CarriersPage, carrierMessages } from '../features/shipping';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/shipping/carriers/')({
  validateSearch: listSearchSchema,
  staticData: { title: carrierMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'shipping:read', carrierMessages.title),
  component: CarriersPage,
});
