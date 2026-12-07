import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MethodCreatePage, methodMessages, zoneQuery } from '../features/shipping';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/settings/shipping/zones/$zoneId/methods/new',
)({
  staticData: { title: methodMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'shipping:write', methodMessages.createTitle),
  loader: ({ context, params }) =>
    context.queryClient.query(zoneQuery(context.api, context.environmentId, params.zoneId)),
  component: MethodCreatePage,
});
