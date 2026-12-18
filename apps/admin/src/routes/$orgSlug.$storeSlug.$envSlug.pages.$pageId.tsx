import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PageEditorPage, contentMessages, pageTypesQuery } from '../features/content';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/pages/$pageId')({
  staticData: { title: contentMessages.pages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'pages:read', contentMessages.pages.title),
  loader: ({ context }) =>
    context.queryClient.query(pageTypesQuery(context.api, context.environmentId)),
  component: PageEditorPage,
});
