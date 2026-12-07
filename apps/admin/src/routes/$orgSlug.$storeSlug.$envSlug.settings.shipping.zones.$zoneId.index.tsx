import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ZonePage, shippingMessages, zoneQuery } from '../features/shipping';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/settings/shipping/zones/$zoneId/',
)({
  staticData: { title: shippingMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'shipping:read', shippingMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(zoneQuery(context.api, context.environmentId, params.zoneId)),
  component: ZonePage,
});
