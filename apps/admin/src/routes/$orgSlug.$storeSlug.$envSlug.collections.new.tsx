import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CollectionCreatePage, collectionsMessages } from '../features/collections';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/collections/new')({
  staticData: { title: collectionsMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'collections:write', collectionsMessages.createTitle),
  component: CollectionCreatePage,
});
