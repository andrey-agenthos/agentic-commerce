import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  LayoutPage,
  layoutQuery,
  layoutSearchSchema,
  layoutTargetsQuery,
  layoutsMessages,
} from '../features/layouts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/layouts/$layoutId')({
  staticData: { title: layoutsMessages.title },
  validateSearch: layoutSearchSchema,
  beforeLoad: ({ context }) => requirePermission(context, 'layouts:read', layoutsMessages.title),
  loader: ({ context, params }) => {
    const client = { ...context.api, environmentId: context.environmentId };
    return Promise.all([
      context.queryClient.query(layoutQuery(client, params.layoutId)),
      context.queryClient.query(layoutTargetsQuery(client)),
    ]);
  },
  component: LayoutPage,
});
