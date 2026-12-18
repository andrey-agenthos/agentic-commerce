import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { PageTypesPage, contentMessages } from '../features/content';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/page-types/')({
  validateSearch: listSearchSchema,
  staticData: { title: contentMessages.types.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'page_types:read', contentMessages.types.title),
  component: PageTypesPage,
});
