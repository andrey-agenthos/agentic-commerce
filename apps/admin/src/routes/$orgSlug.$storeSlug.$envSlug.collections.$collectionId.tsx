import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CollectionPage, collectionsMessages, collectionQuery } from '../features/collections';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/collections/$collectionId')({
  staticData: { title: collectionsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'collections:read', collectionsMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      collectionQuery(context.api, context.environmentId, params.collectionId),
    ),
  component: CollectionPage,
});
