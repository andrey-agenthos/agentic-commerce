import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { AssetDetailPage, assetDetailSearchSchema, mediaMessages } from '../features/media';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/media/$assetId')({
  validateSearch: assetDetailSearchSchema,
  staticData: { title: mediaMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'assets:read', mediaMessages.title),
  component: function AssetDetailRoute() {
    const { assetId } = Route.useParams();
    return <AssetDetailPage key={assetId} assetId={assetId} />;
  },
});
