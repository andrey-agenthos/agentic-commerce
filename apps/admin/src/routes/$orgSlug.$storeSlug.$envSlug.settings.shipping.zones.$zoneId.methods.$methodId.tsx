import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MethodPage, methodMessages, methodQuery, zoneQuery } from '../features/shipping';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/settings/shipping/zones/$zoneId/methods/$methodId',
)({
  staticData: { title: methodMessages.detailTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'shipping:read', methodMessages.detailTitle),
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient.query(zoneQuery(context.api, context.environmentId, params.zoneId)),
      context.queryClient.query(methodQuery(context.api, context.environmentId, params.methodId)),
    ]),
  component: MethodPage,
});
