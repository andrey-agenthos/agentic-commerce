import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { RedirectsPage, contentMessages } from '../features/content';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/marketing/seo/')({
  validateSearch: listSearchSchema,
  staticData: { title: contentMessages.redirects.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'seo:read', contentMessages.redirects.title),
  component: RedirectsPage,
});
