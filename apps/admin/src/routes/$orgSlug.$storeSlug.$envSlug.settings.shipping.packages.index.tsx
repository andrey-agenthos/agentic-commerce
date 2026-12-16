import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PackagesPage, packageMessages } from '../features/shipping';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/shipping/packages/')({
  staticData: { title: packageMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'shipping:read', packageMessages.title),
  component: PackagesPage,
});
