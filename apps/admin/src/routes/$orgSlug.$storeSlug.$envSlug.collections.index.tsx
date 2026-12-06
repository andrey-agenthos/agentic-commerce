import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CollectionsPage, collectionsMessages } from '../features/collections';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/collections/')({
  validateSearch: listSearchSchema,
  staticData: { title: collectionsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'collections:read', collectionsMessages.title),
  component: CollectionsPage,
});
