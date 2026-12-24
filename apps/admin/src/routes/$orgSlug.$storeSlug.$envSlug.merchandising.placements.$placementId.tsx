import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PlacementEditPage, placementMessages, placementQuery } from '../features/merchandising';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/merchandising/placements/$placementId',
)({
  staticData: { title: placementMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'merchandising:read', placementMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      placementQuery(context.api, context.environmentId, params.placementId),
    ),
  component: PlacementEditPage,
});
