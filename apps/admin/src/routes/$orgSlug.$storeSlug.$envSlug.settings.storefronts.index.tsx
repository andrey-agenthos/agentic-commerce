import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { StorefrontsPage, storefrontsMessages, storefrontsQuery } from '../features/layouts';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/storefronts/')({
  staticData: { title: storefrontsMessages.title },
  validateSearch: listSearchSchema,
  beforeLoad: ({ context }) =>
    requirePermission(context, 'layout_definitions:read', storefrontsMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(
      storefrontsQuery({ ...context.api, environmentId: context.environmentId }),
    ),
  component: StorefrontsPage,
});
