import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PagesPage, contentMessages } from '../features/content';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/pages/')({
  validateSearch: listSearchSchema,
  staticData: { title: contentMessages.pages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'pages:read', contentMessages.pages.title),
  component: PagesPage,
});
