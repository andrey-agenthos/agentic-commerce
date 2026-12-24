import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CoveragePage, shippingMessages } from '../features/shipping';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/shipping/coverage')({
  staticData: { title: shippingMessages.coverage.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'shipping:read', shippingMessages.coverage.title),
  component: CoveragePage,
});
