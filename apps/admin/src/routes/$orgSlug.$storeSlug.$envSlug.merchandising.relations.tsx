import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { RelationsPage, merchandisingMessages } from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/relations')({
  staticData: { title: merchandisingMessages.relations.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'merchandising:read', merchandisingMessages.relations.title),
  component: RelationsPage,
});
