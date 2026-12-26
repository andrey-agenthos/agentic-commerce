import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  LayoutsPage,
  layoutTargetsQuery,
  layoutsMessages,
  layoutsSearchSchema,
} from '../features/layouts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/layouts/')({
  staticData: { title: layoutsMessages.title },
  validateSearch: layoutsSearchSchema,
  beforeLoad: ({ context }) => requirePermission(context, 'layouts:read', layoutsMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(
      layoutTargetsQuery({ ...context.api, environmentId: context.environmentId }),
    ),
  component: LayoutsPage,
});
